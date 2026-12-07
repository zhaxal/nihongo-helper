import type {
  Draft,
  KeyDetail,
  PhoneCallKind,
  PhonePrepResult,
  PhoneSessionMeta,
  SessionFile,
  SessionSummary,
  Speaker,
  Turn,
} from '../../shared/types';
import { cleanJaText } from '../../shared/romaji';
import { api, newId } from '../lib/api';
import { mergeKeyDetails } from '../lib/phone';
import { createStore } from '../lib/store';
import { MERGE_MS, isBackchannel } from '../lib/turns';

/** Text accumulating for a speaker who has not finished their turn yet. */
export interface LiveText {
  ja: string;
  en: string;
  /** The transcriber's running guess, replaced wholesale on each update. */
  interim: string;
  /** When text last arrived; the turn detector measures pauses from it. */
  at: number;
}

export interface SessionState {
  id: string;
  startedAt: number;
  turns: Turn[];
  /** Replies in the order they were drafted: the history you page through. */
  drafts: Draft[];
  /** Which draft is on screen; null follows the newest. */
  cursor: number | null;
  live: Record<Speaker, LiveText>;
  /** Set when this session was picked up from disk rather than started fresh. */
  resumedFrom: number | null;
  phone?: PhoneSessionMeta;
}

const emptyLive = (): LiveText => ({ ja: '', en: '', interim: '', at: 0 });

function fresh(): SessionState {
  return {
    id: newId(),
    startedAt: Date.now(),
    turns: [],
    drafts: [],
    cursor: null,
    live: { interviewer: emptyLive(), me: emptyLive() },
    resumedFrom: null,
  };
}

export const session = createStore<SessionState>(fresh());

let seq = 0;
const turnId = () => `t${Date.now().toString(36)}${(++seq).toString(36)}`;

// ---------------------------------------------------------------- live text

export function appendText(speaker: Speaker, ja = '', en = '') {
  session.set((s) => {
    const live = s.live[speaker];
    // English trails the Japanese it translates by a few hundred ms. If the
    // Japanese has already been committed as a turn, the English belongs to
    // that turn, not to whatever the interviewer says next.
    if (!ja && en && !live.ja.trim()) {
      const last = s.turns[s.turns.length - 1];
      if (last?.speaker === speaker && Date.now() - last.at < 4000) {
        const turns = s.turns.slice(0, -1).concat({ ...last, en: `${last.en ?? ''}${en}` });
        return { ...s, turns };
      }
    }
    return {
      ...s,
      live: {
        ...s.live,
        [speaker]: { ja: cleanJaText(live.ja + ja), en: live.en + en, interim: ja ? '' : live.interim, at: Date.now() },
      },
    };
  });
}

export function setInterim(speaker: Speaker, text: string) {
  session.set((s) => {
    const live = s.live[speaker];
    if (live.interim === text) return s;
    return { ...s, live: { ...s.live, [speaker]: { ...live, interim: text, at: Date.now() } } };
  });
}

/**
 * Commits what the speaker has said into the transcript and returns the turn.
 * A piece that follows the same speaker's last turn closely is merged into
 * it: a question split by a breath should read, and be answered, as one.
 */
export function endTurn(speaker: Speaker): Turn | null {
  let committed: Turn | null = null;
  session.set((s) => {
    const live = s.live[speaker];
    const ja = cleanJaText((live.ja || live.interim).trim());
    const en = live.en.trim();
    if (!ja && !en) return s;

    const now = Date.now();
    const last = s.turns[s.turns.length - 1];
    const cleared = { ...s.live, [speaker]: emptyLive() };
    // Do not glue a trailing backchannel ("はい。", "うん。") onto a question or
    // statement that already ended: that nod is a separate reaction, and
    // merging it would re-trigger drafting on the previous turn.
    const canMerge = last?.speaker === speaker
      && now - last.at < MERGE_MS[speaker]
      && !(speaker === 'interviewer' && isBackchannel(ja, en) && !isBackchannel(last.ja, last.en));
    if (canMerge) {
      const joiner = speaker === 'me' || /[。？?！!、]$/.test(last.ja) ? '' : ' ';
      committed = {
        ...last,
        ja: cleanJaText(`${last.ja}${joiner}${ja}`),
        en: [last.en, en].filter(Boolean).join(' ') || undefined,
        at: now,
      };
      return { ...s, turns: s.turns.slice(0, -1).concat(committed), live: cleared };
    }
    committed = { id: turnId(), speaker, ja, ...(en ? { en } : {}), at: now };
    return { ...s, turns: [...s.turns, committed], live: cleared };
  });
  return committed;
}

// ---------------------------------------------------------------- drafts

let cursorLocked = false;

export function setCursorLocked(locked: boolean) {
  cursorLocked = locked;
  if (!locked) {
    session.set((s) => (s.cursor === null ? s : { ...s, cursor: null }));
  }
}

export function addDraft(draft: Draft) {
  session.set((s) => {
    const keepPinned = (cursorLocked || s.cursor !== null) && s.drafts.length > 0;
    const pinnedIndex = s.cursor ?? s.drafts.length - 1;
    return {
      ...s,
      drafts: [...s.drafts, draft],
      cursor: keepPinned ? pinnedIndex : null,
    };
  });
}

export function stepCursor(delta: number) {
  session.set((s) => {
    if (!s.drafts.length) return s;
    const at = s.cursor ?? s.drafts.length - 1;
    const next = Math.max(0, Math.min(s.drafts.length - 1, at + delta));
    return { ...s, cursor: next === s.drafts.length - 1 && !cursorLocked ? null : next };
  });
}

// ---------------------------------------------------------------- persistence

function toFile(s: SessionState): SessionFile {
  return {
    id: s.id,
    mode: 'phone',
    startedAt: s.startedAt,
    updatedAt: Date.now(),
    turns: s.turns,
    drafts: s.drafts,
    ...(s.phone ? { phone: s.phone } : {}),
  };
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let savedTurns: Turn[] | null = null;
let savedDrafts: Draft[] | null = null;
let savedPhone: PhoneSessionMeta | undefined;

export const saveState = createStore<'idle' | 'saving' | 'error'>('idle');

/** True when the active session has turns, drafts, or phone metadata not yet saved to disk. */
export function hasUnsavedChanges(s: SessionState = session.get()): boolean {
  return (s.turns.length > 0 || s.drafts.length > 0) &&
    (s.turns !== savedTurns || s.drafts !== savedDrafts || s.phone !== savedPhone);
}

/** Persists the current session immediately when it has turns or drafts. */
export async function saveSessionNow(): Promise<void> {
  const s = session.get();
  if (!s.turns.length && !s.drafts.length) return;
  savedTurns = s.turns;
  savedDrafts = s.drafts;
  savedPhone = s.phone;
  saveState.set('saving');
  try {
    await api(`/api/sessions/${s.id}`, { method: 'PUT', body: toFile(s) });
    saveState.set('idle');
  } catch {
    // Kept in memory regardless; the next change tries again.
    savedTurns = savedDrafts = null;
    savedPhone = undefined;
    saveState.set('error');
  }
}

/**
 * Saves a second or so after the transcript, answers, or phone notes change.
 * A throttle, not a debounce: live text changes several times a second while
 * someone talks, and restarting the timer on each would never let it fire.
 */
if (typeof window !== 'undefined') {
  session.subscribe(() => {
    const s = session.get();
    if (saveTimer || !hasUnsavedChanges(s)) return;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void saveSessionNow();
    }, 1200);
  });

  // A closing tab gets one last try.
  window.addEventListener('pagehide', () => {
    const s = session.get();
    if (hasUnsavedChanges(s)) {
      void fetch(`/api/sessions/${s.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(toFile(s)),
        keepalive: true,
      });
    }
  });
}

/** Drafts cut off by a reload are shown as what they were. */
function settle(drafts: Draft[]): Draft[] {
  return drafts.map((d) =>
    d.status === 'streaming'
      ? { ...d, status: (d.romaji || (d.is_ivr && (d.ivr_options?.length ?? 0) > 0)) ? 'done' : 'error' }
      : d,
  );
}

export function loadSession(file: SessionFile) {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  cursorLocked = false;
  const drafts = settle(file.drafts);
  const phone = file.phone;
  savedTurns = file.turns;
  savedDrafts = drafts;
  savedPhone = phone;
  session.set({
    id: file.id,
    startedAt: file.startedAt,
    turns: file.turns,
    drafts,
    cursor: null,
    live: { interviewer: emptyLive(), me: emptyLive() },
    resumedFrom: file.updatedAt,
    ...(phone ? { phone } : {}),
  });
}

function resetTo(next: SessionState): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  cursorLocked = false;
  if (typeof window !== 'undefined') void saveSessionNow();
  const hasContent = next.turns.length > 0 || next.drafts.length > 0;
  savedTurns = next.turns.length ? null : next.turns;
  savedDrafts = next.drafts.length ? null : next.drafts;
  savedPhone = hasContent ? undefined : next.phone;
  session.set(next);
}

/** Starts a new phone call session. The previous one is already saved. */
export function newSession(): void {
  resetTo(fresh());
}

// ---------------------------------------------------------------- phone call

const defaultPhoneMeta = (): PhoneSessionMeta => ({
  kind: 'unexpected',
  goal: '',
  details: '',
  summary: '',
  keyDetails: [],
});

/** Starts a Phone Call session, optionally pre-loading the prepared opening line as the first draft. */
export function startPhoneSession(init: {
  kind: PhoneCallKind;
  goal: string;
  details: string;
  prep?: PhonePrepResult;
}): void {
  const opening = init.prep?.opening;
  const hasOpening = !!(opening && (opening.japanese.trim() || opening.romaji.trim()));
  const drafts: Draft[] = hasOpening
    ? [{
        id: newId('d'),
        at: Date.now(),
        intent: 'respond',
        status: 'done',
        understood: init.goal.trim() || 'Opening line',
        japanese: opening.japanese,
        romaji: opening.romaji,
        english: opening.english,
        key_vocab: [],
        followup_risk: '',
        prepared: 'Opening',
      }]
    : [];

  const phone: PhoneSessionMeta = {
    kind: init.kind,
    goal: init.goal,
    details: init.details,
    summary: '',
    keyDetails: [],
    ...(init.prep ? { prep: init.prep } : {}),
  };

  resetTo({
    ...fresh(),
    drafts,
    phone,
  });
}

/** Updates the live 1-line English caller summary without disturbing the transcript. */
export function updatePhoneSummary(summary: string): void {
  const clean = summary.trim();
  if (!clean) return;
  session.set((s) => {
    const phone = s.phone ?? defaultPhoneMeta();
    if (phone.summary === clean) return s;
    return { ...s, phone: { ...phone, summary: clean } };
  });
}

/** Merges newly extracted call key details into the active phone session. */
export function mergePhoneKeyDetails(incoming: KeyDetail[]): void {
  if (!incoming.length) return;
  session.set((s) => {
    const phone = s.phone ?? defaultPhoneMeta();
    const keyDetails = mergeKeyDetails(phone.keyDetails, incoming);
    const unchanged =
      keyDetails.length === phone.keyDetails.length &&
      keyDetails.every((d, i) => {
        const prev = phone.keyDetails[i]!;
        return (
          d.category === prev.category &&
          d.label === prev.label &&
          d.value_en === prev.value_en &&
          d.value_ja === prev.value_ja
        );
      });
    if (unchanged) return s;
    return { ...s, phone: { ...phone, keyDetails } };
  });
}

/** Removes one key detail chip by index from the active phone session. */
export function dismissPhoneKeyDetail(index: number): void {
  session.set((s) => {
    if (!s.phone) return s;
    if (index < 0 || index >= s.phone.keyDetails.length) return s;
    const keyDetails = s.phone.keyDetails.filter((_, i) => i !== index);
    return { ...s, phone: { ...s.phone, keyDetails } };
  });
}

/** How recent a session must be to reopen it on load: a reload, not tomorrow. */
const RESUME_WINDOW_MS = 6 * 60 * 60 * 1000;

function canRestoreInto(startId: string): boolean {
  const cur = session.get();
  return cur.id === startId && !cur.turns.length && !cur.drafts.length && !cur.phone;
}

/** On startup: pick up a recent phone call interrupted by a reload or crash. */
export async function restoreRecent(): Promise<void> {
  const startId = session.get().id;
  try {
    const { sessions } = await api<{ sessions: SessionSummary[] }>('/api/sessions');
    const latest = sessions[0];
    if (!latest || Date.now() - latest.updatedAt > RESUME_WINDOW_MS) return;
    // Something may have been heard or started while the list was loading.
    if (!canRestoreInto(startId)) return;
    const file = await api<SessionFile>(`/api/sessions/${latest.id}`);
    // Re-check after the second fetch so an in-flight session load cannot clobber a newly started session.
    if (!canRestoreInto(startId) || file.mode !== 'phone') return;
    loadSession(file);
  } catch {
    // No saved sessions, or the server is down: start fresh.
  }
}

export function currentFile(): SessionFile {
  return toFile(session.get());
}
