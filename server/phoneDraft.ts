import { Type, type GoogleGenAI, type Schema } from '@google/genai';
import { parsePartialJson } from '../shared/partialJson.js';
import { cleanRomaji, cleanVocabReading } from '../shared/romaji.js';
import type {
  Adjustment,
  DraftEvent,
  DraftFields,
  DraftRequest,
  IvrOption,
  KeyDetail,
  KeyDetailCategory,
  PhoneDraftContext,
  PhonePreparedItem,
  PhonePrepResult,
  PhoneSetup,
  PrepAnswer,
  Vocab,
  WireDraft,
  WireTurn,
} from '../shared/types.js';
import { generateWithFallback, streamWithFallback, suggestChain, type StreamOptions } from './resilient.js';
import { cleanVocabulary } from './store.js';

/** Marks "no prepared answer fits". Enums cannot hold an empty string. */
const NONE = 'none';

const RELAXED: StreamOptions = { hedgeMs: 4000, budgetMs: 25_000 };

const KEY_DETAIL_CATEGORIES = new Set<KeyDetailCategory>(['price', 'date', 'number', 'name', 'action', 'other']);

/**
 * Call metadata, extracted facts, and IVR state precede `is_question` so the
 * client receives caller summaries, facts, and keypad choices before an
 * `is_question: false` signal aborts spoken reply streaming.
 */
export const PHONE_SCHEMA_ORDER = [
  'call_summary',
  'key_details',
  'is_ivr',
  'ivr_options',
  'is_question',
  'understood',
  'prepared_id',
  'japanese',
  'romaji',
  'english',
  'key_vocab',
  'followup_risk',
] as const;

export function phoneDraftSchema(preparedIds: string[]): Schema {
  const properties: Record<string, Schema> = {
    call_summary: {
      type: Type.STRING,
      description: 'Concise 1-line English summary of who is calling and what they want (or empty string if unchanged/unclear).',
    },
    key_details: {
      type: Type.ARRAY,
      description: 'New concrete facts stated in the latest caller turn (prices, dates, times, reference numbers, names, next steps). Empty array if none.',
      items: {
        type: Type.OBJECT,
        properties: {
          category: {
            type: Type.STRING,
            format: 'enum',
            enum: ['price', 'date', 'number', 'name', 'action', 'other'],
          },
          label: { type: Type.STRING, description: 'Short English label (e.g. Monthly fee, Visit date, Reference #).' },
          value_en: { type: Type.STRING, description: 'Extracted fact in English.' },
          value_ja: { type: Type.STRING, description: 'Original Japanese value if mentioned, or empty string.' },
        },
        required: ['category', 'label', 'value_en', 'value_ja'],
        propertyOrdering: ['category', 'label', 'value_en', 'value_ja'],
      },
    },
    is_ivr: {
      type: Type.BOOLEAN,
      description: 'True only if the latest caller turn is an automated keypad menu asking you to press numbers.',
    },
    ivr_options: {
      type: Type.ARRAY,
      description: 'Keypad options when is_ivr is true; empty array otherwise.',
      items: {
        type: Type.OBJECT,
        properties: {
          key: { type: Type.STRING, description: 'Keypad digit or symbol (e.g. "1", "2", "#", "*").' },
          label_en: { type: Type.STRING, description: 'Short English label for the option.' },
          label_ja: { type: Type.STRING, description: 'Japanese label for the option.' },
        },
        required: ['key', 'label_en', 'label_ja'],
        propertyOrdering: ['key', 'label_en', 'label_ja'],
      },
    },
    is_question: {
      type: Type.BOOLEAN,
      description: 'True if the caller is waiting for you to speak OR if is_ivr is true. False only when they are still explaining or just acknowledging.',
    },
    understood: {
      type: Type.STRING,
      description: 'What the caller is asking or saying, in at most 12 English words.',
    },
    japanese: {
      type: Type.STRING,
      description: 'What to say, in Japanese. Empty string if is_ivr is true or is_question is false.',
    },
    romaji: {
      type: Type.STRING,
      description: 'Hepburn romaji of the japanese field, spaced word by word. Empty string if is_ivr is true or is_question is false.',
    },
    english: {
      type: Type.STRING,
      description: 'Literal English of the japanese field. Empty string if is_ivr is true or is_question is false.',
    },
    key_vocab: {
      type: Type.ARRAY,
      description: 'At most 3 words from the caller turn worth knowing. Empty if none.',
      items: {
        type: Type.OBJECT,
        properties: {
          term: { type: Type.STRING },
          reading: { type: Type.STRING, description: 'Hiragana reading.' },
          meaning: { type: Type.STRING, description: 'Short English meaning.' },
        },
        required: ['term', 'reading', 'meaning'],
        propertyOrdering: ['term', 'reading', 'meaning'],
      },
    },
    followup_risk: {
      type: Type.STRING,
      description: 'Most likely follow-up the caller will ask next, in English. Empty string if none.',
    },
  };
  if (preparedIds.length) {
    properties.prepared_id = {
      type: Type.STRING,
      format: 'enum',
      enum: [NONE, ...preparedIds],
      description: `Id of the PREPARED ANSWER that fits this turn, or "${NONE}".`,
    };
  }
  const keys = PHONE_SCHEMA_ORDER.filter((k) => k in properties);
  return { type: Type.OBJECT, properties, required: keys, propertyOrdering: keys };
}

const PHONE_SYSTEM = `You sit beside a non-fluent Japanese speaker during a live everyday Japanese phone call
(such as a delivery, clinic, store, parking office, utility company, bank, or support call).
You draft the Japanese they should say next to the person on the other end of the line.

ABSOLUTE RULES
1. Speak as the everyday customer/caller (私), using polite everyday phone Japanese (です/ます,
   natural phone manners like 恐れ入りますが, はい、大丈夫です, 確認します, よろしくお願いいたします).
   NEVER use job-interview honorifics, self-promotion, or business-interview phrasing.
2. Ground every factual detail strictly in PERSONAL INFO, CALL CONTEXT, and CONVERSATION SO FAR.
   NEVER invent or guess personal details: never fabricate a phone number, address, postal code,
   date of birth, email, order/account number, price, or appointment time that is missing from
   PERSONAL INFO, CALL CONTEXT, or CONVERSATION SO FAR. If asked for something missing, say
   politely that you do not have it on hand or need to check it.
3. Optimise for PRONOUNCEABILITY over formality: short sentences, one idea each, common words,
   no stacked keigo like させていただいております. Plain polite です/ます form.
4. romaji must match the japanese field word for word using ONLY Latin characters (ZERO kanji,
   hiragana, or katakana may appear in romaji):
   - Hepburn, spaced word by word, each sentence starting with a capital, no word in all caps
     (except standard Latin acronyms like SMS or Wi-Fi when kept verbatim).
   - Long vowels spelled with letters (ou, uu, ei, aa, ii) and never with macrons.
   - Spell out ALL numbers, yen amounts, dates, times, postal codes, and phone digits as spoken
     Japanese words in romaji (e.g. 080-1234 -> "zero hachi zero no ichi ni san yon",
     18,000円 -> "ichiman hassen en", 12月5日 -> "juunigatsu itsuka", 14時 -> "juuyoji").
5. english is a literal rendering of the japanese field so the user knows what they are saying.
6. Automated phone menu (IVR) detection:
   - If the latest caller turn is a recorded keypad prompt ("〜は1番を押してください", "Press 2 for..."),
     set is_ivr to true, set is_question to true (so the keypad card displays on screen), list each
     choice in ivr_options, and leave japanese, romaji, and english as empty strings ("").
   - Otherwise set is_ivr to false and ivr_options to [].
7. Incremental call summary & key details:
   - call_summary: concise 1-line English summary of who is calling and why; leave "" if already
     captured and unchanged.
   - key_details: extract any NEW concrete facts from the latest caller turn (price, date, number,
     name, action, other) not already in KNOWN KEY DETAILS. Leave [] if none.
8. Transcripts come from machine speech recognition and may contain errors or mixed English/Japanese.
   Infer the intended everyday phone meaning from call context.`;

const PHONE_LENGTH = `keep every sentence short and natural for a phone call, with one idea each:
- Confirmations, numbers, or yes/no: 1-2 short sentences (about 5-10 seconds spoken).
- Requests or explanations: 2-3 short sentences (about 15 seconds spoken).`;

const PHONE_ADJUST: Record<Adjustment, string> = {
  shorter: 'Cut it to 1-2 short sentences, keeping only the essential point.',
  simpler: 'Keep the meaning with simpler everyday words and shorter sentences; plain です/ます only.',
  longer: 'Add one short polite sentence with a concrete relevant detail from PERSONAL INFO or CALL CONTEXT.',
  rephrase: 'Say the same thing in a different natural everyday phone phrasing, same length.',
};

function formatPhoneSetup(s: PhoneSetup): string {
  const lines = [
    s.name.trim() && `Name: ${s.name.trim()}`,
    s.nameKatakana.trim() && `Name (katakana): ${s.nameKatakana.trim()}`,
    s.phone.trim() && `Phone: ${s.phone.trim()}`,
    s.postalCode.trim() && `Postal code: ${s.postalCode.trim()}`,
    s.addressJa.trim() && `Address (Japanese): ${s.addressJa.trim()}`,
    s.addressRomaji.trim() && `Address (romaji): ${s.addressRomaji.trim()}`,
    s.dob.trim() && `Date of birth: ${s.dob.trim()}`,
    s.email.trim() && `Email: ${s.email.trim()}`,
    s.notes.trim() && `Notes: ${s.notes.trim()}`,
  ].filter((line): line is string => Boolean(line));
  return lines.length
    ? lines.join('\n')
    : '(empty - never invent personal info such as name, phone, address, or date of birth)';
}

function formatPhoneTurn(t: WireTurn): string {
  if (t.speaker === 'me') return `YOU: ${t.ja}`;
  return `CALLER: ${t.ja}${t.en ? `\n  [${t.en}]` : ''}`;
}

function phoneTranscript(turns: WireTurn[]): string {
  const recent = turns.slice(-24);
  if (!recent.length) return '(nothing yet)';
  let lastCallerIdx = -1;
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i]!.speaker === 'interviewer') {
      lastCallerIdx = i;
      break;
    }
  }
  if (lastCallerIdx < 0) return recent.map(formatPhoneTurn).join('\n');

  const sections: string[] = [];
  if (lastCallerIdx > 0) {
    sections.push(recent.slice(0, lastCallerIdx).map(formatPhoneTurn).join('\n'));
  }
  sections.push(`LATEST CALLER TURN\n${formatPhoneTurn(recent[lastCallerIdx]!)}`);
  if (lastCallerIdx < recent.length - 1) {
    sections.push(`YOUR REPLIES AFTER IT\n${recent.slice(lastCallerIdx + 1).map(formatPhoneTurn).join('\n')}`);
  }
  return sections.join('\n\n');
}

function formatCallContext(ctx: PhoneDraftContext): string {
  const lines = [
    `Call kind: ${ctx.kind}`,
    `Goal: ${ctx.goal.trim() || '(not specified - infer from caller)'}`,
    `Details: ${ctx.details.trim() || '(none)'}`,
  ];
  if (ctx.existingSummary?.trim()) lines.push(`Existing call summary: ${ctx.existingSummary.trim()}`);
  if (ctx.existingKeyDetails?.length) {
    const details = ctx.existingKeyDetails
      .map((d) => `- [${d.category}] ${d.label}: ${d.value_en}${d.value_ja ? ` (${d.value_ja})` : ''}`)
      .join('\n');
    lines.push(`KNOWN KEY DETAILS\n${details}`);
  }
  return lines.join('\n');
}

function validPrepared(req: DraftRequest): PhonePreparedItem[] {
  if (req.intent !== 'respond') return [];
  return (req.phoneContext?.prepared ?? []).filter(
    (p) => p.id && p.answer?.japanese && p.answer?.romaji,
  );
}

export function buildPhonePrompt(req: DraftRequest, phoneSetup: PhoneSetup): string {
  const ctx: PhoneDraftContext = req.phoneContext ?? { kind: 'unexpected', goal: '', details: '' };
  const prepared = validPrepared(req);

  const parts = [
    `PERSONAL INFO\n${formatPhoneSetup(phoneSetup)}`,
    `CALL CONTEXT\n${formatCallContext(ctx)}`,
  ];

  if (prepared.length) {
    const list = prepared.map((p) => `[${p.id}] ${p.question_ja} (${p.question_en})`).join('\n');
    parts.push(`PREPARED ANSWERS
The user prepared answers for these likely questions. If the caller's latest turn asks
the same thing -- even in different words -- set prepared_id to its id and leave japanese,
romaji, and english as empty strings. Otherwise set prepared_id to "${NONE}" and draft as usual.
${list}`);
  }

  parts.push(`CONVERSATION SO FAR\n${phoneTranscript(req.turns)}`);

  if (req.intent === 'ask') {
    parts.push(`TASK
The user typed this mid-call:
"""${(req.note ?? '').trim()}"""
Produce what YOU should say next to the CALLER in natural polite everyday phone Japanese:
- If they are asking a question for the caller (e.g. "how much per month?", "can you send by SMS?"), turn it into a polite phone question.
- If it is a fact or statement they want to say (e.g. "my phone number is...", "Tuesday works"), put that meaning into natural phone Japanese grounded in PERSONAL INFO and CALL CONTEXT.
- If it is a question the caller asked that the transcript missed, answer it for them.
Keep it concise; ${PHONE_LENGTH}
Always set is_question to true, is_ivr to false, ivr_options to [], call_summary to "", and key_details to []. understood: a few words on what this is for.`);
  } else if (req.intent === 'adjust' && req.previous) {
    parts.push(`TASK
Rework this one phone reply that the user is about to say:
${req.previous.japanese}
(${req.previous.english})
${PHONE_ADJUST[req.adjust ?? 'rephrase']}
Keep the same facts and do not invent anything new.
Always set is_question to true, is_ivr to false, ivr_options to [], call_summary to "", and key_details to []. Set understood to ${JSON.stringify(req.previous.understood ?? '')}.`);
  } else {
    parts.push(`TASK
Draft what the user should say next, responding ONLY to the LATEST CALLER TURN.
- Use PERSONAL INFO and CALL CONTEXT for exact names, phone numbers, addresses, dates, or order details; never invent missing details.
- Stay consistent with YOUR REPLIES AFTER IT and earlier turns; never repeat a greeting already said.
- Automated phone menu (IVR): if LATEST CALLER TURN is a keypad menu asking to press numbers, set is_ivr to true, is_question to true, populate ivr_options, and leave japanese, romaji, and english as "".
- Non-question / still explaining: even if the caller is just stating prices, dates, or instructions or acknowledging (e.g. わかりました, 少々お待ちください) and not waiting for you to reply, ALWAYS fill call_summary (if updated/clearer) and key_details (any new facts in this turn) first, then set is_question to false and leave japanese, romaji, and english as "".
Length: ${PHONE_LENGTH}`);
  }

  return parts.join('\n\n');
}

type RawKeyDetail = {
  category?: unknown;
  label?: unknown;
  value_en?: unknown;
  value_ja?: unknown;
};

type RawIvrOption = {
  key?: unknown;
  label_en?: unknown;
  label_ja?: unknown;
};

type PhoneLoose = Partial<Omit<DraftFields, 'key_vocab' | 'key_details' | 'ivr_options'>> & {
  key_vocab?: Partial<Vocab>[];
  key_details?: RawKeyDetail[];
  ivr_options?: RawIvrOption[];
};

function cleanKeyDetailItems(raw: unknown, arrayDone: boolean): KeyDetail[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((d): d is RawKeyDetail => {
      if (!d || typeof d !== 'object') return false;
      const r = d as RawKeyDetail;
      if (typeof r.label !== 'string' || !r.label.trim()) return false;
      if (typeof r.value_en !== 'string' || typeof r.value_ja !== 'string') return false;
      if (arrayDone) return r.value_en.trim().length > 0 || r.value_ja.trim().length > 0;
      return r.value_ja.length > 0;
    })
    .map((d) => ({
      category: KEY_DETAIL_CATEGORIES.has(d.category as KeyDetailCategory)
        ? (d.category as KeyDetailCategory)
        : 'other',
      label: String(d.label).trim(),
      value_en: String(d.value_en).trim(),
      value_ja: String(d.value_ja).trim(),
    }));
}

function cleanIvrOptionItems(raw: unknown, arrayDone: boolean): IvrOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((o): o is RawIvrOption => {
      if (!o || typeof o !== 'object') return false;
      const r = o as RawIvrOption;
      if (typeof r.key !== 'string' || !r.key.trim()) return false;
      if (typeof r.label_en !== 'string' || typeof r.label_ja !== 'string') return false;
      if (arrayDone) return r.label_en.trim().length > 0 || r.label_ja.trim().length > 0;
      return r.label_ja.length > 0;
    })
    .map((o) => ({
      key: String(o.key).trim(),
      label_en: String(o.label_en).trim(),
      label_ja: String(o.label_ja).trim(),
    }));
}

function shapePhone(
  raw: PhoneLoose,
  prepared: PhonePreparedItem[],
  intent: DraftRequest['intent'],
  final: boolean,
): Partial<WireDraft> {
  const out: Partial<WireDraft> = {};
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

  const summary = str(raw.call_summary);
  if (summary !== undefined) out.call_summary = final ? summary.trim() : summary;

  const details = cleanKeyDetailItems(raw.key_details, final || raw.is_ivr !== undefined);
  if (details !== undefined) out.key_details = details;

  if (intent !== 'respond') {
    out.is_ivr = false;
    out.ivr_options = [];
    out.is_question = true;
  } else {
    if (typeof raw.is_ivr === 'boolean') out.is_ivr = raw.is_ivr;
    const ivr = cleanIvrOptionItems(raw.ivr_options, final || raw.is_question !== undefined);
    if (out.is_ivr === false) {
      out.ivr_options = [];
    } else if (ivr !== undefined) {
      out.ivr_options = ivr;
    }
    if (out.is_ivr === true) {
      out.is_question = true;
    } else if (typeof raw.is_question === 'boolean') {
      out.is_question = raw.is_question;
    }
  }

  for (const k of ['understood', 'japanese', 'romaji', 'english', 'followup_risk'] as const) {
    const v = str(raw[k]);
    if (v !== undefined) out[k] = final ? v.trim() : v;
  }
  if (out.understood) out.understood = label(out.understood);
  if (out.romaji) out.romaji = cleanRomaji(out.romaji, final);

  if (out.is_ivr === true) {
    out.is_question = true;
    out.prepared_id = '';
    out.japanese = '';
    out.romaji = '';
    out.english = '';
  } else {
    const id = str(raw.prepared_id);
    const match = id && id !== NONE ? prepared.find((p) => p.id === id) : undefined;
    if (match && (final || raw.japanese !== undefined || raw.key_vocab !== undefined)) {
      out.prepared_id = match.id;
      out.prepared = match.question_en;
      out.japanese = match.answer.japanese;
      out.romaji = cleanRomaji(match.answer.romaji, true);
      out.english = match.answer.english;
      out.is_question = true;
    } else {
      out.prepared_id = '';
    }
  }

  if (Array.isArray(raw.key_vocab)) {
    out.key_vocab = raw.key_vocab
      .filter((v): v is Vocab => !!v?.term && !!v.reading && typeof v.meaning === 'string' && (final || v.meaning.length > 0))
      .map((v) => ({ term: v.term.trim(), reading: cleanVocabReading(v.reading), meaning: v.meaning.trim() }));
  }

  return out;
}

function completePhone(d: Partial<WireDraft>): WireDraft {
  const isIvr = d.is_ivr ?? false;
  return {
    call_summary: d.call_summary ?? '',
    key_details: d.key_details ?? [],
    is_ivr: isIvr,
    ivr_options: isIvr ? (d.ivr_options ?? []) : [],
    is_question: isIvr ? true : (d.is_question ?? false),
    understood: d.understood ?? '',
    prepared_id: d.prepared_id ?? '',
    japanese: isIvr ? '' : (d.japanese ?? ''),
    romaji: isIvr ? '' : (d.romaji ?? ''),
    english: isIvr ? '' : (d.english ?? ''),
    key_vocab: d.key_vocab ?? [],
    followup_risk: d.followup_risk ?? '',
    ...(d.prepared ? { prepared: d.prepared } : {}),
  };
}

/**
 * Streams a Phone Call draft as NDJSON-ready events: start, partial chunks,
 * and final WireDraft with call_summary, key_details, and IVR state.
 */
export async function streamPhoneDraft(
  ai: GoogleGenAI,
  req: DraftRequest,
  phoneSetup: PhoneSetup,
  emit: (e: DraftEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const prepared = validPrepared(req);

  const res = await streamWithFallback(ai, suggestChain(), buildPhonePrompt(req, phoneSetup), {
    systemInstruction: PHONE_SYSTEM,
    responseMimeType: 'application/json',
    responseSchema: phoneDraftSchema(prepared.map((p) => p.id)),
    temperature: req.intent === 'adjust' && req.adjust === 'rephrase' ? 0.8 : 0.3,
  }, { signal });

  emit({ type: 'start', model: res.model, fellBack: res.fellBack });

  let text = '';
  let sent = '';
  for await (const chunk of res.chunks) {
    text += chunk;
    const partial = parsePartialJson<PhoneLoose>(text);
    if (!partial) continue;
    const draft = shapePhone(partial, prepared, req.intent, false);
    const key = JSON.stringify(draft);
    if (key !== sent) {
      emit({ type: 'partial', draft });
      sent = key;
    }
  }

  const parsed = parseJsonObject<PhoneLoose>(text);
  emit({ type: 'final', draft: completePhone(shapePhone(parsed, prepared, req.intent, true)) });
}

const answerSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    japanese: { type: Type.STRING, description: 'What to say, in Japanese.' },
    romaji: { type: Type.STRING, description: 'Hepburn romaji of the japanese field, spaced word by word.' },
    english: { type: Type.STRING, description: 'Literal English of the japanese field.' },
  },
  required: ['japanese', 'romaji', 'english'],
  propertyOrdering: ['japanese', 'romaji', 'english'],
};

const phonePrepSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    opening: answerSchema,
    likelyQuestions: {
      type: Type.ARRAY,
      description: '3 to 4 likely questions the other side will ask on this call, with ready answers.',
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING, description: 'Short kebab-case identifier (e.g. "dates", "car-size").' },
          question_ja: { type: Type.STRING, description: 'Likely question in Japanese.' },
          question_en: { type: Type.STRING, description: 'English translation of the question.' },
          answer: answerSchema,
        },
        required: ['id', 'question_ja', 'question_en', 'answer'],
        propertyOrdering: ['id', 'question_ja', 'question_en', 'answer'],
      },
    },
    vocabulary: {
      type: Type.ARRAY,
      description: 'Up to 20 Japanese/English terms, place/company names, and jargon for speech recognition biasing.',
      items: { type: Type.STRING },
    },
  },
  required: ['opening', 'likelyQuestions', 'vocabulary'],
  propertyOrdering: ['opening', 'likelyQuestions', 'vocabulary'],
};

const PHONE_PREP_SYSTEM = `You help a non-fluent Japanese speaker prepare before making an everyday Japanese phone call
(parking inquiry, store/refund call, clinic booking, delivery, bank, or utility).

RULES
1. Speak as the caller/customer in polite everyday phone Japanese (です/ます, natural greetings).
   NEVER use job-interview honorifics or corporate interview phrases.
2. Ground every detail strictly in PERSONAL INFO, CALL GOAL, and CALL DETAILS. Never fabricate
   phone numbers, addresses, order numbers, dates, or prices that were not provided.
3. Keep lines short and easy to read aloud cold over the phone.
4. romaji must match japanese word for word using ONLY Latin characters (ZERO kanji, hiragana, or
   katakana): Hepburn, spaced word by word, each sentence starting with a capital, no word in all
   caps, long vowels spelled with letters (ou, uu, ei, aa, ii) and never macrons, and numbers, yen
   amounts, dates, times, and phone digits written as spoken Japanese words.
5. english is a literal rendering of japanese.`;

function cleanPrepAnswer(raw: unknown): PrepAnswer {
  const a = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    japanese: str(a.japanese).trim(),
    romaji: cleanRomaji(str(a.romaji), true),
    english: str(a.english).trim(),
  };
}

/**
 * Generates an opening line, 3-4 likely questions with answers, and
 * call-specific vocabulary before dialing a planned phone call.
 */
export async function preparePhoneCall(
  ai: GoogleGenAI,
  input: { goal: string; details: string },
  phoneSetup: PhoneSetup,
  signal?: AbortSignal,
): Promise<PhonePrepResult> {
  const prompt = `PERSONAL INFO
${formatPhoneSetup(phoneSetup)}

CALL GOAL
${input.goal.trim() || '(general inquiry)'}

CALL DETAILS
${input.details.trim() || '(none)'}

Prepare:
1. opening: a natural, polite opening line ready to say the second they pick up (greeting + stating the goal, 2-3 short sentences).
2. likelyQuestions: 3-4 likely questions the person on the phone will ask next, each with a grounded short answer.
3. vocabulary: up to 20 proper nouns, station/street/store names, and Japanese terms likely to be spoken on this call.`;

  const res = await generateWithFallback(ai, suggestChain(), prompt, {
    systemInstruction: PHONE_PREP_SYSTEM,
    responseMimeType: 'application/json',
    responseSchema: phonePrepSchema,
    temperature: 0.4,
  }, { ...RELAXED, signal });

  const parsed = parseJsonObject<{
    opening?: unknown;
    likelyQuestions?: unknown;
    vocabulary?: unknown;
  }>(res.text);

  const usedIds = new Set<string>();
  const rawQuestions = Array.isArray(parsed.likelyQuestions) ? parsed.likelyQuestions : [];
  const likelyQuestions: PhonePreparedItem[] = rawQuestions
    .filter((q): q is Record<string, unknown> => !!q && typeof q === 'object')
    .map((q, idx) => {
      const rawId = typeof q.id === 'string' ? q.id.trim().slice(0, 64) : '';
      let id = rawId || `q${idx + 1}`;
      if (usedIds.has(id)) id = `${id}-${idx + 1}`;
      usedIds.add(id);
      return {
        id,
        question_ja: typeof q.question_ja === 'string' ? q.question_ja.trim() : '',
        question_en: typeof q.question_en === 'string' ? q.question_en.trim() : '',
        answer: cleanPrepAnswer(q.answer),
      };
    })
    .filter((q) => (q.question_ja || q.question_en) && q.answer.japanese);

  return {
    opening: cleanPrepAnswer(parsed.opening),
    likelyQuestions,
    vocabulary: cleanVocabulary(parsed.vocabulary).slice(0, 20),
  };
}

const JA_CHARS = /[\u3040-\u30ff\u4e00-\u9faf]/;

const PHONE_ANCHOR_VOCAB = [
  'もしもし',
  'お電話ありがとうございます',
  'お知らせします',
  '午前',
  '午後',
  'ご案内',
  '確認',
  '予約',
  '返金',
  'キャンセル',
  '番号',
  '住所',
  'お名前',
  '駐車場',
  '担当者',
  '折り返し',
];

/**
 * Builds the custom ASR vocabulary for Phone Call mode: explicit personal/call
 * terms first, then Japanese tokens from katakana name and address, and common
 * Japanese phone anchor phrases so narrowband telephony audio stays in Japanese.
 */
export function phoneLiveVocabulary(setup: PhoneSetup, extra: string[] = []): string[] {
  const katakanaTokens = setup.nameKatakana
    .split(/[\s\u3000・]+/)
    .map((s) => s.trim())
    .filter((s) => JA_CHARS.test(s));
  const addressTokens = setup.addressJa
    .split(/[\s\u3000,、〒]+/)
    .map((s) => s.trim())
    .filter((s) => JA_CHARS.test(s));
  return cleanVocabulary([
    ...setup.vocabulary,
    ...extra,
    ...katakanaTokens,
    ...addressTokens,
    ...PHONE_ANCHOR_VOCAB,
  ]);
}

/** Keeps understood labels concise so the answer header stays scannable. */
export function label(text: string): string {
  if (text.length <= 140) return text;
  const first = text.match(/^.+?[.?!](?=\s|$)/)?.[0] ?? text;
  return first.length <= 140 ? first : `${first.slice(0, 137).trimEnd()}…`;
}

export function parseJsonObject<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    const fenced = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fenced) {
      try {
        return JSON.parse(fenced[1]!) as T;
      } catch {
        // Fall through to 502 error.
      }
    }
    throw Object.assign(new Error('The model returned a malformed answer.'), { status: 502 });
  }
}

function readPhoneContext(raw: unknown): PhoneDraftContext | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const pc = raw as Record<string, unknown>;
  const existingSummary = typeof pc.existingSummary === 'string' && pc.existingSummary.trim()
    ? pc.existingSummary.trim().slice(0, 500)
    : undefined;
  const existingKeyDetails = Array.isArray(pc.existingKeyDetails)
    ? pc.existingKeyDetails
        .filter((d): d is Record<string, unknown> => !!d && typeof d === 'object')
        .slice(0, 40)
        .map((d) => ({
          category: KEY_DETAIL_CATEGORIES.has(d.category as KeyDetailCategory)
            ? (d.category as KeyDetailCategory)
            : 'other',
          label: typeof d.label === 'string' ? d.label.slice(0, 120) : '',
          value_en: typeof d.value_en === 'string' ? d.value_en.slice(0, 300) : '',
          value_ja: typeof d.value_ja === 'string' ? d.value_ja.slice(0, 300) : '',
        }))
        .filter((d) => d.label || d.value_en || d.value_ja)
    : undefined;
  const prepared = Array.isArray(pc.prepared)
    ? pc.prepared
        .filter((q): q is Record<string, unknown> =>
          !!q && typeof q === 'object' && typeof q.id === 'string' && q.id.trim().length > 0 &&
          !!q.answer && typeof q.answer === 'object')
        .slice(0, 20)
        .map((q) => {
          const a = q.answer as Record<string, unknown>;
          return {
            id: String(q.id).trim().slice(0, 64),
            question_ja: typeof q.question_ja === 'string' ? q.question_ja.slice(0, 500) : '',
            question_en: typeof q.question_en === 'string' ? q.question_en.slice(0, 500) : '',
            answer: {
              japanese: typeof a.japanese === 'string' ? a.japanese.slice(0, 2000) : '',
              romaji: typeof a.romaji === 'string' ? a.romaji.slice(0, 4000) : '',
              english: typeof a.english === 'string' ? a.english.slice(0, 2000) : '',
            },
          };
        })
    : undefined;
  return {
    kind: pc.kind === 'unexpected' ? 'unexpected' : 'planned',
    goal: typeof pc.goal === 'string' ? pc.goal.slice(0, 1000) : '',
    details: typeof pc.details === 'string' ? pc.details.slice(0, 4000) : '',
    ...(existingSummary !== undefined ? { existingSummary } : {}),
    ...(existingKeyDetails !== undefined ? { existingKeyDetails } : {}),
    ...(prepared !== undefined ? { prepared } : {}),
  };
}

/** Coerces an untrusted request body into a phone-call DraftRequest. */
export function readDraftRequest(body: unknown): DraftRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const intent = b.intent === 'ask' || b.intent === 'adjust' ? b.intent : 'respond';
  const turns = Array.isArray(b.turns)
    ? b.turns
        .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
        .map((t) => ({
          speaker: t.speaker === 'me' ? 'me' as const : 'interviewer' as const,
          ja: String(t.ja ?? '').slice(0, 4000),
          ...(typeof t.en === 'string' && t.en ? { en: t.en.slice(0, 4000) } : {}),
        }))
    : [];
  const phoneContext = readPhoneContext(b.phoneContext);
  const prev = b.previous as Record<string, unknown> | undefined;
  const adjustments: Adjustment[] = ['shorter', 'simpler', 'longer', 'rephrase'];
  return {
    intent,
    turns,
    ...(phoneContext ? { phoneContext } : {}),
    note: typeof b.note === 'string' ? b.note.slice(0, 2000) : undefined,
    adjust: adjustments.includes(b.adjust as Adjustment) ? b.adjust as Adjustment : undefined,
    previous: prev && typeof prev === 'object'
      ? {
          japanese: String(prev.japanese ?? ''),
          english: String(prev.english ?? ''),
          understood: typeof prev.understood === 'string' ? prev.understood : undefined,
        }
      : undefined,
  };
}
