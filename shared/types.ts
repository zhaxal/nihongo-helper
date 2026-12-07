/**
 * Shapes that cross the wire between the browser and the local server.
 * Kept free of runtime imports so both sides can share them.
 */

export type PhoneCallKind = 'planned' | 'unexpected';

export type KeyDetailCategory = 'price' | 'date' | 'number' | 'name' | 'action' | 'other';

export interface KeyDetail {
  category: KeyDetailCategory;
  label: string;
  value_en: string;
  value_ja: string;
}

export interface IvrOption {
  key: string;
  label_en: string;
  label_ja: string;
}

export interface PhoneSetup {
  name: string;
  nameKatakana: string;
  phone: string;
  postalCode: string;
  addressJa: string;
  addressRomaji: string;
  dob: string;
  email: string;
  notes: string;
  /** Names and terms the transcriber should expect to hear. */
  vocabulary: string[];
}

export interface PhonePreparedItem {
  id: string;
  question_ja: string;
  question_en: string;
  answer: PrepAnswer;
}

export interface PhonePrepResult {
  opening: PrepAnswer;
  likelyQuestions: PhonePreparedItem[];
  vocabulary: string[];
}

export interface PhoneSessionMeta {
  kind: PhoneCallKind;
  goal: string;
  details: string;
  summary: string;
  keyDetails: KeyDetail[];
  prep?: PhonePrepResult;
}

export interface PhoneDraftContext {
  kind: PhoneCallKind;
  goal: string;
  details: string;
  existingSummary?: string;
  existingKeyDetails?: KeyDetail[];
  prepared?: PhonePreparedItem[];
}

/** Wire/persisted speaker key; 'interviewer' represents the remote caller for session compatibility. */
export type Speaker = 'interviewer' | 'me';

/** One line of the conversation, as the drafting endpoint sees it. */
export interface WireTurn {
  speaker: Speaker;
  /** Original-language text (Japanese, usually). */
  ja: string;
  /** English rendering; only caller turns have one. */
  en?: string;
}

export type DraftIntent =
  /** Reply to whatever the caller just said. */
  | 'respond'
  /** The user typed something: a line to translate, or a question to answer. */
  | 'ask'
  /** Rework the previous reply. */
  | 'adjust';

export type Adjustment = 'shorter' | 'simpler' | 'longer' | 'rephrase';

export interface DraftRequest {
  intent: DraftIntent;
  turns: WireTurn[];
  phoneContext?: PhoneDraftContext;
  /** ask: what the user typed. */
  note?: string;
  /** adjust: how, and to what. */
  adjust?: Adjustment;
  previous?: { japanese: string; english: string; understood?: string };
}

export interface Vocab {
  term: string;
  reading: string;
  meaning: string;
}

export interface DraftFields {
  is_question: boolean;
  understood: string;
  /** Id of a prepared answer that fits, or empty. */
  prepared_id: string;
  japanese: string;
  romaji: string;
  english: string;
  key_vocab: Vocab[];
  followup_risk: string;
  call_summary?: string;
  is_ivr?: boolean;
  ivr_options?: IvrOption[];
  key_details?: KeyDetail[];
}

/** A draft as the server sends it: fields plus where the text came from. */
export type WireDraft = DraftFields & {
  /** Set when the text is a prepared answer: that question, for labelling. */
  prepared?: string;
};

/** The drafting endpoint streams these, one JSON object per line. */
export type DraftEvent =
  | { type: 'start'; model: string; fellBack: boolean }
  | { type: 'partial'; draft: Partial<WireDraft> }
  | { type: 'final'; draft: WireDraft }
  | { type: 'error'; message: string; status: number };

export interface PrepAnswer {
  japanese: string;
  romaji: string;
  english: string;
}

export interface Turn extends WireTurn {
  id: string;
  at: number;
}

export interface Draft {
  id: string;
  at: number;
  intent: DraftIntent;
  /** How it came about: the typed note, or the adjustment made. */
  note?: string;
  status: 'streaming' | 'done' | 'error';
  understood: string;
  japanese: string;
  romaji: string;
  english: string;
  key_vocab: Vocab[];
  followup_risk: string;
  prepared?: string;
  is_ivr?: boolean;
  ivr_options?: IvrOption[];
  /** Set only when a model other than the first choice answered. */
  servedBy?: string;
  error?: string;
}

export interface SessionFile {
  id: string;
  mode?: 'phone' | string;
  startedAt: number;
  updatedAt: number;
  turns: Turn[];
  drafts: Draft[];
  phone?: PhoneSessionMeta;
}

export interface SessionSummary {
  id: string;
  mode: 'phone';
  startedAt: number;
  updatedAt: number;
  turns: number;
  drafts: number;
  /** Phone call summary/goal, or first caller turn, as a title. */
  title: string;
}
