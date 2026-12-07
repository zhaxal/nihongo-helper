import type { Speaker } from '../../shared/types';
import { captureFile, captureMic, captureSystemAudio, pipeToPcm, stopStream, type AudioTap } from '../lib/audio';
import { openLiveSession, type LiveSession, type Status } from '../lib/live';
import { phoneVocabulary } from '../lib/phone';
import { createStore } from '../lib/store';
import { QUIET_RMS, candidateStalled, interviewerDone } from '../lib/turns';
import { noteLevel, resetActivity } from './activity';
import { onInterviewerTurn } from './drafting';
import { clearPlannedDraft, phoneSetup } from './phoneSetup';
import { appendText, endTurn, session, setInterim } from './session';

export type Source = 'tab' | 'mic';
export type CallerCapture = 'system' | 'speakerphone';
export type PhoneAudioOption = 'system+mic' | 'system' | 'speakerphone';

export interface SourceState {
  status: Status;
  /** Why it failed, or what it is waiting on. */
  detail?: string;
  /** When it last went live, for the elapsed-time readout. */
  since?: number;
}

export const sources = createStore<Record<Source, SourceState>>({
  tab: { status: 'idle' },
  mic: { status: 'idle' },
});

export const callAudio = createStore<{ capture: CallerCapture; speakerMuted: boolean }>({
  capture: 'system',
  speakerMuted: false,
});

/** True when speakerphone mic capture is muted so self-voice does not transcribe as the caller. */
export function shouldGateCallerPcm(capture: CallerCapture, speakerMuted: boolean): boolean {
  return capture === 'speakerphone' && speakerMuted;
}

export function setSpeakerMuted(muted: boolean): void {
  callAudio.set((c) => (c.speakerMuted === muted ? c : { ...c, speakerMuted: muted }));
}

export function toggleSpeakerMuted(): void {
  callAudio.set((c) => ({ ...c, speakerMuted: !c.speakerMuted }));
}

/** Input levels, apart from everything else: they change ten times a second,
 *  and only the two meters need to hear about it. */
export const levels = createStore<Record<Source, number>>({ tab: 0, mic: 0 });

const SPEAKER: Record<Source, Speaker> = { tab: 'interviewer', mic: 'me' };

/**
 * `?feed=/some.wav` plays a file in place of the meeting tab: a rehearsal
 * against a recorded interview, or a test of the whole pipeline with no call.
 */
export const feedUrl = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('feed') : null;

interface Running {
  socket: LiveSession;
  tap: AudioTap;
  ticker: ReturnType<typeof setInterval>;
}

const running: Partial<Record<Source, Running>> = {};
const gen: Record<Source, number> = { tab: 0, mic: 0 };
/** When each source's level last dropped below QUIET_RMS; 0 while loud. */
const quietSince: Record<Source, number> = { tab: 0, mic: 0 };

function setSource(which: Source, patch: SourceState) {
  sources.set((s) => ({ ...s, [which]: patch }));
}

function onLevel(which: Source, rms: number) {
  levels.set((l) => ({ ...l, [which]: rms }));
  noteLevel(which, rms);
  if (rms >= QUIET_RMS) quietSince[which] = 0;
  else if (!quietSince[which]) quietSince[which] = Date.now();
}

function commit(which: Source) {
  const turn = endTurn(SPEAKER[which]);
  if (turn && which === 'tab') onInterviewerTurn(turn);
}

/** Checks for the end of a turn a few times a second (see lib/turns.ts). */
function tick(which: Source) {
  const live = session.get().live[SPEAKER[which]];
  const now = Date.now();
  const signals = {
    text: live.ja || live.interim,
    sinceText: now - live.at,
    quietFor: quietSince[which] ? now - quietSince[which] : 0,
  };
  if (which === 'tab' ? interviewerDone(signals) : candidateStalled(signals)) commit(which);
}

function describe(which: Source, err: unknown, capture: CallerCapture = 'system'): string {
  const e = err as Error;
  if (e.name === 'NotAllowedError') {
    return which === 'mic' || capture === 'speakerphone'
      ? 'Microphone access was blocked. Allow it from the icon at the right of the address bar, then try again.'
      : 'Sharing was cancelled.';
  }
  if (e.name === 'NotFoundError') return 'No microphone was found.';
  return e.message || String(err);
}

export async function startSource(
  which: Source,
  opts?: { optional?: boolean; capture?: CallerCapture },
): Promise<void> {
  if (running[which]) return;
  const cur = sources.get()[which].status;
  if (cur === 'connecting') return;
  const myGen = ++gen[which];
  quietSince[which] = 0;

  const capture: CallerCapture = which === 'tab'
    ? opts?.capture ?? callAudio.get().capture
    : callAudio.get().capture;
  if (which === 'tab') {
    callAudio.set({ capture, speakerMuted: false });
  }

  const detail = which === 'tab' && !feedUrl && capture === 'system'
    ? 'Choose Entire Screen and share system audio…'
    : undefined;
  setSource(which, { status: 'connecting', detail });

  let stream: MediaStream | undefined;
  let live: LiveSession | undefined;
  let tap: AudioTap | undefined;
  try {
    stream = which === 'mic'
      ? await captureMic()
      : feedUrl
        ? await captureFile(feedUrl)
        : capture === 'speakerphone'
          ? await captureMic()
          : await captureSystemAudio();
    if (myGen !== gen[which]) {
      stopStream(stream);
      return;
    }
    const speaker = SPEAKER[which];
    const vocabulary = phoneVocabulary(phoneSetup.get().data, session.get().phone?.prep);
    live = await openLiveSession(which === 'tab' ? 'translate' : 'transcribe', {
      onText: ({ ja, en }) => appendText(speaker, ja, en),
      onInterim: (text) => setInterim(speaker, text),
      // Only the transcriber marks utterances; the translator never does.
      onUtteranceEnd: () => commit(which),
      onStatus: (status, detail) => {
        if (status === 'stopped' || myGen !== gen[which]) return; // stopSource reports its own
        const prev = sources.get()[which];
        setSource(which, { status, detail, since: status === 'live' ? prev.since ?? Date.now() : prev.since });
      },
    }, { vocabulary });
    if (myGen !== gen[which]) {
      live.close();
      stopStream(stream);
      return;
    }
    const socket = live;
    tap = await pipeToPcm(stream, (pcm, rms) => {
      if (which === 'tab' && shouldGateCallerPcm(callAudio.get().capture, callAudio.get().speakerMuted)) {
        onLevel(which, 0);
        return;
      }
      socket.send(pcm);
      onLevel(which, rms);
    });
    if (myGen !== gen[which]) {
      tap.stop();
      live.close();
      return;
    }
    running[which] = { socket, tap, ticker: setInterval(() => tick(which), 150) };
    if (which === 'tab') {
      clearPlannedDraft();
    }

    // The user can revoke a screen share from Chrome's own bar.
    stream.getAudioTracks()[0]?.addEventListener('ended', () => stopSource(which));
  } catch (err) {
    tap?.stop();
    live?.close();
    if (stream) stopStream(stream);
    if (myGen !== gen[which]) return;
    const message = describe(which, err, capture);
    // Closing the screen-share picker is a choice, not a failure.
    const cancelled = (which === 'tab' && capture !== 'speakerphone' && (err as Error).name === 'NotAllowedError') || !!opts?.optional;
    setSource(which, cancelled ? { status: 'idle' } : { status: 'error', detail: message });
  }
}

function isSourceActive(which: Source): boolean {
  const status = sources.get()[which].status;
  return !!running[which] || (status !== 'idle' && status !== 'stopped' && status !== 'error');
}

/**
 * Starts Phone Call audio capture using macOS system audio (with optional mic)
 * or single-mic speakerphone capture.
 */
export async function startPhoneAudio(option: PhoneAudioOption): Promise<void> {
  const target: CallerCapture = option === 'speakerphone' ? 'speakerphone' : 'system';
  if (callAudio.get().capture !== target && isSourceActive('tab')) {
    stopSource('tab');
  }
  if (option !== 'system+mic' && isSourceActive('mic')) {
    stopSource('mic');
  }
  if (option === 'speakerphone') {
    await startSource('tab', { capture: 'speakerphone' });
    return;
  }
  await startSource('tab', { capture: 'system' });
  if (option === 'system+mic' && running.tab) {
    await startSource('mic', { optional: true });
  }
}

/** Retries Phone Call caller capture using the active capture mode without stopping the mic. */
export async function retryPhoneCaller(): Promise<void> {
  const capture: CallerCapture = callAudio.get().capture === 'speakerphone' ? 'speakerphone' : 'system';
  await startSource('tab', { capture });
}

export function stopSource(which: Source) {
  gen[which]++;
  quietSince[which] = 0;
  if (which === 'tab') setSpeakerMuted(false);
  const r = running[which];
  if (!r) {
    if (sources.get()[which].status === 'connecting') {
      levels.set((l) => ({ ...l, [which]: 0 }));
      resetActivity(which);
      setSource(which, { status: 'stopped' });
    }
    return;
  }
  delete running[which];
  clearInterval(r.ticker);
  r.socket.close();
  r.tap.stop();
  // Whatever was mid-sentence still belongs in the transcript -- but you just
  // hung up, so there is nothing to draft a reply to.
  endTurn(SPEAKER[which]);
  levels.set((l) => ({ ...l, [which]: 0 }));
  resetActivity(which);
  setSource(which, { status: 'stopped' });
}

export function stopAll() {
  stopSource('tab');
  stopSource('mic');
  setSpeakerMuted(false);
}

/** Stops live audio and resets stale source errors, levels, activity, and phone capture state. */
export function resetSources(): void {
  stopAll();
  levels.set({ tab: 0, mic: 0 });
  resetActivity('tab');
  resetActivity('mic');
  sources.set({ tab: { status: 'idle' }, mic: { status: 'idle' } });
  callAudio.set({ capture: 'system', speakerMuted: false });
}

export function anyRunning(): boolean {
  return !!(running.tab || running.mic);
}

/** Dismisses a failure notice without retrying. */
export function clearSourceError(which: Source) {
  if (sources.get()[which].status === 'error') setSource(which, { status: 'idle' });
}
