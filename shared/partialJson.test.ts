/**
 * Streaming-parse checks. Run with:  npm test
 *
 * The property that matters: at every point in the stream the UI gets either
 * nothing or a valid object, and text only ever grows -- a line that flickers
 * shorter while you are reading it aloud is worse than one that waits.
 */
import { completeJson, parsePartialJson } from './partialJson.js';
import { cleanJaText, cleanRomaji } from './romaji.js';

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}${cond ? '' : '  <- ' + detail}`);
  if (!cond) failures++;
}

const FULL = JSON.stringify({
  is_question: true,
  understood: 'Do you have "hands-on" Kubernetes experience?',
  japanese: 'はい、Goは5年使っています。\nKubernetesは少し触りました。',
  romaji: 'Hai, Go wa go-nen tsukatte imasu. Kubernetes wa sukoshi sawarimashita.',
  english: 'Yes, I have used Go for 5 years. I have touched Kubernetes a little.',
  key_vocab: [
    { term: '経験', reading: 'けいけん', meaning: 'experience' },
    { term: '実務', reading: 'じつむ', meaning: 'practical work \\ on the job' },
  ],
  followup_risk: 'Which cluster size?',
}, null, 1);

interface Draft {
  is_question?: boolean;
  understood?: string;
  japanese?: string;
  romaji?: string;
  english?: string;
  key_vocab?: { term?: string; reading?: string; meaning?: string }[];
  followup_risk?: string;
}

console.log('\nevery prefix of a streamed draft');
{
  const final = JSON.parse(FULL) as Draft;
  let threw = 0;
  let notObject = 0;
  let shrank = '';
  let lastRomaji = '';
  let lastVocab = 0;
  for (let n = 0; n <= FULL.length; n++) {
    let got: Draft | undefined;
    try {
      got = parsePartialJson<Draft>(FULL.slice(0, n));
    } catch {
      threw++;
      continue;
    }
    if (got === undefined) continue;
    if (typeof got !== 'object' || Array.isArray(got)) { notObject++; continue; }

    for (const key of ['understood', 'japanese', 'romaji', 'english', 'followup_risk'] as const) {
      const v = got[key];
      if (v !== undefined && !final[key]!.startsWith(v) && !shrank) shrank = `${key} at ${n}: ${JSON.stringify(v)}`;
    }
    const r = got.romaji ?? '';
    if (r.length < lastRomaji.length && !shrank) shrank = `romaji shrank at ${n}`;
    lastRomaji = r;
    const v = got.key_vocab?.length ?? 0;
    if (v < lastVocab && !shrank) shrank = `vocab shrank at ${n}`;
    lastVocab = v;
  }
  check('never throws', threw === 0, `${threw} prefixes threw`);
  check('always an object once started', notObject === 0, `${notObject}`);
  check('text only grows, and is always a prefix of the final value', shrank === '', shrank);
  check('the whole text parses to the same value', JSON.stringify(parsePartialJson(FULL)) === JSON.stringify(final));
}

console.log('\nspecific cut points');
check('nothing yet', parsePartialJson('') === undefined);
check('whitespace only', parsePartialJson('  \n ') === undefined);
check('just the brace', JSON.stringify(parsePartialJson('{')) === '{}');
check('dangling key is dropped', JSON.stringify(parsePartialJson('{"a":"x","jap')) === '{"a":"x"}');
check('key without value is dropped', JSON.stringify(parsePartialJson('{"a":"x","b":')) === '{"a":"x"}');
check('half a literal is dropped', JSON.stringify(parsePartialJson('{"is_question":tr')) === '{}');
check('a literal counts once something follows it', JSON.stringify(parsePartialJson('{"is_question":true,')) === '{"is_question":true}');
check('open string value is shown', JSON.stringify(parsePartialJson('{"romaji":"Hai, Go w')) === '{"romaji":"Hai, Go w"}');
check('half escape is trimmed', JSON.stringify(parsePartialJson('{"a":"x\\')) === '{"a":"x"}');
check('half unicode escape is trimmed', JSON.stringify(parsePartialJson('{"a":"x\\u30')) === '{"a":"x"}');
check('whole unicode escape is kept', JSON.stringify(parsePartialJson('{"a":"x\\u3042')) === '{"a":"xあ"}');
check('escaped backslash at the end survives', JSON.stringify(parsePartialJson('{"a":"x\\\\')) === '{"a":"x\\\\"}');
check('nested array item in progress', JSON.stringify(parsePartialJson('{"v":[{"term":"担')) === '{"v":[{"term":"担"}]}');
check('empty array just opened', JSON.stringify(parsePartialJson('{"v":[')) === '{"v":[]}');
check('code fence before the object', JSON.stringify(parsePartialJson('```json\n{"a":1}')) === '{"a":1}');
check('trailing text after a whole value is ignored', completeJson('{"a":1} trailing') === '{"a":1}');

console.log('\nromaji cleanup (real session glitches)');
check('replaces leaked 出身 with shusshin',
  cleanRomaji('Kazafusutan出身 desu.') === 'Kazafusutan shusshin desu.',
  cleanRomaji('Kazafusutan出身 desu.'));
check('replaces leaked 出身 without spaces',
  cleanRomaji('Kazafusutan出身desu.') === 'Kazafusutan shusshin desu.',
  cleanRomaji('Kazafusutan出身desu.'));
check('replaces leaked いたします and 。',
  cleanRomaji('Honjitsu wa douzo yoroshiku onegaiいたします。') === 'Honjitsu wa douzo yoroshiku onegai itashimasu.',
  cleanRomaji('Honjitsu wa douzo yoroshiku onegaiいたします。'));
check('fixes misread okan / okan-kan o itadaki -> ojikan o itadaki',
  cleanRomaji('Honjitsu wa okan-kan o itadaki, arigatou gozaimashita.') === 'Honjitsu wa ojikan o itadaki, arigatou gozaimashita.',
  cleanRomaji('Honjitsu wa okan-kan o itadaki, arigatou gozaimashita.'));
check('expands macrons to Hepburn letter pairs',
  cleanRomaji('tomato shūkaku robotto no kenkyū') === 'Tomato shuukaku robotto no kenkyuu',
  cleanRomaji('tomato shūkaku robotto no kenkyū'));
check('always capitalizes the first letter of romaji (vy01 DRAFT #5/#6/#15)',
  cleanRomaji('jahangiru to yonde kudasai.') === 'Jahangiru to yonde kudasai.',
  cleanRomaji('jahangiru to yonde kudasai.'));
check('repairs phonetic tech names from vy01 (taipusukuripto, riakuto, noodujii, koorifai, dakka, faibase, ei ai)',
  cleanRomaji('taipusukuripto ya riakuto ya noodujii, koorifai to dakka, faibase, ei ai no kaihatsu.') ===
    'TypeScript ya React ya Node.js, Coolify to Docker, Firebase, AI no kaihatsu.',
  cleanRomaji('taipusukuripto ya riakuto ya noodujii, koorifai to dakka, faibase, ei ai no kaihatsu.'));
check('repairs truncated particle "no g " and greeting "san, hajimete." from vy01 DRAFT #4 & #8',
  cleanRomaji('Ueda san, hajimete. Daigakuin ni hairu no g hajimete deshita.') ===
    'Ueda san, hajimemashite. Daigakuin ni hairu no ga hajimete deshita.',
  cleanRomaji('Ueda san, hajimete. Daigakuin ni hairu no g hajimete deshita.'));
check('repairs saisunsu and sukuru from tflq DRAFT #1',
  cleanRomaji('konpyuta saisunsu to sukuru') === 'Konpyuta saiensu to sukiru',
  cleanRomaji('konpyuta saisunsu to sukuru'));
check('expands 2021 nen in romaji',
  cleanRomaji('2021 nen kara hataraite imasu.') === 'Nisen nijuu ichi nen kara hataraite imasu.',
  cleanRomaji('2021 nen kara hataraite imasu.'));
check('converts arbitrary leaked hiragana and katakana to Hepburn',
  cleanRomaji('Shitsureiいたします。エンジニア desu.') === 'Shitsurei itashimasu. Enjinia desu.',
  cleanRomaji('Shitsureiいたします。エンジニア desu.'));
check('preserves Next.js and Node.js dots without inserting spaces',
  cleanRomaji('Next.js to Node.js o tsukatte imasu.') === 'Next.js to Node.js o tsukatte imasu.',
  cleanRomaji('Next.js to Node.js o tsukatte imasu.'));
check('cleanJaText removes ASR spaces around Japanese punctuation',
  cleanJaText('はい 。 それでは 、 大丈夫ですか ?') === 'はい。それでは、大丈夫ですか？',
  cleanJaText('はい 。 それでは 、 大丈夫ですか ?'));
check('converts katakana digraphs (ファイル, パーティ, シェア, チェック) to Hepburn',
  cleanRomaji('ファイル、パーティ、シェア、チェック') === 'Fairu, paati, shea, chekku',
  cleanRomaji('ファイル、パーティ、シェア、チェック'));
check('replaces katakana middle dot ・ with space',
  cleanRomaji('開発・うんよう / システム・エンジニア') === 'Kaihatsu unyou / shisutemu enjinia',
  cleanRomaji('開発・うんよう / システム・エンジニア'));

console.log(failures ? `\n${failures} check(s) failed\n` : '\nall checks passed\n');
process.exit(failures ? 1 : 0);
