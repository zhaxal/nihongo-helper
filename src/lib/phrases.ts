/**
 * Lines that need no model: fillers for the wait, and backup phrases for when
 * a phone call goes sideways. Both are on screen instantly, which is the whole
 * point -- the moments you need them are the moments you cannot wait.
 */
export interface Phrase {
  ja: string;
  romaji: string;
  en: string;
}

export interface Lifeline extends Phrase {
  /** Chip label, and the number key that shows it. */
  label: string;
  key: string;
}

const PHONE_NEUTRAL: Phrase[] = [
  { ja: 'はい、ええと…', romaji: 'Hai, eeto…', en: 'Yes, um…' },
  { ja: '少々お待ちください…', romaji: 'Shoushou omachi kudasai…', en: 'Just a moment, please…' },
];

const PHONE_STALLS: Phrase[] = [
  ...PHONE_NEUTRAL,
  { ja: 'えっと、確認しますね…', romaji: 'Etto, kakunin shimasu ne…', en: 'Um, let me check…' },
  { ja: 'すみません、少し考えています…', romaji: 'Sumimasen, sukoshi kangaete imasu…', en: "Sorry, I'm thinking for a second…" },
];

/** Rotates so the same filler is not used twice in a row within one session. */
const cursors = new Map<Phrase[], number>();

export function nextStall(questionConfirmed = true): Phrase {
  const pool = questionConfirmed ? PHONE_STALLS : PHONE_NEUTRAL;
  const at = ((cursors.get(pool) ?? Math.floor(Math.random() * pool.length)) + 1) % pool.length;
  cursors.set(pool, at);
  return pool[at]!;
}

export const PHONE_LIFELINES: Lifeline[] = [
  {
    key: '1', label: 'Slower?',
    ja: 'すみません、もう少しゆっくり話していただけますか。',
    romaji: 'Sumimasen, mou sukoshi yukkuri hanashite itadakemasu ka.',
    en: 'Sorry, could you speak a little more slowly?',
  },
  {
    key: '2', label: 'Say again?',
    ja: 'すみません、もう一度お願いできますか。',
    romaji: 'Sumimasen, mou ichido onegai dekimasu ka.',
    en: 'Sorry, could you say that once more?',
  },
  {
    key: '3', label: 'Repeat #/date',
    ja: 'すみません、その番号や日付をもう一度教えていただけますか。',
    romaji: 'Sumimasen, sono bangou ya hizuke o mou ichido oshiete itadakemasu ka.',
    en: 'Sorry, could you tell me that number or date again?',
  },
  {
    key: '4', label: 'SMS / Email?',
    ja: 'もしよければ、メールかSMSで送っていただけますか。',
    romaji: 'Moshi yokereba, meeru ka SMS de okutte itadakemasu ka.',
    en: 'If possible, could you send that by email or SMS?',
  },
  {
    key: '5', label: 'Call back',
    ja: 'すみません、5分後にかけ直してもよろしいですか。',
    romaji: 'Sumimasen, gofungo ni kakenaoshite mo yoroshii desu ka.',
    en: 'Sorry, could I call you back in 5 minutes?',
  },
  {
    key: '6', label: 'One moment',
    ja: '少々お待ちいただけますか。',
    romaji: 'Shoushou omachi itadakemasu ka.',
    en: 'Could you wait just a moment?',
  },
];
