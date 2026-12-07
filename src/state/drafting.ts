import type {
  Adjustment,
  Draft,
  DraftEvent,
  DraftIntent,
  PhoneDraftContext,
  Turn,
  WireDraft,
  WireTurn,
} from '../../shared/types';
import { errorText, ndjson, newId } from '../lib/api';
import { nextStall, type Phrase } from '../lib/phrases';
import { createStore } from '../lib/store';
import { hasQuestionSignal, isBackchannel, looksLikeQuestion } from '../lib/turns';
import { activity } from './activity';
import { addDraft, mergePhoneKeyDetails, session, setCursorLocked, updatePhoneSummary } from './session';

export interface DraftingState {
  /** The answer being written right now, before it earns a place in history. */
  pending: Draft | null;
  /** Whether what is being answered is known to be a question: from its
   *  wording at the start, or from the model once it has said so. */
  question: boolean;
  /** A line to say while the answer is on its way (see syncFiller). */
  stall: Phrase | null;
  error: string | null;
  /** Draft automatically when the interviewer finishes. */
  auto: boolean;
  /** A backup phrase pinned to the screen. */
  phrase: Phrase | null;
  /** Keeps the current answer pinned on screen even if new drafts arrive. */
  locked: boolean;
}

export const drafting = createStore<DraftingState>({
  pending: null,
  question: false,
  stall: null,
  error: null,
  auto: true,
  phrase: null,
  locked: false,
});

let inflight: AbortController | null = null;

const ADJUST_LABEL: Record<Adjustment, string> = {
  shorter: 'Shorter',
  simpler: 'Simpler',
  longer: 'More detail',
  rephrase: 'Said another way',
};

/** The draft on screen when nothing is being written. */
export function shownDraft(): Draft | undefined {
  const s = session.get();
  return s.drafts[s.cursor ?? s.drafts.length - 1];
}

function wire(turns: Turn[]): WireTurn[] {
  return turns.map((t) => ({ speaker: t.speaker, ja: t.ja, ...(t.en ? { en: t.en } : {}) }));
}

/**
 * What the drafter sees: the transcript, plus whatever the interviewer is
 * saying right now. "Draft now" is often pressed before a turn has formally
 * ended, and the question is exactly that unfinished line.
 *
 * When the candidate's mic is off, no `me` turns are recorded in `s.turns`;
 * we interleave the drafted answers that fell between interviewer turns so the
 * model knows earlier questions were already answered.
 */
export function conversation(uptoTurnId?: string): Turn[] {
  const s = session.get();
  let base: Turn[];
  if (uptoTurnId) {
    const at = s.turns.findIndex((t) => t.id === uptoTurnId);
    base = at >= 0 ? s.turns.slice(0, at + 1) : s.turns;
  } else {
    const live = s.live.interviewer;
    const ja = live.ja.trim();
    base = ja
      ? [...s.turns, { id: 'live', speaker: 'interviewer', ja, en: live.en.trim() || undefined, at: Date.now() }]
      : s.turns;
  }

  // Strip earlier pure backchannel turns ("はい。", "うん。") so they neither
  // consume context window slots nor split an interviewer question from the
  // drafted answer that followed it.
  base = base.filter(
    (t, i) => i === base.length - 1 || t.speaker !== 'interviewer' || !isBackchannel(t.ja, t.en),
  );

  if (!s.drafts.length || base.length < 2) return base;
  const out: Turn[] = [];
  const usedDraftIds = new Set<string>();
  for (let i = 0; i < base.length; i++) {
    const cur = base[i]!;
    out.push(cur);
    const next = base[i + 1];
    if (cur.speaker === 'interviewer' && next?.speaker === 'interviewer') {
      const answered = [...s.drafts]
        .reverse()
        .find((d) => !usedDraftIds.has(d.id) && d.status === 'done' && d.japanese.trim() && d.at >= cur.at - 500 && d.at <= next.at);
      if (answered) {
        usedDraftIds.add(answered.id);
        out.push({ id: answered.id, speaker: 'me', ja: answered.japanese, at: answered.at });
      }
    }
  }
  return out;
}

/** Persists live caller summary and extracted facts onto the active phone session. */
export function applyPhoneMetadata(draft: Partial<WireDraft>): void {
  if (draft.call_summary?.trim()) updatePhoneSummary(draft.call_summary);
  if (draft.key_details?.length) mergePhoneKeyDetails(draft.key_details);
}

/** True when a draft has either spoken romaji or at least one IVR keypad option. */
export function isCompleteDraft(draft: Pick<Draft, 'romaji' | 'is_ivr' | 'ivr_options'>): boolean {
  if (draft.romaji.trim().length > 0) return true;
  return !!(draft.is_ivr && (draft.ivr_options?.length ?? 0) > 0);
}

export interface DraftAsk {
  intent: DraftIntent;
  note?: string;
  adjust?: Adjustment;
  /** Answer this turn rather than the latest one. */
  uptoTurnId?: string;
  /** Explicit user trigger: unlocks pinned answers and shows the new draft immediately. */
  manual?: boolean;
}

export async function requestDraft(ask: DraftAsk): Promise<void> {
  // A newer question supersedes whatever was being drafted -- but an answer
  // already on screen may be the one being read aloud, so it is kept.
  const manual = ask.manual ?? ask.intent !== 'respond';
  const superseded = drafting.get().pending;
  const previous = ask.intent === 'adjust'
    ? (shownDraft() ?? (superseded?.romaji ? superseded : undefined))
    : undefined;
  if (ask.intent === 'adjust' && !previous) return;
  inflight?.abort();
  if (superseded?.romaji && !shownDraft() && /[。.?!？！]\s*$/.test(superseded.romaji)) {
    addDraft({ ...superseded, status: 'done' });
  }
  if (manual) setCursorLocked(false);
  const ctl = new AbortController();
  inflight = ctl;

  const turns = conversation(ask.uptoTurnId).slice(-24);

  const lastAsked = [...turns].reverse().find((t) => t.speaker === 'interviewer');
  const questionish = ask.intent !== 'respond' || (!!lastAsked && looksLikeQuestion(lastAsked.ja, lastAsked.en));

  const draft: Draft = {
    id: newId('d'),
    at: Date.now(),
    intent: ask.intent,
    note: ask.intent === 'ask' ? ask.note : ask.adjust ? ADJUST_LABEL[ask.adjust] : undefined,
    status: 'streaming',
    understood: previous?.understood ?? '',
    japanese: '',
    romaji: '',
    english: '',
    key_vocab: [],
    followup_risk: '',
  };
  drafting.set((d) => ({
    ...d,
    pending: draft,
    question: questionish,
    error: null,
    phrase: null,
    ...(manual ? { locked: false } : {}),
  }));

  const update = (patch: Partial<Draft>) => {
    if (inflight !== ctl) return;
    drafting.set((d) => (d.pending ? { ...d, pending: { ...d.pending, ...patch } } : d));
  };

  const phone = session.get().phone;
  const phoneContext: PhoneDraftContext = {
    kind: phone?.kind ?? 'unexpected',
    goal: phone?.goal ?? '',
    details: phone?.details ?? '',
    ...(phone?.summary ? { existingSummary: phone.summary } : {}),
    ...(phone?.keyDetails.length ? { existingKeyDetails: phone.keyDetails } : {}),
    ...(phone?.prep?.likelyQuestions.length ? { prepared: phone.prep.likelyQuestions } : {}),
  };

  try {
    const res = await fetch('/api/draft', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        intent: ask.intent,
        turns: wire(turns),
        phoneContext,
        note: ask.note,
        adjust: ask.adjust,
        previous: previous && {
          japanese: previous.japanese,
          english: previous.english,
          understood: previous.understood,
        },
      }),
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(await errorText(res));

    for await (const ev of ndjson<DraftEvent>(res)) {
      if (inflight !== ctl) return;
      if (ev.type === 'start') {
        if (ev.fellBack) update({ servedBy: ev.model });
      } else if (ev.type === 'error') {
        throw new Error(ev.message);
      } else {
        const d: Partial<WireDraft> = ev.draft;
        // Persist caller summary and extracted key details before aborting on non-questions.
        applyPhoneMetadata(d);
        if (d.is_question === false) {
          // A greeting, or they are still explaining: leave the last usable
          // answer on screen, and stop paying for tokens nobody will read.
          ctl.abort();
          drafting.set((s) => ({ ...s, pending: null, question: false, stall: null }));
          return;
        }
        if (d.is_question && !drafting.get().question) drafting.set((s) => ({ ...s, question: true }));
        update({
          // A reworked answer still answers the same question: keep its label.
          ...(d.understood !== undefined && !previous ? { understood: d.understood } : {}),
          ...(d.japanese !== undefined ? { japanese: d.japanese } : {}),
          ...(d.romaji !== undefined ? { romaji: d.romaji } : {}),
          ...(d.english !== undefined ? { english: d.english } : {}),
          ...(d.key_vocab ? { key_vocab: d.key_vocab } : {}),
          ...(d.followup_risk !== undefined ? { followup_risk: d.followup_risk } : {}),
          ...(d.prepared ? { prepared: d.prepared } : {}),
          ...(d.is_ivr !== undefined ? { is_ivr: d.is_ivr } : {}),
          ...(d.ivr_options ? { ivr_options: d.ivr_options } : {}),
        });
        if (ev.type === 'final') {
          const done = { ...drafting.get().pending!, status: 'done' as const };
          if (!isCompleteDraft(done)) throw new Error('The model returned an empty answer.');
          // Explicit user actions (adjust / ask / manual Draft now) always unlock and show the new result.
          if (manual && drafting.get().locked) {
            setCursorLocked(false);
            drafting.set((st) => ({ ...st, locked: false }));
          }
          const s = session.get();
          // The same prepared answer matched twice in a row is one answer, not two.
          const prev = s.drafts[s.drafts.length - 1];
          const samePrepared = !done.is_ivr && !prev?.is_ivr && !!done.romaji && prev?.romaji === done.romaji;
          if (samePrepared) {
            if ((manual || !drafting.get().locked) && s.cursor !== null) session.set({ ...s, cursor: null });
          } else {
            addDraft(done);
          }
          drafting.set((st) => ({ ...st, pending: null, question: false, stall: null }));
        }
      }
    }
    // The stream closed without a final answer: the server restarted, or
    // the connection dropped.
    if (inflight === ctl && drafting.get().pending) throw new Error('The answer was cut off.');
  } catch (err) {
    if ((err as Error).name === 'AbortError' || inflight !== ctl) return;
    const message = (err as Error).message;
    const partial = drafting.get().pending;
    // Half an answer you can already read beats none.
    if (partial && (partial.romaji || (partial.is_ivr && partial.ivr_options?.length)) && !shownDraft()) {
      addDraft({ ...partial, status: 'error', error: message });
    }
    drafting.set((s) => ({ ...s, pending: null, question: false, stall: null, error: message }));
  } finally {
    if (inflight === ctl) inflight = null;
  }
}

/** Grace period after a draft finishes during which non-question remarks are ignored. */
const RECENT_DRAFT_GRACE_MS = 10_000;

export function shouldAutoDraft(turn: Turn, now = Date.now()): boolean {
  if (!drafting.get().auto) return false;
  // One or two characters is an いや or a はい, not a question.
  if (turn.ja.replace(/[\s、。？?！!]/g, '').length <= 3) return false;
  if (isBackchannel(turn.ja, turn.en)) return false;

  // If an answer was just put on screen (or you are currently speaking it)
  // and the interviewer's remark has no question signal at all (e.g. they
  // are repeating your words while taking notes), do not clobber the answer.
  const s = session.get();
  const lastDraft = s.drafts[s.drafts.length - 1];
  const recentlyDrafted = !!lastDraft && now - lastDraft.at < RECENT_DRAFT_GRACE_MS;
  if ((recentlyDrafted || activity.get().meTalking) && !hasQuestionSignal(turn.ja, turn.en)) {
    return false;
  }
  return true;
}

/** The interviewer finished speaking. */
export function onInterviewerTurn(turn: Turn) {
  if (!shouldAutoDraft(turn)) return;
  void requestDraft({ intent: 'respond' });
}

export function cancelDraft() {
  inflight?.abort();
  inflight = null;
  drafting.set((s) => ({ ...s, pending: null, question: false, stall: null }));
}

export function setAuto(auto: boolean) {
  drafting.set((s) => ({ ...s, auto }));
}

export function toggleLock(force?: boolean) {
  const next = force ?? !drafting.get().locked;
  setCursorLocked(next);
  drafting.set((s) => ({ ...s, locked: next }));
}

export function jumpToLatestDraft() {
  setCursorLocked(false);
  drafting.set((s) => ({ ...s, locked: false }));
  session.set((s) => (s.cursor === null ? s : { ...s, cursor: null }));
}

export function showPhrase(phrase: Phrase | null) {
  drafting.set((s) => ({ ...s, phrase: s.phrase === phrase ? null : phrase }));
}

export function dismissError() {
  drafting.set((s) => ({ ...s, error: null }));
}

// ---------------------------------------------------------------- filler

/** Less than this is an あいづち, not something to answer. */
const FILLER_MIN_CHARS = 8;

/**
 * Whether a line to say belongs on screen right now.
 *
 * The wait for an answer starts when the interviewer stops talking, not when
 * the transcript catches up (~1.3s later) or the turn is confirmed (~1.7s),
 * so the audio decides: they said something real, then went quiet. From
 * there it stays up until the answer starts arriving -- unless they carry on
 * talking, or it is you who is talking (mid-answer, their なるほど is not a
 * question to fill before).
 */
function fillerWanted(): boolean {
  const a = activity.get();
  const d = drafting.get();
  if (a.meTalking || d.phrase || d.locked) return false;
  if (d.pending) return d.pending.intent !== 'adjust' && !d.pending.romaji && !a.tabLoud;
  // With auto-draft off, no answer is coming to fill the wait for.
  if (!d.auto || !a.tabPaused) return false;
  const live = session.get().live.interviewer;
  if (isBackchannel(live.ja, live.en)) return false;
  return live.ja.trim().length >= FILLER_MIN_CHARS;
}

let hideFiller: ReturnType<typeof setTimeout> | undefined;

/**
 * Puts the filler up or takes it down. Hiding waits a moment, because the
 * turn being confirmed and its draft starting are two steps: without the
 * grace the line would blink out and come back as a different phrase,
 * mid-read. Until it is known to be a question, only phrases that also fit
 * after a remark are used.
 */
function syncFiller() {
  const want = fillerWanted();
  const current = drafting.get().stall;
  if (want) {
    clearTimeout(hideFiller);
    hideFiller = undefined;
    if (!current) drafting.set((d) => ({ ...d, stall: nextStall(d.question) }));
  } else if (current && !hideFiller) {
    hideFiller = setTimeout(() => {
      hideFiller = undefined;
      if (!fillerWanted()) drafting.set((d) => (d.stall ? { ...d, stall: null } : d));
    }, 250);
  }
}

let lastSessionId = session.get().id;
session.subscribe(() => {
  const id = session.get().id;
  if (id !== lastSessionId) {
    lastSessionId = id;
    inflight?.abort();
    inflight = null;
    clearTimeout(hideFiller);
    hideFiller = undefined;
    drafting.set((d) => ({
      ...d,
      pending: null,
      question: false,
      stall: null,
      error: null,
      phrase: null,
      locked: false,
    }));
    return;
  }
  syncFiller();
});
drafting.subscribe(syncFiller);
activity.subscribe(syncFiller);
