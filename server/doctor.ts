/**
 * Pre-call check: can this key actually reach everything the app needs?
 *
 * Run with:  npm run doctor
 *
 * Worth running before an important call. The Live models are paid-tier only,
 * and a free-tier key fails here rather than halfway through your first reply.
 */
import 'dotenv/config';
import './quiet.js';
import { GoogleGenAI, type LiveServerMessage } from '@google/genai';
import { liveConfig, MODELS, type SessionKind } from '../shared/live.js';
import { phoneLiveVocabulary } from './phoneDraft.js';
import { readError, suggestChain, type Candidate } from './resilient.js';
import { readPhoneSetup } from './store.js';

const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.error('GEMINI_API_KEY is not set. Copy .env.example to .env first.');
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey: key });
const pad = (s: string) => s.padEnd(34);
const vocabulary = phoneLiveVocabulary(readPhoneSetup());

// Tracked separately: which checks fail says more than how many.
const tally = { liveBad: 0, textBad: 0, textOk: 0, timeouts: 0 };
const firstTokens: { model: string; ms: number }[] = [];

/** Nothing here may hang: a check that never returns is useless before a
 *  call, and a throttled key stops responding rather than refusing. */
const TIMEOUT_MS = 20_000;

/** Streams a tiny answer with the same thinking level the app uses, and
 *  times the first token: that is the wait you would sit through. */
async function checkText(c: Candidate) {
  process.stdout.write(`  ${pad(c.model)}`);
  const t0 = Date.now();
  try {
    const stream = await ai.models.generateContentStream({
      model: c.model,
      contents: 'Reply with the single word: ok',
      config: {
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        ...(c.thinking ? { thinkingConfig: { thinkingLevel: c.thinking } } : {}),
      },
    });
    let first = 0;
    for await (const chunk of stream) if (!first && chunk.text) first = Date.now() - t0;
    console.log(`ok  first token ${(first / 1000).toFixed(1)}s`);
    firstTokens.push({ model: c.model, ms: first });
    tally.textOk++;
  } catch (err) {
    const f = readError(err);
    const timedOut = /abort|timeout|signal/i.test(f.message);
    if (timedOut) tally.timeouts++;
    console.log(
      timedOut
        ? `no response in ${TIMEOUT_MS / 1000}s (rate limited)`
        : `${f.status} ${f.message.slice(0, 80)}`,
    );
    tally.textBad++;
  }
}

/**
 * Opens a real Live socket with the exact config the app locks into its
 * tokens -- your vocabulary included -- and waits for the server to accept
 * the setup. Token creation alone proves very little.
 */
async function checkLive(kind: SessionKind, model: string) {
  process.stdout.write(`  ${pad(model)}`);
  const languageCodes = kind === 'translate' ? ['ja-JP'] : undefined;
  const config = liveConfig(kind, { vocabulary, ...(languageCodes ? { languageCodes } : {}) });
  try {
    const token = await ai.authTokens.create({
      config: {
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        uses: 1,
        expireTime: new Date(Date.now() + 10 * 60_000).toISOString(),
        newSessionExpireTime: new Date(Date.now() + 60_000).toISOString(),
        liveConnectConstraints: { model, config },
      },
    });

    const client = new GoogleGenAI({
      apiKey: token.name!,
      httpOptions: { apiVersion: 'v1alpha' },
    });

    const t0 = Date.now();
    const result = await new Promise<string>((resolve) => {
      let session: { close(): void } | undefined;
      let settled = false;
      const done = (msg: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { session?.close(); } catch { /* already closed */ }
        resolve(msg);
      };
      const timer = setTimeout(() => done('no setup reply in 8s'), 8000);
      client.live
        .connect({
          model,
          config,
          callbacks: {
            onmessage: (m: LiveServerMessage) => {
              if (m.setupComplete) done(`ok  ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
            },
            onerror: (e: ErrorEvent) => done(`socket error: ${e.message}`),
            onclose: (e: CloseEvent) => done(`closed ${e.code}: ${e.reason || '(no reason given)'}`),
          },
        })
        .then((s) => {
          if (settled) {
            try { s.close(); } catch { /* already closed */ }
          } else {
            session = s;
          }
        })
        .catch((err) => done(`connect failed: ${readError(err).message.slice(0, 120)}`));
    });

    console.log(result);
    if (!result.startsWith('ok')) tally.liveBad++;
  } catch (err) {
    const f = readError(err);
    console.log(`token failed: ${f.status} ${f.message.slice(0, 90)}`);
    tally.liveBad++;
  }
}

console.log(`\nLive sessions (these are the app; paid tier required)`);
console.log(`  vocabulary: ${vocabulary.length ? `${vocabulary.length} term(s) from Personal Info` : 'none set'}`);
await checkLive('translate', MODELS.translate);
await checkLive('transcribe', MODELS.transcribe);

const chain = suggestChain();
console.log(`\nAnswer drafting (${process.env.SUGGEST_PRIORITY?.trim() || 'availability'} order; hedged, fastest wins)`);
for (const c of chain) await checkText(c);

/**
 * The failure pattern matters more than the count.
 *
 * The Live models are paid-tier only, so they are the reliable signal for a
 * tier or billing problem. If they connect, billing is fine and a wall of
 * 503s on the text models means capacity or rate limiting instead -- telling
 * someone to go enable billing they already have would send them the wrong way.
 */
console.log();
if (tally.liveBad > 0) {
  console.log('Live sessions failed — this is the part the app cannot work without.');
  console.log('These models are paid tier only, so check billing is enabled:');
  console.log('  https://aistudio.google.com/apikey');
  if (vocabulary.length) console.log('If only this check fails, try clearing "Names & terms" in Personal Info.');
} else if (tally.textOk === 0) {
  console.log('Live sessions are fine, so your key and billing are fine.');
  console.log(
    tally.timeouts > 0
      ? 'The drafting models are rate limiting you. Wait a few minutes and re-run;\nrepeated checks in quick succession are usually what triggers it.'
      : 'Every drafting model is busy right now. Transcription and translation will\nstill work; only the suggested answers are affected. Try again shortly.',
  );
} else {
  const fastest = [...firstTokens].sort((a, b) => a.ms - b.ms)[0]!;
  console.log(tally.textBad > 0
    ? `Ready. ${tally.textOk} drafting model(s) available; hedging routes around the rest.`
    : 'All good — you are ready.');
  if (fastest.model !== chain[0]!.model) {
    console.log(`Fastest today was ${fastest.model} (${(fastest.ms / 1000).toFixed(1)}s). The chain leads with ${chain[0]!.model};`);
    console.log('hedging covers the gap, and the order only matters when both are slow.');
  }
}
console.log();

// Only a Live failure, or nothing to draft with at all, is worth a non-zero exit.
process.exit(tally.liveBad > 0 || tally.textOk === 0 ? 1 : 0);
