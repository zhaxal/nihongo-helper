/**
 * Where one interviewer turn ends and the next begins.
 *
 * The translate model never says: it streams word-sized chunks of text with
 * no turn marker at all, however long the silence. So the boundary is found
 * here, from two signals that lag differently:
 *
 * - text: the last chunk arrives ~1.3s after the words were spoken, and ends
 *   in 。 or ? when the model heard a sentence finish;
 * - audio: the tab's level, measured locally in real time.
 *
 * A sentence end in the text plus silence in the audio means they stopped.
 * A sentence end while the audio is still loud means they carried on; the
 * silence check keeps a mid-explanation 。 from triggering a draft.
 */

/** RMS below this counts as silence. Meeting apps gate their own noise,
 *  so a silent call sits far below it. */
export const QUIET_RMS = 0.012;

const SENTENCE_END = /[。？?！!]\s*$/;

export interface TurnSignals {
  /** Everything heard since the last boundary. */
  text: string;
  /** How long since the last chunk of text arrived. */
  sinceText: number;
  /** How long the audio has been continuously quiet; 0 while sound is playing. */
  quietFor: number;
}

export function interviewerDone({ text, sinceText, quietFor }: TurnSignals): boolean {
  if (!text.trim()) return false;
  // Finished a sentence and went quiet: the fast path, and the common one.
  if (SENTENCE_END.test(text) && sinceText >= 400 && quietFor >= 500) return true;
  // No sentence end yet, but a real pause.
  if (sinceText >= 1400 && quietFor >= 1000) return true;
  // Noisy line where the level never drops: rely on the text alone.
  return sinceText >= 3000;
}

/**
 * The candidate's own side: the transcriber marks each utterance itself, so
 * this is only a backstop for one cut off by a reconnect.
 */
export function candidateStalled({ text, sinceText }: TurnSignals): boolean {
  return !!text.trim() && sinceText >= 2500;
}

/** Consecutive pieces from one speaker this close together read as one turn. */
export const MERGE_MS = { interviewer: 3000, me: 2500 } as const;

const QUESTION_END = new RegExp(
  '(?:' + [
    '[?？]',
    'か[。.]?',
    'かね[。.]?',
    'ください[。.]?',
    '下さい[。.]?',
    '(?<!よろしく)お願いします[。.]?',
    '(?<!よろしく)お願いいたします[。.]?',
    '教えて[。.]?',
    '聞かせて[。.]?',
  ].join('|') + ')\\s*$',
);

/**
 * Cheap guess, before the model has said, that the interviewer asked
 * something. It only decides whether to put a filler line on screen right
 * away -- telling you to say 「そうですね…」 while they are mid-explanation
 * would cue you to interrupt them.
 */
export function looksLikeQuestion(ja: string, en = ''): boolean {
  return QUESTION_END.test(ja.trim()) || /\?\s*$/.test(en.trim());
}

const QUESTION_ANYWHERE = /(?:[?？]|ですか|ますか|でしょうか|(?<!よろしく)お願いします|(?<!よろしく)お願いいたします|教えてください|聞かせてください|いかがでしょうか|\b(?:what|why|how|where|when|which|who|could you|can you|would you|do you|did you|have you|any question|introduce yourself|tell me)\b)/i;

/**
 * Broader than looksLikeQuestion: true when a turn contains any question
 * marker or request phrasing in Japanese or English.
 */
export function hasQuestionSignal(ja: string, en = ''): boolean {
  const j = ja.trim();
  const e = en.trim();
  return looksLikeQuestion(j, e) || QUESTION_ANYWHERE.test(j) || QUESTION_ANYWHERE.test(e);
}

const PUNCT_OR_SPACE = String.raw`[\s、。，．・…!！.,:;"'()（）「」『』-]`;

const JA_SINGLE_FILLERS = new RegExp(
  `(?:^|(?<=${PUNCT_OR_SPACE}))(?:あ|え|ま|で|ね|よ|な|ん)(?=$|${PUNCT_OR_SPACE})`,
  'g',
);

const JA_PHRASE_TOKENS = new RegExp(
  '(?:' + [
    // Longer acknowledgement & greeting phrases first so prefixes do not leave fragments
    'ありがとうございます', 'ありがとうございました', 'ありがとう',
    'よろしくお願いいたします', 'よろしくお願いします', 'よろしく',
    'お疲れ様でした', 'お疲れ様です', 'おはようございます', 'こんにちは', 'こんばんは',
    '本日は', '本日も', '本日', '今日は', '今日も', 'どうも',
    '承知いたしました', '承知しました', 'かしこまりました',
    'わかりました', '分かりました', '了解しました', '了解です',
    'そうなんですね', 'そうなんですか', 'そうですね', 'そうですよね', 'そうですか',
    'なるほどですね', 'なるほどね', 'なるほど',
    'たしかに', '確かに',
    '大丈夫です', '大丈夫', '問題ないです', '問題ありません',
    'すみません', 'すいません', '失礼しました', '失礼いたします', '失礼します',
    'お聞きして', 'お話しして', '色々', 'いろいろ', '一旦', '一応',
    'いいですねえ', 'いいですね', '素晴らしいですね', '素晴らしい', 'すごいですね', 'すごい',
    'よかったです', 'よかった',
    'オッケーです', 'オッケー', 'オーケー', 'サンキュー', 'グレート',
    // Multi-char nods & fillers
    'うーん', 'ううん', 'うん', 'んー',
    'はーい', 'はい', 'ええと', 'えーと', 'えっと', 'ええ', 'えー',
    'あー', 'ああ', 'おー', 'おお', 'へえ', 'へー', 'ほー', 'ふーん', 'ふん',
    'まあ', 'あのー', 'あの', 'その', 'こう', 'なんか', 'ちょっと', 'では', 'じゃあ',
    'いや', 'そう', 'かな', 'ですね', 'ますね',
  ].join('|') + ')',
  'g',
);

const EN_BACKCHANNEL_TOKENS = new RegExp(
  '(?<![a-zA-Z\\u00C0-\\u024F])(?:' + [
    'thank you very much', 'thank you', 'thanks',
    "it's okay", "it's fine", 'no problem', 'for now', 'one thing',
    'i see', 'got it', 'understood', 'very much',
    'chào', 'hello', 'hi', 'bye', 'goodbye',
    'yeah', 'yep', 'yes', 'nope', 'no', 'uh', 'um', 'oh', 'ah',
    'okay', 'ok', 'right', 'sure', 'good', 'great', 'nice', 'fine', 'so', 'well', 'and',
  ].join('|') + ')(?![a-zA-Z\\u00C0-\\u024F])',
  'gi',
);

/**
 * True when an interviewer turn is only backchannel nods, filler sounds, or
 * brief acknowledgements ("うん。うん。うん。", "あ、分かりました。", "オッケー。")
 * that the candidate is not supposed to answer.
 */
export function isBackchannel(ja: string, en = ''): boolean {
  const j = ja.trim();
  const e = en.trim();
  if (!j && !e) return true;
  if (j ? (looksLikeQuestion(j) || QUESTION_ANYWHERE.test(j)) : (looksLikeQuestion('', e) || QUESTION_ANYWHERE.test(e))) {
    return false;
  }
  const target = j || e;
  const stripped = target
    .replace(JA_SINGLE_FILLERS, ' ')
    .replace(JA_PHRASE_TOKENS, ' ')
    .replace(EN_BACKCHANNEL_TOKENS, ' ')
    .replace(/[\s、。，．・…!！.,:;"'()（）「」『』-]+/g, '');
  return stripped.length <= 1;
}
