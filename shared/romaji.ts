/**
 * Text hygiene for live interview speech and romanization.
 *
 * Models under a tight latency budget occasionally leak a Japanese word or
 * kana ending into the romaji field ("Kazafusutan出身", "Shitsureiいたします。"),
 * use macrons ("shūkaku"), or leave years as digits ("2021 nen"). And Gemini
 * Live's audio transcriber inserts ASCII spaces before Japanese punctuation
 * ("はい 。 それでは 、"). Cleaning both deterministically keeps the screen
 * readable under interview pressure.
 */

const KANJI_ROMAJI: [RegExp, string][] = [
  [/出身/g, ' shusshin '],
  [/お願いいたします/g, ' onegai itashimasu'],
  [/お願いします/g, ' onegai shimasu'],
  [/ありがとうございました/g, ' arigatou gozaimashita'],
  [/ありがとうございます/g, ' arigatou gozaimasu'],
  [/失礼いたします/g, ' shitsurei itashimasu'],
  [/失礼します/g, ' shitsurei shimasu'],
  [/お時間/g, ' ojikan '],
  [/自己紹介/g, ' jikoshoukai '],
  [/志望動機/g, ' shibou douki '],
  [/職務経歴書/g, ' shokumu keirekisho '],
  [/履歴書/g, ' rirekisho '],
  [/大学院/g, ' daigakuin '],
  [/大学/g, ' daigaku '],
  [/新潟/g, ' Niigata '],
  [/東京/g, ' Toukyou '],
  [/日本/g, ' Nihon '],
  [/研究/g, ' kenkyuu '],
  [/開発/g, ' kaihatsu '],
  [/経験/g, ' keiken '],
  [/現在/g, ' genzai '],
  [/仕事/g, ' shigoto '],
  [/会社/g, ' kaisha '],
  [/弊社/g, ' heisha '],
  [/御社/g, ' onsha '],
  [/転職/g, ' tenshoku '],
  [/年間/g, 'nenkan'],
  [/年/g, ' nen'],
];

const DIGRAPHS: Record<string, string> = {
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo',
  しゃ: 'sha', しゅ: 'shu', しょ: 'sho',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho',
  にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo',
  みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo',
  ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo',
  びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo',
  てぃ: 'ti', でぃ: 'di', しぇ: 'she', じぇ: 'je', ちぇ: 'che',
  ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo',
  うぃ: 'wi', うぇ: 'we', うぉ: 'wo',
  ゔぁ: 'va', ゔぃ: 'vi', ゔぇ: 've', ゔぉ: 'vo',
  つぁ: 'tsa', つぃ: 'tsi', つぇ: 'tse', つぉ: 'tso',
  てゅ: 'tyu', でゅ: 'dyu',
};

const MONOGRAPHS: Record<string, string> = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', を: 'o', ん: 'n',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o',
  ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ゎ: 'wa', ゔ: 'vu',
};

function katakanaToHiragana(s: string): string {
  return s.replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

/** Converts a contiguous run of hiragana/katakana into Hepburn romaji. */
function kanaRunToRomaji(run: string): string {
  const hira = katakanaToHiragana(run);
  let out = '';
  let geminate = false;

  for (let i = 0; i < hira.length; i++) {
    const ch = hira[i]!;
    if (ch === 'っ') {
      geminate = true;
      continue;
    }
    if (ch === 'ー') {
      const lastVowel = out.match(/[aiueo]$/)?.[0];
      if (lastVowel) out += lastVowel;
      continue;
    }
    const pair = hira.slice(i, i + 2);
    let roma = DIGRAPHS[pair];
    if (roma) {
      i++;
    } else {
      roma = MONOGRAPHS[ch] ?? ch;
    }
    if (geminate && /^[bcdfghjklmnpqrstvwxyz]/.test(roma)) {
      roma = (roma.startsWith('ch') ? 't' : roma[0]!) + roma;
    }
    geminate = false;
    out += roma;
  }
  return out;
}

/**
 * Repairs common model slips in the romaji field: leaked Japanese words or
 * kana, punctuation, macrons, misread お時間 ("okan"), and un-romanized years.
 */
export function cleanRomaji(text: string, trim = true): string {
  if (!text) return text;
  let out = text
    // Common leaked Japanese phrases with word-boundary spacing
    .replace(/お願いいたします/g, ' onegai itashimasu')
    .replace(/お願いします/g, ' onegai shimasu')
    .replace(/いたしました/g, ' itashimashita')
    .replace(/いたします/g, ' itashimasu')
    .replace(/ございました/g, ' gozaimashita')
    .replace(/ございます/g, ' gozaimasu')
    .replace(/ました/g, 'mashita')
    .replace(/ます/g, 'masu')
    .replace(/です/g, 'desu');

  for (const [pattern, replacement] of KANJI_ROMAJI) {
    out = out.replace(pattern, replacement);
  }

  // Convert any remaining hiragana or katakana runs deterministically
  out = out.replace(/[\u3040-\u309f\u30a0-\u30ff]+/g, (run) => kanaRunToRomaji(run));

  out = out
    // Japanese punctuation leaked into romaji
    .replace(/。/g, '. ')
    .replace(/、/g, ', ')
    .replace(/？/g, '? ')
    .replace(/！/g, '! ')
    .replace(/・/g, ' ')
    .replace(/[「」『』]/g, '')
    // Macrons -> Hepburn letter pairs
    .replace(/ō/g, 'ou').replace(/Ō/g, 'Ou')
    .replace(/ū/g, 'uu').replace(/Ū/g, 'Uu')
    .replace(/ē/g, 'ee').replace(/Ē/g, 'Ee')
    .replace(/ā/g, 'aa').replace(/Ā/g, 'Aa')
    .replace(/ī/g, 'ii').replace(/Ī/g, 'Ii')
    // Known misreading: お時間をいただき -> "okan o itadaki" / "okan-kan o itadaki"
    .replace(/\bokan(?:-kan)?(?=\s+o\s+itadaki\b)/gi, 'ojikan')
    // Known greeting truncation: "Ueda san, hajimete." -> "Ueda san, hajimemashite."
    .replace(/(?<=\bsan,\s*)hajimete(?=[.!?]|$)/gi, 'hajimemashite')
    // Known particle truncation: "no g hajimete" -> "no ga hajimete"
    .replace(/\bno\s+g(?=\s+[a-z])/gi, 'no ga')
    // Known katakana loanword mis-romanizations
    .replace(/\bsaisunsu\b/gi, 'saiensu')
    .replace(/\bsukuru\b/gi, 'sukiru')
    // Keep common technology & tool names in readable Latin script instead of phonetic kana-romaji
    .replace(/\btaipusukuripto\b/gi, 'TypeScript')
    .replace(/\bjabasukuripto\b/gi, 'JavaScript')
    .replace(/\briakuto\b/gi, 'React')
    .replace(/\bnekusuto\s*jeesu\b/gi, 'Next.js')
    .replace(/\b(?:noodujii|nood[uo]\s*jeesu)\b/gi, 'Node.js')
    .replace(/\bposugure(?:sukyuueru)?\b/gi, 'PostgreSQL')
    .replace(/\b(?:faiaa?beesu|faibase)\b/gi, 'Firebase')
    .replace(/\b(?:koorifai|kuurifai)\b/gi, 'Coolify')
    .replace(/\bdakkaa?\b/gi, 'Docker')
    .replace(/\bfiguma\b/gi, 'Figma')
    .replace(/\bei\s+ai\b/gi, 'AI')
    // Common years followed by nen
    .replace(/\b2020(?=\s*-?\s*nen\b)/g, 'nisen nijuu')
    .replace(/\b2021(?=\s*-?\s*nen\b)/g, 'nisen nijuu ichi')
    .replace(/\b2022(?=\s*-?\s*nen\b)/g, 'nisen nijuu ni')
    .replace(/\b2023(?=\s*-?\s*nen\b)/g, 'nisen nijuu san')
    .replace(/\b2024(?=\s*-?\s*nen\b)/g, 'nisen nijuu yo')
    .replace(/\b2025(?=\s*-?\s*nen\b)/g, 'nisen nijuu go')
    .replace(/\b2026(?=\s*-?\s*nen\b)/g, 'nisen nijuu roku')
    // Tidy up extra spaces introduced by replacements
    .replace(/\s+([.,?!])/g, '$1')
    .replace(/ {2,}/g, ' ');

  if (trim) out = out.trim();
  out = out.replace(/^\s*[a-z]/, (m) => m.toUpperCase());
  out = out.replace(/(?<=[.?!]\s+)[a-z]/g, (m) => m.toUpperCase());
  return out;
}

/**
 * Cleans a vocabulary reading: preserves hiragana when the reading is in
 * kana, and expands macrons when the model wrote the reading in romaji.
 */
export function cleanVocabReading(reading: string): string {
  if (!reading) return reading;
  return reading
    .trim()
    .replace(/ō/g, 'ou').replace(/Ō/g, 'Ou')
    .replace(/ū/g, 'uu').replace(/Ū/g, 'Uu')
    .replace(/ē/g, 'ee').replace(/Ē/g, 'Ee')
    .replace(/ā/g, 'aa').replace(/Ā/g, 'Aa')
    .replace(/ī/g, 'ii').replace(/Ī/g, 'Ii');
}

/**
 * Removes token-boundary ASCII spaces around Japanese punctuation that Gemini
 * Live's audio transcription inserts ("はい 。 それでは 、" -> "はい。それでは、").
 */
export function cleanJaText(text: string): string {
  if (!text) return text;
  return text
    .replace(/ +([。、，．・？！「」『』（）])/g, '$1')
    .replace(/([。、，．・？！「」『』（）]) +/g, '$1')
    .replace(/(?<=[\u3040-\u30ff\u4e00-\u9faf]) *\?/g, '？')
    .replace(/(?<=[\u3040-\u30ff\u4e00-\u9faf]) *!/g, '！');
}
