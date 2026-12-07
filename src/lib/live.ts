import { GoogleGenAI, type LiveConnectConfig, type LiveServerMessage, type Session } from '@google/genai';
import type { SessionKind } from '../../shared/live';
import { errorText } from './api';

export type Status = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'error' | 'stopped';

export interface LiveHandlers {
  /** Settled text. `en` comes only from the translate session. */
  onText(text: { ja?: string; en?: string }): void;
  /** The utterance so far, replacing the last interim; transcribe session only. */
  onInterim(text: string): void;
  /** The server marked the end of an utterance (transcribe session only). */
  onUtteranceEnd(): void;
  onStatus(status: Status, detail?: string): void;
}

export interface LiveSession {
  send(base64Pcm: string): void;
  close(): void;
}

interface Token {
  token: string;
  model: string;
  config: LiveConnectConfig;
}

export interface OpenLiveOptions {
  vocabulary?: string[];
}

async function mintToken(kind: SessionKind, handle?: string, opts?: OpenLiveOptions): Promise<Token> {
  const res = await fetch('/api/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      kind,
      handle,
      ...(opts?.vocabulary ? { vocabulary: opts.vocabulary } : {}),
    }),
  });
  if (!res.ok) throw new Error(await errorText(res));
  return res.json();
}

/** 10 seconds of 100 ms frames: what a reconnect usually takes, with room. */
const MAX_BUFFERED = 100;
const SETUP_TIMEOUT_MS = 10_000;

interface Conn {
  session?: Session;
  ready: boolean;
  /** Replaced by a newer connection; its close is expected. */
  retired: boolean;
  /** Closed after its setup but before it was adopted. */
  dead?: boolean;
}

/**
 * Opens a Live socket and keeps it open for the length of an interview.
 *
 * Connections are capped server-side, so a close mid-interview is routine.
 * The translate session hands out resumption handles as it goes; reconnecting
 * with the latest one carries its context across, and the audio captured
 * while reconnecting is buffered and replayed so the question you were
 * asked during the gap still gets transcribed. When the server warns it is
 * about to close (goAway), the new connection is opened first and the old
 * one dropped once it is ready, so there is no gap at all.
 *
 * Only the first connection's failure is thrown: that one means a bad key or
 * billing, and the caller should say so. After that it retries for as long
 * as the session is open.
 */
export async function openLiveSession(
  kind: SessionKind,
  handlers: LiveHandlers,
  opts?: OpenLiveOptions,
): Promise<LiveSession> {
  let active: Conn | null = null;
  let closed = false;
  let failures = 0;
  let handle: string | undefined;
  let buffered: string[] = [];
  let swapping = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let lastError = '';

  const route = (msg: LiveServerMessage) => {
    const resumption = msg.sessionResumptionUpdate;
    if (resumption?.resumable && resumption.newHandle) handle = resumption.newHandle;
    if (msg.goAway) void swap();

    const c = msg.serverContent;
    if (!c) return;
    // Interim text arrives continuously while someone is mid-sentence.
    if (c.interimInputTranscription?.text) handlers.onInterim(c.interimInputTranscription.text);
    // Settled source-language text.
    if (c.inputTranscription?.text) handlers.onText({ ja: c.inputTranscription.text });
    // Only the translate session emits this: the English rendering.
    if (c.outputTranscription?.text) handlers.onText({ en: c.outputTranscription.text });
    if (c.turnComplete || c.generationComplete) handlers.onUtteranceEnd();
  };

  /** One socket, resolved once the server has accepted its setup. */
  const open = async (resume: boolean): Promise<Conn> => {
    const { token, model, config } = await mintToken(kind, resume ? handle : undefined, opts);
    const ai = new GoogleGenAI({
      apiKey: token,
      // Ephemeral tokens are served from v1alpha only; without this the SDK
      // falls back to v1beta and the socket is rejected.
      httpOptions: { apiVersion: 'v1alpha' },
    });

    const conn: Conn = { ready: false, retired: false };
    let settle!: { resolve(): void; reject(e: Error): void };
    const ready = new Promise<void>((resolve, reject) => { settle = { resolve, reject }; });
    const timer = setTimeout(() => settle.reject(new Error('The Live server did not answer the setup.')), SETUP_TIMEOUT_MS);

    // Nothing may be left to reject later, unobserved, if connect itself fails.
    ready.catch(() => {});
    conn.session = await ai.live.connect({
      model,
      // Exactly what the server locked into the token.
      config,
      callbacks: {
        onmessage: (msg: LiveServerMessage) => {
          if (conn.retired) return;
          if (msg.setupComplete && !conn.ready) {
            conn.ready = true;
            clearTimeout(timer);
            settle.resolve();
          }
          if (conn === active) route(msg);
        },
        onerror: (e: ErrorEvent) => {
          if (!conn.ready) settle.reject(new Error(e.message || 'Live socket error'));
        },
        onclose: (e: CloseEvent) => {
          clearTimeout(timer);
          if (!conn.ready) {
            settle.reject(new Error(e.reason || `Live socket closed (${e.code})`));
            return;
          }
          if (conn.retired || closed) return;
          if (conn !== active) {
            conn.dead = true;
            return;
          }
          active = null;
          reconnect();
        },
      },
    }).catch((err: unknown) => {
      clearTimeout(timer);
      throw err;
    });

    try {
      await ready;
    } catch (err) {
      try { conn.session.close(); } catch { /* already closed */ }
      throw err;
    }
    return conn;
  };

  /** Adopts a ready connection. Whatever it replaces is closed, so a swap
   *  racing an ordinary reconnect cannot leave a socket open unused. */
  const goLive = (conn: Conn) => {
    if (conn.dead) {
      // Dropped in the moment between setup and adoption. Keep whatever is
      // still working; with nothing working, start over.
      if (!active) reconnect();
      return;
    }
    const prev = active;
    if (prev && prev !== conn) {
      prev.retired = true;
      try { prev.session?.close(); } catch { /* already closed */ }
    }
    active = conn;
    failures = 0;
    clearTimeout(retry);
    handlers.onStatus('live');
    const backlog = buffered;
    buffered = [];
    backlog.forEach(send);
  };

  const reconnect = () => {
    if (closed) return;
    // The first retry is immediate: a server-side cap is the usual cause,
    // and every second away is a second of the interview not transcribed.
    const delay = failures === 0 ? 0 : Math.min(1000 * 2 ** (failures - 1), 8000);
    handlers.onStatus('reconnecting', failures >= 3 ? lastError : undefined);
    clearTimeout(retry);
    retry = setTimeout(async () => {
      if (closed) return;
      const resume = !!handle;
      try {
        const conn = await open(resume);
        if (closed) {
          conn.retired = true;
          conn.session?.close();
          return;
        }
        goLive(conn);
      } catch (err) {
        failures++;
        lastError = (err as Error).message;
        // A stale or rejected handle must not block every retry after it.
        if (resume) handle = undefined;
        reconnect();
      }
    }, delay);
  };

  /** Make-before-break, when the server warns it is about to disconnect. */
  const swap = async () => {
    if (swapping || closed) return;
    swapping = true;
    try {
      const next = await open(!!handle);
      if (closed) {
        next.retired = true;
        next.session?.close();
        return;
      }
      goLive(next);
    } catch {
      // The old connection will close on its own and the normal path resumes.
    } finally {
      swapping = false;
    }
  };

  function send(base64Pcm: string) {
    if (!active?.ready || !active.session) {
      buffered.push(base64Pcm);
      if (buffered.length > MAX_BUFFERED) buffered.shift();
      return;
    }
    try {
      active.session.sendRealtimeInput({ audio: { data: base64Pcm, mimeType: 'audio/pcm;rate=16000' } });
    } catch {
      // The socket closed between the check and the send; onclose has
      // already started the reconnect.
      buffered.push(base64Pcm);
      if (buffered.length > MAX_BUFFERED) buffered.shift();
    }
  }

  handlers.onStatus('connecting');
  goLive(await open(false));

  return {
    send,
    close() {
      closed = true;
      clearTimeout(retry);
      handlers.onStatus('stopped');
      if (active) {
        active.retired = true;
        try { active.session?.close(); } catch { /* already gone */ }
      }
      active = null;
      buffered = [];
    },
  };
}
