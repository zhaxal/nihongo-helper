/**
 * Audio-activity and filler checks. Run with:  npm test
 *
 * Frames arrive every 100 ms, as they do from the worklet; the clock is
 * passed in, so nothing here waits.
 */
import { activity, noteLevel, resetActivity, PAUSE_MS } from './activity.ts';
import { nextStall } from '../lib/phrases.ts';
import { addDraft, appendText, endTurn, loadSession, newSession, session } from './session.ts';
import { conversation, drafting, shouldAutoDraft, toggleLock } from './drafting.ts';

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}${cond ? '' : '  <- ' + detail}`);
  if (!cond) failures++;
}

const LOUD = 0.08;
const QUIET = 0.001;
let now = 1_000_000;
/** Feeds `ms` of frames at one level. */
function feed(which: 'tab' | 'mic', rms: number, ms: number) {
  for (let t = 0; t < ms; t += 100) noteLevel(which, rms, (now += 100));
}

console.log('\ninterviewer side');
feed('tab', LOUD, 1500);
check('talking: loud, not paused', activity.get().tabLoud && !activity.get().tabPaused);
feed('tab', QUIET, 400);
check('a breath between phrases: still talking', activity.get().tabLoud && !activity.get().tabPaused);
feed('tab', QUIET, 300);
check('longer: no longer loud, not yet a pause', !activity.get().tabLoud && !activity.get().tabPaused);
feed('tab', QUIET, PAUSE_MS - 700);
check(`${PAUSE_MS} ms of quiet is a pause`, activity.get().tabPaused, JSON.stringify(activity.get()));
feed('tab', LOUD, 100);
check('they carry on: loud again at once, pause over', activity.get().tabLoud && !activity.get().tabPaused);

console.log('\nyour side');
feed('mic', LOUD, 800);
check('you speaking', activity.get().meTalking);
feed('mic', QUIET, 1000);
check('a gap between your sentences still counts as talking', activity.get().meTalking);
feed('mic', QUIET, 600);
check('a second and a half of quiet: done', !activity.get().meTalking);

console.log('\nonly transitions are published');
{
  let calls = 0;
  const off = activity.subscribe(() => calls++);
  feed('tab', QUIET, 3000);
  const settled = calls;
  feed('tab', QUIET, 3000);
  off();
  check('steady silence publishes nothing new', calls === settled, `${settled} then ${calls}`);
}

console.log('\nstopping resets');
feed('tab', LOUD, 500);
resetActivity('tab');
check('a stopped tab is neither loud nor mid-pause', !activity.get().tabLoud && !activity.get().tabPaused);

console.log('\nfillers');
{
  const neutral = new Set(['はい、ええと…', '少々お待ちください…']);
  const early = Array.from({ length: 6 }, () => nextStall(false).ja);
  check('before it is known to be a question, only neutral phrases', early.every((j) => neutral.has(j)), early.join(' / '));
  check('and never the same one twice running', early.every((j, i) => i === 0 || j !== early[i - 1]), early.join(' / '));
  const later = new Set(Array.from({ length: 10 }, () => nextStall(true).ja));
  check('once it is, the whole set', later.size === 4, [...later].join(' / '));
}

console.log('\nturns & drafting guards');
{
  newSession();
  appendText('interviewer', 'うん 。うん 。うん 。うん 。', 'Yeah. Yeah. Yeah.');
  const t1 = endTurn('interviewer')!;
  check('repeated nods do not auto-draft', !shouldAutoDraft(t1));

  appendText('interviewer', '自己紹介をお願いします 。', 'Please introduce yourself.');
  const t2 = endTurn('interviewer')!;
  check('real question does auto-draft', shouldAutoDraft(t2));

  // Trailing backchannel right after a question must not merge-and-redraft
  appendText('interviewer', 'はい 。', 'Yes.');
  const t3 = endTurn('interviewer')!;
  check('trailing backchannel after a question does not re-trigger draft', !shouldAutoDraft(t3));

  addDraft({
    id: 'd-intro', at: 5000, intent: 'respond', status: 'done',
    understood: 'Introduce yourself', japanese: 'はじめまして、ヤマダです。',
    romaji: 'Hajimemashite, Yamada desu.', english: 'Nice to meet you.',
    key_vocab: [], followup_risk: '',
  });
  check('non-question remark within 10s of a draft does not clobber the answer',
    !shouldAutoDraft({ id: 't-note', speaker: 'interviewer', ja: 'リモートワークで働いた 。', en: 'Worked remotely.', at: 9000 }, 9000));
  check('real follow-up question within 10s still auto-drafts',
    shouldAutoDraft({ id: 't-q2', speaker: 'interviewer', ja: '渋谷区役所ですか ?', en: 'Shibuya Ward Office?', at: 9000 }, 9000));
}

console.log('\ntab-only conversation interleaves drafted answers');
{
  newSession();
  session.set((s) => ({
    ...s,
    turns: [
      { id: 't1', speaker: 'interviewer', ja: '自己紹介お願いします。', at: 1000 },
      { id: 't2', speaker: 'interviewer', ja: '日本に来てどれくらいですか？', at: 20_000 },
    ],
    drafts: [
      {
        id: 'd1', at: 1500, intent: 'respond', status: 'done',
        understood: 'Intro', japanese: 'ヤマダと申します。',
        romaji: 'Yamada to moushimasu.', english: 'My name is Yamada.',
        key_vocab: [], followup_risk: '',
      },
    ],
  }));
  const conv = conversation();
  check('interleaves drafted answer between interviewer turns when mic is off',
    conv.length === 3 && conv[1]?.speaker === 'me' && conv[1]?.ja === 'ヤマダと申します。');

  session.set((s) => ({
    ...s,
    turns: [
      { id: 't1', speaker: 'interviewer', ja: '自己紹介をお願いします。', en: 'Please introduce yourself.', at: 1000 },
      { id: 't1b', speaker: 'interviewer', ja: 'うん。うん。', en: 'Yeah.', at: 1500 },
      { id: 't2', speaker: 'interviewer', ja: '日本に来てどれくらいですか？', en: 'How long have you been in Japan?', at: 5000 },
    ],
  }));
  const convWithBackchannel = conversation();
  check('strips earlier backchannel turns from conversation history so context stays clean',
    convWithBackchannel.length === 3
    && convWithBackchannel[0]?.id === 't1'
    && convWithBackchannel[1]?.speaker === 'me'
    && convWithBackchannel[2]?.id === 't2');

  session.set((s) => ({
    ...s,
    turns: [
      { id: 't1', speaker: 'interviewer', ja: '最初の質問です。', at: 1000 },
      { id: 't2', speaker: 'interviewer', ja: '次の質問です。', at: 1200 },
      { id: 't3', speaker: 'interviewer', ja: '最後の質問です。', at: 5000 },
    ],
    drafts: [
      {
        id: 'd1', at: 1100, intent: 'respond', status: 'done',
        understood: 'Q1', japanese: '回答1', romaji: 'Kaitou 1.', english: 'Answer 1.',
        key_vocab: [], followup_risk: '',
      },
    ],
  }));
  const convNoDup = conversation();
  check('does not duplicate an interleaved draft across close interviewer turns',
    convNoDup.filter((t) => t.id === 'd1').length === 1);
}

console.log('\nanswer lock & non-destructive cursor');
{
  newSession();
  const d1 = {
    id: 'd1', at: 1000, intent: 'respond' as const, status: 'done' as const,
    understood: 'Q1', japanese: 'テスト1', romaji: 'Tesuto 1.', english: 'Test 1.',
    key_vocab: [], followup_risk: '',
  };
  const d2 = {
    id: 'd2', at: 15_000, intent: 'respond' as const, status: 'done' as const,
    understood: 'Q2', japanese: 'テスト2', romaji: 'Tesuto 2.', english: 'Test 2.',
    key_vocab: [], followup_risk: '',
  };
  addDraft(d1);
  check('first draft is shown (cursor null)', session.get().cursor === null);
  toggleLock();
  check('lock is active', drafting.get().locked === true);
  addDraft(d2);
  check('adding a new draft while locked keeps cursor on d1', session.get().cursor === 0);
  toggleLock();
  check('unlocking jumps to the latest draft', drafting.get().locked === false && session.get().cursor === null);

  toggleLock(true);
  newSession();
  check('newSession resets locked state', drafting.get().locked === false);

  toggleLock(true);
  loadSession({ id: '20261001-0000-abcd', startedAt: 1000, updatedAt: 2000, turns: [], drafts: [d1] });
  check('loadSession resets locked state', drafting.get().locked === false);
}

console.log('\nbackchannel live text does not trigger filler');
{
  newSession();
  resetActivity('mic');
  appendText('interviewer', 'うん 。うん 。うん 。うん 。', 'Yeah.');
  feed('tab', LOUD, 500);
  feed('tab', QUIET, PAUSE_MS + 200);
  check('backchannel pause does not put up a filler', drafting.get().stall === null);
}

console.log(failures ? `\n${failures} check(s) failed\n` : '\nall checks passed\n');
process.exit(failures ? 1 : 0);
