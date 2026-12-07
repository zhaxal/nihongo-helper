import 'dotenv/config';
import './quiet.js';
import express, { type Response } from 'express';
import { existsSync } from 'node:fs';
import { GoogleGenAI } from '@google/genai';
import { liveConfig, modelFor, type SessionKind } from '../shared/live.js';
import type { DraftEvent, SessionFile } from '../shared/types.js';
import { phoneLiveVocabulary, preparePhoneCall, readDraftRequest, streamPhoneDraft } from './phoneDraft.js';
import { readError } from './resilient.js';
import {
  DATA_DIR,
  cleanPhoneMeta,
  cleanVocabulary,
  deleteSession,
  listSessions,
  readPhoneSetup,
  readSession,
  validSessionId,
  writePhoneSetup,
  writeSession,
} from './store.js';

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error('\n  GEMINI_API_KEY is not set.');
  console.error('  Copy .env.example to .env and paste a key from https://aistudio.google.com/apikey\n');
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey });
const app = express();

/**
 * This process can spend your API budget and read your profile, so it only
 * answers this machine. Binding to loopback keeps the rest of a café network
 * out; checking Host stops a web page from reaching it via DNS rebinding.
 */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
app.use((req, res, next) => {
  if (LOCAL_HOST.test(req.headers.host ?? '')) return next();
  res.status(403).json({ error: 'This server only answers requests from this machine.' });
});

app.use(express.json({ limit: '2mb' }));

function fail(res: Response, where: string, err: unknown) {
  const f = readError(err);
  console.error(`[${where}]`, f.status, f.message);
  res.status(f.status >= 400 && f.status < 600 ? f.status : 500).json({ error: f.message });
}

/** Aborts when the browser gives up on a request, so the model call stops too. */
function clientGone(res: Response): AbortSignal {
  const ctl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctl.abort(); });
  return ctl.signal;
}

// ---------------------------------------------------------------- live

/**
 * Mint a short-lived token the browser can open a Live socket with, so the
 * real API key never leaves this process. The model and config are locked
 * into the token -- including your vocabulary and, on a reconnect, the
 * handle to resume from -- and the same config is returned for the browser
 * to connect with.
 */
app.post('/api/token', async (req, res) => {
  const kind = (req.body?.kind ?? 'translate') as SessionKind;
  if (kind !== 'translate' && kind !== 'transcribe') {
    return res.status(400).json({ error: 'kind must be "translate" or "transcribe"' });
  }
  const handle = typeof req.body?.handle === 'string' && /^[\w+/=.:-]{8,512}$/.test(req.body.handle)
    ? req.body.handle
    : undefined;
  const vocabulary = phoneLiveVocabulary(readPhoneSetup(), cleanVocabulary(req.body?.vocabulary));
  const languageCodes = kind === 'translate' ? ['ja-JP'] : undefined;
  try {
    const model = modelFor(kind);
    const config = liveConfig(kind, { vocabulary, handle, ...(languageCodes ? { languageCodes } : {}) });
    const token = await ai.authTokens.create({
      config: {
        uses: 1,
        // Long enough to cover a call on one socket.
        expireTime: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        // The browser connects immediately after fetching.
        newSessionExpireTime: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
        liveConnectConstraints: { model, config },
      },
    });
    res.json({ token: token.name, model, config });
  } catch (err) {
    fail(res, 'token', err);
  }
});

// ---------------------------------------------------------------- drafting

/**
 * Streams newline-delimited DraftEvents, so the first words of an answer are
 * on screen while the rest is still being written.
 */
app.post('/api/draft', async (req, res) => {
  const draft = readDraftRequest(req.body);
  const gone = clientGone(res);

  res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('cache-control', 'no-cache, no-transform');
  res.flushHeaders();
  const emit = (e: DraftEvent) => {
    if (!res.writableEnded) res.write(`${JSON.stringify(e)}\n`);
  };

  const signal = AbortSignal.any([gone, AbortSignal.timeout(30_000)]);
  try {
    await streamPhoneDraft(ai, draft, readPhoneSetup(), emit, signal);
  } catch (err) {
    if (!gone.aborted) {
      const f = readError(err);
      console.error('[draft]', f.status, f.message);
      emit({ type: 'error', message: f.message, status: f.status });
    }
  }
  res.end();
});

// ---------------------------------------------------------------- phone setup & prep

app.get('/api/phone/setup', (_req, res) => {
  res.json(readPhoneSetup());
});

app.put('/api/phone/setup', (req, res) => {
  try {
    res.json(writePhoneSetup(req.body ?? {}));
  } catch (err) {
    fail(res, 'phone-setup', err);
  }
});

app.post('/api/phone/prepare', async (req, res) => {
  const b = req.body ?? {};
  const goal = typeof b.goal === 'string' ? b.goal.trim().slice(0, 1000) : '';
  const details = typeof b.details === 'string' ? b.details.trim().slice(0, 4000) : '';
  if (!goal && !details) {
    return res.status(400).json({ error: 'Please enter a call goal first.' });
  }
  try {
    res.json(await preparePhoneCall(ai, { goal, details }, readPhoneSetup(), clientGone(res)));
  } catch (err) {
    fail(res, 'phone-prepare', err);
  }
});

// ---------------------------------------------------------------- sessions

app.get('/api/sessions', (_req, res) => {
  res.json({ sessions: listSessions() });
});

app.get('/api/sessions/:id', (req, res) => {
  const s = readSession(req.params.id);
  if (!s) return res.status(404).json({ error: 'No such session.' });
  res.json(s);
});

app.put('/api/sessions/:id', (req, res) => {
  const s = req.body as SessionFile;
  if (!validSessionId(req.params.id) || s?.id !== req.params.id || !Array.isArray(s.turns) || !Array.isArray(s.drafts)) {
    return res.status(400).json({ error: 'Malformed session.' });
  }
  const phone = cleanPhoneMeta(s.phone);
  try {
    writeSession({
      id: s.id,
      mode: 'phone',
      startedAt: Number(s.startedAt) || Date.now(),
      updatedAt: Date.now(),
      turns: s.turns,
      drafts: s.drafts,
      ...(phone ? { phone } : {}),
    });
    res.json({ ok: true });
  } catch (err) {
    fail(res, 'session', err);
  }
});

app.delete('/api/sessions/:id', (req, res) => {
  deleteSession(req.params.id);
  res.json({ ok: true });
});

const port = Number(process.env.PORT) || 8787;
app.listen(port, '127.0.0.1', () => {
  console.log(`  token server  http://127.0.0.1:${port}`);
  console.log(`  data dir      ${existsSync(DATA_DIR) ? DATA_DIR : DATA_DIR + '  (not created yet)'}`);
});
