/**
 * Failure-path checks for the drafting fallback chain.
 *
 * Run with:  npm test
 *
 * These use a fake client rather than the network, so they exercise the thing
 * that is hard to reproduce on demand: an overloaded model mid-interview.
 * Timings are scaled down (hedge 40ms, budget 600ms) but keep the same shape
 * as the real ones.
 */
import {
  generateWithFallback,
  streamWithFallback,
  suggestChain,
  readError,
  liveOrder,
  resetHealth,
  type StreamOptions,
} from './resilient.js';
import type { GoogleGenAI } from '@google/genai';

// Tests run against the default (availability-first) order.
const CHAIN = suggestChain();
const FAST: StreamOptions = { hedgeMs: 40, budgetMs: 600 };

// The exact bodies the API returns.
const REAL_503 = Object.assign(
  new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}'),
  { status: 503 },
);
// Seen from the streaming endpoint: a JSON body inside another's message.
const NESTED_503 = Object.assign(
  new Error('{"error":{"message":"{\\n  \\"error\\": {\\n    \\"code\\": 503,\\n    \\"message\\": \\"This model is currently experiencing high demand.\\",\\n    \\"status\\": \\"UNAVAILABLE\\"\\n  }\\n}\\n","code":503,"status":"Service Unavailable"}}'),
  { status: 503 },
);
const PREFIXED_503 = new Error('got status: UNAVAILABLE. {"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}');
const BAD_KEY = Object.assign(
  new Error('{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}'),
  { status: 400 },
);
const RETIRED = Object.assign(
  new Error('{"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.6-flash for the latest features and improvements.","status":"NOT_FOUND"}}'),
  { status: 404 },
);
const NO_THINKING = Object.assign(
  new Error('{"error":{"code":400,"message":"Thinking level MINIMAL is not supported for this model.","status":"INVALID_ARGUMENT"}}'),
  { status: 400 },
);

interface Call {
  model: string;
  hadThinking: boolean;
  signal?: AbortSignal;
}

/** What one request does: fail, or stream text after an optional delay. */
type Plan = Error | { delay?: number; chunks?: string[] } | 'ok';

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  });

function fake(plan: (call: Call, n: number) => Plan) {
  const calls: Call[] = [];
  const ai = {
    models: {
      generateContentStream: async (req: { model: string; config?: { thinkingConfig?: unknown; abortSignal?: AbortSignal } }) => {
        const call: Call = { model: req.model, hadThinking: !!req.config?.thinkingConfig, signal: req.config?.abortSignal };
        calls.push(call);
        const p = plan(call, calls.length);
        if (p instanceof Error) throw p;
        const { delay = 0, chunks = ['{"is_question":', 'true}'] } = p === 'ok' ? {} : p;
        await sleep(delay, call.signal);
        return (async function* () {
          for (const text of chunks) yield { text };
        })();
      },
    },
  } as unknown as GoogleGenAI;
  return { ai, calls };
}

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}${cond ? '' : '  <- ' + detail}`);
  if (!cond) failures++;
}

async function fails(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return '';
  } catch (err) {
    return (err as Error).message || 'error';
  }
}

console.log('\nreadError unwrapping');
{
  const e = readError(REAL_503);
  check('pulls the human message out of JSON', e.message.startsWith('This model is currently experiencing high demand'), e.message);
  check('pulls status 503', e.status === 503, String(e.status));
  const n = readError(NESTED_503);
  check('unwraps JSON nested inside a message', n.message === 'This model is currently experiencing high demand.', n.message);
  check('keeps the 503 from the nested body', n.status === 503, String(n.status));
  const p = readError(PREFIXED_503);
  check('finds JSON after a text prefix', p.message === 'This model is currently experiencing high demand.', p.message);
  check('and its status, with none on the error', p.status === 503, String(p.status));
  const plain = readError(new Error('fetch failed'));
  check('a network error is kept as-is', plain.message === 'fetch failed' && plain.status === 503);
}

console.log('\nchain ordering');
resetHealth();
{
  const avail = suggestChain('availability');
  const quality = suggestChain('quality');
  check('default leads with flash-lite, the fast one that serves', CHAIN[0]!.model === 'gemini-3.5-flash-lite', CHAIN[0]!.model);
  check('unset env falls to availability order', suggestChain(undefined)[0]!.model === avail[0]!.model);
  check('SUGGEST_PRIORITY=quality leads with 3.8-flash', quality[0]!.model === 'gemini-3.8-flash', quality[0]!.model);
  check('QUALITY is case/space tolerant', suggestChain('  QUALITY ')[0]!.model === 'gemini-3.8-flash');
  check('an unknown value is treated as availability', suggestChain('banana')[0]!.model === avail[0]!.model);
  check('both orders cover the same models',
    new Set(avail.map((c) => c.model)).size === avail.length &&
    JSON.stringify(avail.map((c) => c.model).sort()) === JSON.stringify(quality.map((c) => c.model).sort()));
  check('no model is sent MINIMAL thinking (3.7/3.8 reject it)', CHAIN.every((c) => c.thinking !== 'MINIMAL'));
}

console.log('\nprimary succeeds');
resetHealth();
{
  const { ai, calls } = fake(() => ({ chunks: ['{"a":', '"hel', 'lo"}'] }));
  const r = await streamWithFallback(ai, CHAIN, 'x', {}, FAST);
  let text = '';
  for await (const t of r.chunks) text += t;
  check('uses the primary model', r.model === CHAIN[0]!.model, r.model);
  check('not flagged as a fallback', r.fellBack === false);
  check('only one call made', calls.length === 1, String(calls.length));
  check('streams every chunk, first included', text === '{"a":"hello"}', text);
}

console.log('\nprimary 503s fast');
resetHealth();
{
  const { ai } = fake((c) => (c.model === CHAIN[0]!.model ? REAL_503 : 'ok'));
  const t0 = Date.now();
  const r = await generateWithFallback(ai, CHAIN, 'x', {}, { ...FAST, hedgeMs: 5000 });
  const ms = Date.now() - t0;
  check('falls through to the second model', r.model === CHAIN[1]!.model, r.model);
  check('without waiting for the hedge timer', ms < 200, `${ms}ms`);
  check('flagged as a fallback', r.fellBack === true);
  check('primary is now cooling', liveOrder(CHAIN)[0]!.model !== CHAIN[0]!.model);
}

console.log('\nprimary stalls: hedge brings in the next model');
resetHealth();
{
  const { ai, calls } = fake((c) => (c.model === CHAIN[0]!.model ? { delay: 400 } : { delay: 10 }));
  const t0 = Date.now();
  const r = await generateWithFallback(ai, CHAIN, 'x', {}, FAST);
  const ms = Date.now() - t0;
  check('second model wins', r.model === CHAIN[1]!.model, r.model);
  check('well before the stalled one would have answered', ms < 200, `${ms}ms`);
  check('the stalled request is cancelled', calls[0]?.signal?.aborted === true);
  check('a stall is not a failure: primary not cooled', liveOrder(CHAIN)[0]!.model === CHAIN[0]!.model);
}

console.log('\nslow primary still wins if it answers first');
resetHealth();
{
  const { ai, calls } = fake((c) => (c.model === CHAIN[0]!.model ? { delay: 60 } : { delay: 300 }));
  const r = await generateWithFallback(ai, CHAIN, 'x', {}, FAST);
  check('primary wins', r.model === CHAIN[0]!.model, r.model);
  check('the hedge did start', calls.length >= 2, String(calls.length));
  check('and was cancelled', calls.slice(1).every((c) => c.signal?.aborted === true));
  check('not a fallback', r.fellBack === false);
}

console.log('\nparallelism is capped');
resetHealth();
{
  const { ai, calls } = fake(() => ({ delay: 300 }));
  await generateWithFallback(ai, CHAIN, 'x', {}, { ...FAST, maxParallel: 2 });
  check('never more than two in flight', calls.length === 2, String(calls.length));
}

console.log('\nevery model busy');
resetHealth();
{
  const { ai, calls } = fake(() => REAL_503);
  const t0 = Date.now();
  const msg = await fails(generateWithFallback(ai, CHAIN, 'x', {}, FAST));
  const ms = Date.now() - t0;
  check('tries every model in the chain', new Set(calls.map((c) => c.model)).size === CHAIN.length);
  check('gives each a second chance', calls.length === CHAIN.length * 2, String(calls.length));
  check('gives up well within the budget', ms < 300, `${ms}ms`);
  check('error is readable', msg.includes('Every model is busy'), msg);
}

console.log('\nevery model hangs');
resetHealth();
{
  const { ai, calls } = fake(() => ({ delay: 10_000 }));
  const t0 = Date.now();
  const msg = await fails(generateWithFallback(ai, CHAIN, 'x', {}, FAST));
  const ms = Date.now() - t0;
  check('stops at the budget', ms >= 580 && ms < 800, `${ms}ms`);
  check('reports it', msg.includes('Every model is busy') && msg.includes('timed out') && !msg.includes('no attempt was made'), msg);
  check('and cancels everything it started', calls.every((c) => c.signal?.aborted === true));
}

console.log('\ncaller cancels (a newer question arrived)');
resetHealth();
{
  const { ai, calls } = fake(() => ({ delay: 300 }));
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 60);
  const t0 = Date.now();
  const msg = await fails(streamWithFallback(ai, CHAIN, 'x', {}, { ...FAST, signal: ctl.signal }));
  check('rejects promptly', Date.now() - t0 < 150, `${Date.now() - t0}ms`);
  check('as an abort', msg === 'aborted', msg);
  check('cancelling every request', calls.every((c) => c.signal?.aborted === true));
  check('without cooling anything', liveOrder(CHAIN)[0]!.model === CHAIN[0]!.model);
}

console.log('\nan empty answer counts as a failure');
resetHealth();
{
  const { ai } = fake((c) => (c.model === CHAIN[0]!.model ? { chunks: [] } : 'ok'));
  const r = await generateWithFallback(ai, CHAIN, 'x', {}, FAST);
  check('falls back', r.model === CHAIN[1]!.model, r.model);
}

console.log('\nbad key (must not burn the whole chain)');
resetHealth();
{
  const { ai, calls } = fake(() => BAD_KEY);
  const msg = await fails(generateWithFallback(ai, CHAIN, 'x', {}, FAST));
  check('fails on the first call', calls.length === 1, String(calls.length));
  check('surfaces the real cause', msg.includes('API key not valid'), msg);
}

console.log('\nbad key while a hedge is in flight');
resetHealth();
{
  const { ai, calls } = fake((_c, n) => (n === 1 ? { delay: 300 } : BAD_KEY));
  const msg = await fails(generateWithFallback(ai, CHAIN, 'x', {}, FAST));
  check('aborts at once', msg.includes('API key not valid'), msg);
  check('cancelling the stalled request too', calls[0]?.signal?.aborted === true);
}

console.log('\nmodel rejects thinkingConfig');
resetHealth();
{
  const { ai, calls } = fake((c) => (c.hadThinking ? NO_THINKING : 'ok'));
  const r = await generateWithFallback(ai, CHAIN, 'x', {}, FAST);
  check('first attempt did send thinkingConfig', calls[0]?.hadThinking === true);
  check('retries the same model without thinking', r.model === CHAIN[0]!.model, r.model);
  check('second call dropped thinkingConfig', calls[1]?.hadThinking === false, JSON.stringify(calls));
  check('did not move to another model', new Set(calls.map((c) => c.model)).size === 1);
  check('not counted as a fallback', r.fellBack === false);
}

console.log('\na model with no thinking level never sends one');
resetHealth();
{
  const { ai, calls } = fake(() => 'ok');
  await generateWithFallback(ai, [{ model: 'm' }], 'x', {}, FAST);
  check('request omits thinkingConfig', calls[0]?.hadThinking === false);
}

console.log('\ncooldown: a failing model is not re-tried every question');
resetHealth();
{
  const dead = CHAIN[0]!.model;
  const { ai, calls } = fake((c) => (c.model === dead ? REAL_503 : 'ok'));

  const first = await generateWithFallback(ai, CHAIN, 'x', {}, FAST);
  const callsAfterFirst = calls.length;
  check('first question pays to discover the outage', callsAfterFirst > 1, String(callsAfterFirst));
  check('and still gets an answer', first.model !== dead, first.model);

  const t0 = Date.now();
  const second = await generateWithFallback(ai, CHAIN, 'x', {}, FAST);
  const ms = Date.now() - t0;
  check('second question skips the dead model entirely',
    !calls.slice(callsAfterFirst).some((c) => c.model === dead),
    JSON.stringify(calls.slice(callsAfterFirst).map((c) => c.model)));
  check('so it answers in one call', calls.length === callsAfterFirst + 1, String(calls.length - callsAfterFirst));
  check('and returns almost immediately', ms < 100, `${ms}ms`);
  check('still flagged as a fallback', second.fellBack === true);
}

console.log('\ncooldown expires so the preferred model comes back');
resetHealth();
{
  const dead = CHAIN[0]!.model;
  const { ai } = fake((c) => (c.model === dead ? REAL_503 : 'ok'));
  await generateWithFallback(ai, CHAIN, 'x', {}, FAST);
  check('demoted while cooling', liveOrder(CHAIN)[0]!.model !== dead, liveOrder(CHAIN)[0]!.model);
  const later = Date.now() + 130_000;
  check('restored after the cooldown window', liveOrder(CHAIN, later)[0]!.model === dead, liveOrder(CHAIN, later)[0]!.model);
}

console.log('\nrecovery clears the mark');
resetHealth();
{
  let down = true;
  const dead = CHAIN[0]!.model;
  const { ai } = fake((c) => (c.model === dead && down ? REAL_503 : 'ok'));
  await generateWithFallback(ai, CHAIN, 'x', {}, FAST);
  check('demoted after failing', liveOrder(CHAIN)[0]!.model !== dead);

  // A chain of one: with every candidate cooling, liveOrder falls back to the
  // configured order, so the recovered model gets tried again for real.
  down = false;
  const revived = await generateWithFallback(ai, [CHAIN[0]!], 'x', {}, FAST);
  check('serves once it recovers', revived.model === dead, revived.model);
  check('success clears the mark', liveOrder(CHAIN)[0]!.model === dead, liveOrder(CHAIN)[0]!.model);
}

console.log('\neverything cooling still attempts the chain');
resetHealth();
{
  const { ai, calls } = fake(() => REAL_503);
  await fails(generateWithFallback(ai, CHAIN, 'x', {}, FAST));
  const before = calls.length;
  check('all marked down', liveOrder(CHAIN).length === CHAIN.length);
  await fails(generateWithFallback(ai, CHAIN, 'x', {}, FAST));
  check('next question still tries rather than giving up blind', calls.length > before);
}

console.log('\nretired/unavailable model must not abort the chain');
resetHealth();
{
  const gone = CHAIN[0]!.model;
  const { ai, calls } = fake((c) => (c.model === gone ? RETIRED : 'ok'));
  const r = await generateWithFallback(ai, CHAIN, 'x', {}, FAST);
  check('still returns an answer', !!r.model && r.model !== gone, r.model);
  check('does not retry a model that cannot exist', calls.filter((c) => c.model === gone).length === 1,
    String(calls.filter((c) => c.model === gone).length));
  check('flagged as a fallback', r.fellBack === true);

  const before = calls.length;
  await generateWithFallback(ai, CHAIN, 'x', {}, FAST);
  check('never tried again on later questions', !calls.slice(before).some((c) => c.model === gone));
  check('dropped from the order entirely', !liveOrder(CHAIN).some((c) => c.model === gone));
}

console.log('\nevery model retired still reports honestly');
resetHealth();
{
  const { ai } = fake(() => RETIRED);
  const msg = await fails(generateWithFallback(ai, CHAIN, 'x', {}, FAST));
  check('surfaces an error rather than hanging', msg.length > 0, msg);
  check('names the underlying cause', /no longer available|busy/i.test(msg), msg);
}

console.log(failures === 0 ? '\nall checks passed\n' : `\n${failures} CHECK(S) FAILED\n`);
process.exit(failures === 0 ? 0 : 1);
