/**
 * Turn-boundary checks. Run with:  npm test
 *
 * Timings come from real translate-session traces: the text lags the audio
 * by about 1.3s, so by the time 「…ますか?」 arrives the tab has usually been
 * quiet for longer than that.
 */
import { interviewerDone, candidateStalled, looksLikeQuestion, isBackchannel } from './turns.ts';

let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}`);
  if (!cond) failures++;
}

console.log('\ninterviewer turn ends');
check('question mark + quiet: ends fast',
  interviewerDone({ text: '自己紹介をお願いできますか?', sinceText: 450, quietFor: 1300 }));
check('question mark but still talking: waits',
  !interviewerDone({ text: '自己紹介をお願いできますか?', sinceText: 450, quietFor: 0 }));
check('。 mid-explanation with audio still loud: waits',
  !interviewerDone({ text: '弊社は2010年に設立されました。', sinceText: 900, quietFor: 0 }));
check('sentence end, text still settling: waits',
  !interviewerDone({ text: 'ご経験はありますか?', sinceText: 150, quietFor: 1500 }));
check('no punctuation, short gap: waits',
  !interviewerDone({ text: 'それでは、まず簡単に', sinceText: 800, quietFor: 900 }));
check('no punctuation, real pause: ends',
  interviewerDone({ text: 'それでは、まず簡単に自己紹介を', sinceText: 1500, quietFor: 1200 }));
check('noisy line that never goes quiet: ends on text alone',
  interviewerDone({ text: 'よろしくお願いします', sinceText: 3100, quietFor: 0 }));
check('nothing heard: never ends',
  !interviewerDone({ text: '  ', sinceText: 10_000, quietFor: 10_000 }));
check('full-width question mark counts',
  interviewerDone({ text: 'いかがですか？', sinceText: 500, quietFor: 600 }));

console.log('\ncandidate backstop');
check('stalled utterance is closed', candidateStalled({ text: 'はい、そうです', sinceText: 2600, quietFor: 0 }));
check('active utterance is left alone', !candidateStalled({ text: 'はい、そうです', sinceText: 800, quietFor: 0 }));

console.log('\nquestion guess');
check('ですか。', looksLikeQuestion('ご経験はありますか。'));
check('? from the transcriber', looksLikeQuestion('お願いできますか?'));
check('お願いします', looksLikeQuestion('自己紹介をお願いします。'));
check('教えてください', looksLikeQuestion('転職理由を教えてください'));
check('English ? rescues a garbled Japanese line', looksLikeQuestion('えーと、その', 'Why did you leave?'));
check('a statement is not', !looksLikeQuestion('弊社は2010年に設立されました。', 'The company was founded in 2010.'));
check('a greeting is not', !looksLikeQuestion('本日はよろしくお願いいたします。これから始めます。'));
check('opening greeting ending in よろしくお願いいたします is not a question',
  !looksLikeQuestion('Chào. あ、本日よろしくお願いいたします。', 'Hello. Oh, thank you for your time today.'));
check('bare よろしくお願いします is not a question',
  !looksLikeQuestion('はい、よろしくお願いします。', 'Yes, nice to meet you.'));

console.log('\nbackchannel filter');
check('opening greeting TURN #3 from vy01 is backchannel/greeting',
  isBackchannel('Chào. あ、本日よろしくお願いいたします。', 'Hello. Oh, thank you for your time today.'));
check('closing greeting is backchannel/greeting',
  isBackchannel('本日はありがとうございました。失礼いたします。', 'Thank you for today. Goodbye.'));
check('single nod is backchannel', isBackchannel('うん 。', 'Yeah.'));
check('repeated nods from real session (8 chars)', isBackchannel('うん 。うん 。うん 。うん 。', 'Yeah. Yeah. Yeah.'));
check('unspaced repeated nods (6 chars)', isBackchannel('うんうんうん 。', 'Yeah, yeah, yeah.'));
check('nod + sou nan desu ne + nods', isBackchannel('うん 。あ 、そうなんですね 。うんうんうん 。', 'Yeah. Oh, is that right? Yeah, yeah, yeah.'));
check('polite acknowledgement', isBackchannel('あ 、分かりました 。', 'Oh, I understand.'));
check('daijoubu desu', isBackchannel('あ 、大丈夫です 。', "Oh, it's fine."));
check('thank you + apology acknowledgement', isBackchannel('分かりました 。ありがとうございます 。色々あのお聞きしてすいません 。ありがとうございます 。', 'I understand. Thank you very much.'));
check('english/katakana okay + thank you', isBackchannel('オッケー 。サンキュー 。', 'Okay, thank you.'));
check('ittan daijoubu', isBackchannel('はい 。一旦大丈夫です 。一旦大丈夫 。オッケー 。そう 。', "Yes. It's okay for now."));
check('mixed english/ja reaction', isBackchannel('へえ 、あ 、そう 。ううん 。うん 。Great.オッケー 。', 'Oh, really? Yeah. Yeah. Great. Okay.'));
check('short filler', isBackchannel('一応', 'one thing'));
check('yep', isBackchannel('Yep.', 'Yep.'));
check('backchannels followed by a real question is NOT backchannel',
  !isBackchannel('うん 。うん 。ありがとうございます 。あ 、そうなんですね 。えっと 、日本に来てどれくらいなんですか ?', 'Yeah. Thank you. How long have you been in Japan?'));
check('naruhodo followed by question is NOT backchannel',
  !isBackchannel('うん 。で 、なるほど 。その会社では何年ぐらい勤めてたんですか ?', 'Yeah. I see. How many years did you work at that company?'));
check('self-intro request is NOT backchannel',
  !isBackchannel('あ 、自己紹介お願いします 。', 'Oh, please introduce yourself.'));
check('english question is NOT backchannel',
  !isBackchannel('Any question for us?', 'Any question for us?'));
check('substantive explanation is NOT backchannel',
  !isBackchannel('弊社は2010年に設立され、主にウェブのテストを行っています。', 'Our company was founded in 2010 and mainly does web testing.'));
check('English words containing backchannel substrings are NOT backchannel',
  ['Android', 'hand', 'look', 'book', 'now', 'not'].every((w) => !isBackchannel(w, w)));
check('Japanese words containing single-char fillers are NOT backchannel',
  ['なんで', 'みんな', 'あんまり'].every((w) => !isBackchannel(w)));
check('empty ja with English question is NOT backchannel',
  !isBackchannel('', 'Could you explain that?'));
check('empty ja with English backchannel IS backchannel',
  isBackchannel('', 'Okay, thanks.'));

console.log(failures ? `\n${failures} check(s) failed\n` : '\nall checks passed\n');
process.exit(failures ? 1 : 0);
