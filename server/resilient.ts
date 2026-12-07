import {
  ThinkingLevel,
  type GenerateContentConfig,
  type GenerateContentResponse,
  type GoogleGenAI,
} from '@google/genai';

/**
 * Flash models fall over under load, and during a live interview a 503 lands
 * at exactly the moment you cannot afford one.
 *
 * Measured on a normal weekday (Sept 2026): flash-lite streamed its first
 * token in ~0.9s and finished in ~2.2s. The larger Flash models took ~5s to
 * their first token when they answered at all, and their 503s took 2-5s to
 * come back -- so trying models one after another spends the whole budget
 * learning that each is busy.
 *
 * So requests are hedged: start the first model, and if nothing has arrived
 * by the hedge delay, start the next one alongside it. The first to produce
 * text wins and the rest are cancelled. A fast failure moves on immediately.
 */
export interface Candidate {
  model: string;
  /** Omitted where a model's thinking support is unknown or unsupported. */
  thinking?: ThinkingLevel;
}

// MINIMAL is rejected by 3.7 and 3.8 with a 400; LOW is accepted everywhere,
// flash-lite included.
const FLASH_38: Candidate = { model: 'gemini-3.8-flash', thinking: ThinkingLevel.LOW };
const FLASH_37: Candidate = { model: 'gemini-3.7-flash', thinking: ThinkingLevel.LOW };
const FLASH_36: Candidate = { model: 'gemini-3.6-flash', thinking: ThinkingLevel.LOW };
const FLASH_35: Candidate = { model: 'gemini-3.5-flash', thinking: ThinkingLevel.LOW };
const FLASH_LITE: Candidate = { model: 'gemini-3.5-flash-lite', thinking: ThinkingLevel.LOW };

/**
 * Lead with the model that is actually serving, and fast. Drafting a few short
 * sentences from a profile is not a reasoning-heavy task, so reliability and
 * latency are worth more than the last few points of polish.
 *
 * Run `npm run doctor` to see what your key gets today; the cooldown below
 * re-sorts this order from real results within one question.
 */
const AVAILABILITY_FIRST: Candidate[] = [FLASH_LITE, FLASH_35, FLASH_36, FLASH_37, FLASH_38];

/** Lead with the strongest model and accept the contention. Hedging still
 *  brings the faster ones in when it stalls. */
const QUALITY_FIRST: Candidate[] = [FLASH_38, FLASH_37, FLASH_36, FLASH_35, FLASH_LITE];

/**
 * Order is a judgement call that is easier to make after a dry run, so it is
 * a setting rather than a code edit: SUGGEST_PRIORITY=quality to flip it.
 */
export function suggestChain(priority = process.env.SUGGEST_PRIORITY): Candidate[] {
  return priority?.trim().toLowerCase() === 'quality' ? QUALITY_FIRST : AVAILABILITY_FIRST;
}

const TRANSIENT = new Set([429, 500, 502, 503, 504]);

/**
 * How long a model that just failed gets pushed to the back of the chain.
 * Outages last minutes; an interview answer is needed in seconds, and every
 * question should not pay to rediscover the same one.
 */
const COOLDOWN_MS = 120_000;

/** model -> when it last failed transiently. Process-local and intentionally
 *  forgetful: a restart should re-probe rather than inherit stale pessimism. */
const cooling = new Map<string, number>();

/**
 * Models this key cannot use at all -- retired, or never enabled for the
 * account. Unlike a 503 this will not heal, so it is remembered without a
 * timer and simply skipped.
 */
const unavailable = new Set<string>();

function inCooldown(model: string, now: number): boolean {
  const at = cooling.get(model);
  return at !== undefined && now - at < COOLDOWN_MS;
}

/**
 * Configured order, minus any model known to be failing right now.
 * Stable within each group, so the configured preference still decides ties.
 */
export function liveOrder(chain: Candidate[], now = Date.now()): Candidate[] {
  const usable = chain.filter((c) => !unavailable.has(c.model));
  // Everything ruled out: let the caller try anyway and report a real error.
  if (usable.length === 0) return chain;
  const healthy = usable.filter((c) => !inCooldown(c.model, now));
  const suspect = usable.filter((c) => inCooldown(c.model, now));
  // All cooling means the outage is broad; try them anyway rather than
  // refusing to do anything.
  return healthy.length ? [...healthy, ...suspect] : usable;
}

/** Exposed so tests can start from a known state. */
export function resetHealth(): void {
  cooling.clear();
  unavailable.clear();
}

export interface ApiFailure {
  message: string;
  status: number;
}

/** The SDK stuffs the upstream JSON body into Error.message; dig out the text.
 *  Some errors nest a second JSON body inside the first message. */
export function readError(err: unknown): ApiFailure {
  const status = Number((err as { status?: number })?.status ?? 0);
  let raw = String((err as Error)?.message ?? err);
  let code = status;
  for (let depth = 0; depth < 3; depth++) {
    const start = raw.indexOf('{');
    if (start < 0) break;
    try {
      const body = JSON.parse(raw.slice(start));
      const e = body?.error ?? body;
      if (!e?.message) break;
      raw = String(e.message);
      code = Number(e.code ?? code) || code;
    } catch {
      break; // Not a JSON body -- a network or parse failure. Use it as-is.
    }
  }
  return { message: raw, status: code || (status ? status : 503) };
}

function isTransient(f: ApiFailure): boolean {
  return TRANSIENT.has(f.status) || /overload|high demand|unavailable|timeout|fetch failed/i.test(f.message);
}

/**
 * The model is not usable by this key: retired, renamed, or not enabled.
 * Distinct from a bad request, because the next model in the chain may well
 * work -- which is the entire point of having a chain.
 */
function isUnavailable(f: ApiFailure): boolean {
  // Deliberately narrow. Phrases like "... is not supported for this model"
  // also describe a rejected config field, which IS retryable, so matching on
  // them would retire a perfectly good model.
  return f.status === 404 || /no longer available|is not found/i.test(f.message);
}

/** True when the model rejected a config field rather than the request itself. */
function rejectsThinking(f: ApiFailure): boolean {
  return f.status === 400 && /thinking/i.test(f.message);
}

function withStatus(f: ApiFailure): Error {
  return Object.assign(new Error(f.message), { status: f.status });
}

function busy(last: ApiFailure): Error {
  return Object.assign(
    new Error(`Every model is busy right now (${last.status}: ${last.message}). Try again in a moment.`),
    { status: last.status },
  );
}

export interface StreamOptions {
  /** Cancels everything, including the winning stream after it has started. */
  signal?: AbortSignal;
  /** Start the next model when nothing has arrived for this long. */
  hedgeMs?: number;
  /** Give up when no model has produced text by then. */
  budgetMs?: number;
  /** Most requests in flight at once. */
  maxParallel?: number;
}

const HEDGE_MS = 1500;
/** First-token ceiling. An answer that starts after you have begun talking
 *  is worse than none. */
const BUDGET_MS = 9000;
const MAX_PARALLEL = 3;

export interface StreamResult {
  model: string;
  /** True when the first-choice model did not serve this response. It may be
   *  a weaker OR a stronger model, depending on the configured order. */
  fellBack: boolean;
  /** Text as it arrives, first chunk included. */
  chunks: AsyncGenerator<string>;
}

interface Attempt {
  candidate: Candidate;
  ctl: AbortController;
}

async function firstText(
  ai: GoogleGenAI,
  candidate: Candidate,
  dropThinking: boolean,
  contents: string,
  baseConfig: GenerateContentConfig,
  signal: AbortSignal,
): Promise<{ gen: AsyncGenerator<GenerateContentResponse>; first: string }> {
  const config: GenerateContentConfig = { ...baseConfig, abortSignal: signal };
  if (candidate.thinking && !dropThinking) {
    config.thinkingConfig = { thinkingLevel: candidate.thinking };
  } else {
    delete config.thinkingConfig;
  }
  const gen = await ai.models.generateContentStream({ model: candidate.model, contents, config });
  for (;;) {
    const { value, done } = await gen.next();
    // An empty answer is a capacity symptom as often as anything else.
    if (done) throw Object.assign(new Error('The model returned an empty answer.'), { status: 502 });
    const text = value.text;
    if (text) return { gen, first: text };
  }
}

async function* rest(gen: AsyncGenerator<GenerateContentResponse>, first: string): AsyncGenerator<string> {
  yield first;
  for await (const chunk of gen) {
    const text = chunk.text;
    if (text) yield text;
  }
}

export function streamWithFallback(
  ai: GoogleGenAI,
  chain: Candidate[],
  contents: string,
  baseConfig: GenerateContentConfig,
  opts: StreamOptions = {},
): Promise<StreamResult> {
  const hedgeMs = opts.hedgeMs ?? HEDGE_MS;
  const budgetMs = opts.budgetMs ?? BUDGET_MS;
  const maxParallel = opts.maxParallel ?? MAX_PARALLEL;
  const preferred = chain[0]?.model;

  return new Promise<StreamResult>((resolve, reject) => {
    const queue = [...liveOrder(chain)];
    /** Transient failures get one more go once everything else has had one. */
    const second: Candidate[] = [];
    const retried = new Set<string>();
    const running = new Set<Attempt>();
    let last: ApiFailure = { message: 'no attempt was made', status: 500 };
    let hadFailure = false;
    let settled = false;
    let hedge: ReturnType<typeof setTimeout> | undefined;

    const cancel = (keep?: Attempt) => {
      for (const a of running) if (a !== keep) a.ctl.abort();
      running.clear();
    };

    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(hedge);
      clearTimeout(budget);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const onAbort = () => {
      cancel();
      settle(() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    };

    const budget = setTimeout(() => {
      cancel();
      const timeoutLabel = budgetMs >= 1000 ? `${Math.round(budgetMs / 1000)}s` : `${budgetMs}ms`;
      const cause = hadFailure ? last : { message: `timed out after ${timeoutLabel}`, status: 504 };
      settle(() => reject(busy(cause)));
    }, budgetMs);

    const armHedge = () => {
      clearTimeout(hedge);
      hedge = setTimeout(launchNext, hedgeMs);
    };

    function launchNext() {
      if (settled) return;
      if (running.size >= maxParallel) return armHedge();
      const next = queue.shift() ?? second.shift();
      if (!next) {
        if (running.size === 0) settle(() => reject(busy(last)));
        return;
      }
      launch(next, false);
      armHedge();
    }

    function launch(candidate: Candidate, dropThinking: boolean) {
      const attempt: Attempt = { candidate, ctl: new AbortController() };
      running.add(attempt);
      const signal = opts.signal ? AbortSignal.any([opts.signal, attempt.ctl.signal]) : attempt.ctl.signal;

      firstText(ai, candidate, dropThinking, contents, baseConfig, signal).then(
        ({ gen, first }) => {
          if (settled) {
            attempt.ctl.abort();
            return;
          }
          running.delete(attempt);
          // Proven healthy: clear any stale suspicion.
          cooling.delete(candidate.model);
          cancel();
          settle(() => resolve({
            model: candidate.model,
            fellBack: candidate.model !== preferred,
            chunks: rest(gen, first),
          }));
        },
        (err: unknown) => {
          running.delete(attempt);
          if (settled) return;
          const f = readError(err);
          last = f;
          hadFailure = true;

          if (rejectsThinking(f) && !dropThinking && candidate.thinking) {
            // Same model, minus the field it objected to. Not a fallback.
            launch(candidate, true);
            return;
          }
          if (isUnavailable(f)) {
            // Nothing to retry here, and no reason to try it again next time.
            unavailable.add(candidate.model);
            console.warn(`[draft] ${candidate.model} not available to this key, skipping`);
            launchNext();
            return;
          }
          if (!isTransient(f)) {
            // A real rejection (bad key, bad schema, safety) will not improve
            // on retry and would fail identically on every other model.
            cancel();
            settle(() => reject(withStatus(f)));
            return;
          }
          // Remember, so the next question does not pay to learn this again.
          cooling.set(candidate.model, Date.now());
          console.warn(`[draft] ${candidate.model} unavailable (${f.status}), falling back`);
          if (!retried.has(candidate.model)) {
            retried.add(candidate.model);
            second.push(candidate);
          }
          launchNext();
        },
      );
    }

    if (opts.signal?.aborted) return onAbort();
    opts.signal?.addEventListener('abort', onAbort);
    launchNext();
  });
}

export interface GenerateResult {
  text: string;
  model: string;
  fellBack: boolean;
}

/** The same chain, collected into one string. For work nobody is waiting on
 *  mid-sentence, so the budget is looser. */
export async function generateWithFallback(
  ai: GoogleGenAI,
  chain: Candidate[],
  contents: string,
  baseConfig: GenerateContentConfig,
  opts: StreamOptions = {},
): Promise<GenerateResult> {
  const res = await streamWithFallback(ai, chain, contents, baseConfig, opts);
  let text = '';
  for await (const chunk of res.chunks) text += chunk;
  return { text, model: res.model, fellBack: res.fellBack };
}
