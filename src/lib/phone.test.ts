import { mergeKeyDetails, phoneVocabulary, isPhoneSetupEmpty } from './phone.ts';
import { PHONE_LIFELINES, nextStall } from './phrases.ts';
import { captureSystemAudio } from './audio.ts';
import { sessionToMarkdown } from './markdown.ts';
import type { KeyDetail, PhonePrepResult, PhoneSetup, SessionFile } from '../../shared/types.ts';

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}${cond ? '' : '  <- ' + detail}`);
  if (!cond) failures++;
}

console.log('\nmergeKeyDetails');
{
  const existing: KeyDetail[] = [
    { category: 'price', label: 'Monthly fee', value_en: '¥15,000', value_ja: '15,000円' },
    { category: 'date', label: 'Start date', value_en: 'Dec 1', value_ja: '12月1日' },
  ];
  const incoming: KeyDetail[] = [
    // Exact duplicate
    { category: 'price', label: 'Monthly fee', value_en: '¥15,000', value_ja: '15,000円' },
    // Same (category, label) with newer value -> updates in place
    { category: 'date', label: 'Start date', value_en: 'Dec 10', value_ja: '12月10日' },
    // Empty label & empty values -> ignored
    { category: 'other', label: '  ', value_en: '', value_ja: '' },
    // Empty label with values -> ignored
    { category: 'other', label: '', value_en: 'something', value_ja: '何か' },
    // Non-empty label with empty values -> ignored
    { category: 'number', label: 'Ref', value_en: ' ', value_ja: '' },
    // Brand new detail
    { category: 'number', label: 'Ref', value_en: '#48291', value_ja: '48291番' },
  ];

  const merged = mergeKeyDetails(existing, incoming);
  check('deduplicates and merges to 3 items', merged.length === 3, `got ${merged.length}`);
  check(
    'keeps existing unchanged item',
    merged[0]?.label === 'Monthly fee' && merged[0]?.value_en === '¥15,000',
    JSON.stringify(merged[0]),
  );
  check(
    'updates existing item in place when (category, label) matches',
    merged[1]?.label === 'Start date' &&
      merged[1]?.value_en === 'Dec 10' &&
      merged[1]?.value_ja === '12月10日',
    JSON.stringify(merged[1]),
  );
  check(
    'appends new valid detail and ignores blanks',
    merged[2]?.category === 'number' && merged[2]?.value_en === '#48291',
    JSON.stringify(merged[2]),
  );
  check(
    'does not mutate input existing array',
    existing[1]?.value_en === 'Dec 1',
    JSON.stringify(existing[1]),
  );
}

console.log('\nphoneVocabulary & isPhoneSetupEmpty');
{
  const emptySetup: PhoneSetup = {
    name: '',
    nameKatakana: '   ',
    phone: '',
    postalCode: '',
    addressJa: '',
    addressRomaji: '',
    dob: '',
    email: '',
    notes: '',
    vocabulary: ['', '  '],
  };
  check('empty setup returns true', isPhoneSetupEmpty(emptySetup));

  const populatedSetup: PhoneSetup = {
    ...emptySetup,
    phone: '080-1234-5678',
    vocabulary: ['  Shinjuku ', 'Yamato', ''],
  };
  check('populated setup returns false', !isPhoneSetupEmpty(populatedSetup));

  const prep: PhonePrepResult = {
    opening: { japanese: 'すみません', romaji: 'Sumimasen', english: 'Excuse me' },
    likelyQuestions: [],
    vocabulary: ['shinjuku', 'Monthly Parking', '  ', 'YAMATO', '月額駐車場'],
  };
  const vocab = phoneVocabulary(populatedSetup, prep);
  check(
    'merges setup and prep vocab, strips blanks, deduplicates case-insensitively',
    vocab.length === 4 &&
      vocab[0] === 'Shinjuku' &&
      vocab[1] === 'Yamato' &&
      vocab[2] === 'Monthly Parking' &&
      vocab[3] === '月額駐車場',
    JSON.stringify(vocab),
  );
}

console.log('\nphone lifelines & stall fillers');
{
  check('PHONE_LIFELINES has 6 items', PHONE_LIFELINES.length === 6);
  check(
    'PHONE_LIFELINES keys are 1-6 with expected labels',
    PHONE_LIFELINES.map((l) => `${l.key}:${l.label}`).join('|') ===
      '1:Slower?|2:Say again?|3:Repeat #/date|4:SMS / Email?|5:Call back|6:One moment',
    PHONE_LIFELINES.map((l) => `${l.key}:${l.label}`).join('|'),
  );

  const seen: string[] = [];
  for (let i = 0; i < 10; i++) {
    seen.push(nextStall(true).romaji);
  }
  check(
    'nextStall(true) returns phone-call fillers without interview phrases',
    seen.length === 10 && !seen.includes('Ii shitsumon desu ne.') && !seen.includes('Hai, okotae shimasu.'),
    JSON.stringify(seen),
  );
}

console.log('\ncaptureSystemAudio');
{
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setNav = (getDisplayMedia: () => Promise<MediaStream>) => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { mediaDevices: { getDisplayMedia } },
    });
  };
  const restoreNav = () => {
    if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
    else delete (globalThis as Record<string, unknown>).navigator;
  };

  try {
    let videoStopped = false;
    let videoRemoved = false;
    const fakeVideoTrack = { stop: () => { videoStopped = true; } };
    const fakeAudioTrack = { stop: () => {} };
    const fakeStream = {
      getVideoTracks: () => [fakeVideoTrack],
      removeTrack: (t: unknown) => {
        if (t === fakeVideoTrack) videoRemoved = true;
      },
      getAudioTracks: () => [fakeAudioTrack],
      getTracks: () => [fakeAudioTrack],
    } as unknown as MediaStream;

    setNav(async () => fakeStream);
    const result = await captureSystemAudio();
    check('returns stream and strips video tracks', result === fakeStream && videoStopped && videoRemoved);

    const noAudioStream = {
      getVideoTracks: () => [],
      removeTrack: () => {},
      getAudioTracks: () => [],
      getTracks: () => [],
    } as unknown as MediaStream;
    setNav(async () => noAudioStream);
    let errMsg = '';
    try {
      await captureSystemAudio();
    } catch (e) {
      errMsg = e instanceof Error ? e.message : String(e);
    }
    check(
      'throws actionable error when no audio track present',
      errMsg === 'No system audio came through. Share again, pick Entire Screen, and tick Also share system audio.',
      errMsg,
    );
  } finally {
    restoreNav();
  }
}

console.log('\nsessionToMarkdown');
{
  const phoneSession: SessionFile = {
    id: 'call-1',
    mode: 'phone',
    startedAt: Date.UTC(2026, 11, 3, 1, 0),
    updatedAt: Date.UTC(2026, 11, 3, 1, 5),
    phone: {
      kind: 'planned',
      goal: 'Request refund for order #1234',
      details: 'Amount ¥4,500',
      summary: 'Store support confirming order number',
      keyDetails: [
        { category: 'price', label: 'Refund', value_en: '¥4,500', value_ja: '4,500円' },
      ],
    },
    turns: [
      { id: 't1', at: Date.UTC(2026, 11, 3, 1, 1), speaker: 'interviewer', ja: 'お電話ありがとうございます。', en: 'Thank you for calling.' },
      { id: 't2', at: Date.UTC(2026, 11, 3, 1, 2), speaker: 'me', ja: '返金をお願いしたいのですが。' },
    ],
    drafts: [
      {
        id: 'd1',
        at: Date.UTC(2026, 11, 3, 1, 1),
        intent: 'respond',
        status: 'done',
        understood: 'Automated menu',
        japanese: '',
        romaji: '',
        english: '',
        key_vocab: [],
        followup_risk: '',
        is_ivr: true,
        ivr_options: [
          { key: '1', label_en: 'Billing', label_ja: '請求' },
          { key: '2', label_en: 'Refunds', label_ja: '返金' },
        ],
      },
    ],
  };

  const md = sessionToMarkdown(phoneSession);
  check('phone markdown starts with # Phone Call —', md.startsWith('# Phone Call —'), md.split('\n')[0]);
  check('phone markdown includes ## Call Details with goal and summary',
    md.includes('## Call Details') &&
      md.includes('Request refund for order #1234') &&
      md.includes('Store support confirming order number'),
    md,
  );
  check('phone markdown includes ## Key Details table',
    md.includes('## Key Details') && md.includes('| price | Refund | ¥4,500 | 4,500円 |'),
    md,
  );
  check('phone markdown uses Caller and You speaker labels',
    /^\*\*.* · Caller\*\*/m.test(md) && /^\*\*.* · You\*\*/m.test(md),
    md,
  );
  check('phone markdown renders IVR option lines',
    md.includes('- [2] Refunds (返金)'),
    md,
  );
}

console.log(failures ? `\n${failures} check(s) failed\n` : '\nall checks passed\n');
process.exit(failures ? 1 : 0);
