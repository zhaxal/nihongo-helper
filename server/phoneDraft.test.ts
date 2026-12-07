/**
 * Unit checks for Phone Call drafting, schema ordering, IVR detection,
 * prompt isolation, call preparation, and request coercion.
 *
 * Run with:  npx tsx server/phoneDraft.test.ts
 */
import type { GoogleGenAI } from '@google/genai';
import { liveConfig } from '../shared/live.js';
import type { DraftEvent, PhoneSetup } from '../shared/types.js';
import {
  PHONE_SCHEMA_ORDER,
  buildPhonePrompt,
  parseJsonObject,
  phoneDraftSchema,
  phoneLiveVocabulary,
  preparePhoneCall,
  readDraftRequest,
  streamPhoneDraft,
} from './phoneDraft.js';
import { resetHealth } from './resilient.js';

interface RecordedCall {
  model: string;
  contents: string;
  config?: Record<string, unknown>;
}

function fake(chunks: string[]) {
  const calls: RecordedCall[] = [];
  const ai = {
    models: {
      generateContentStream: async (req: RecordedCall) => {
        calls.push(req);
        return (async function* () {
          for (const text of chunks) yield { text };
        })();
      },
    },
  } as unknown as GoogleGenAI;
  return { ai, calls };
}

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}${cond ? '' : '  <- ' + detail}`);
  if (!cond) failures++;
}

const SAMPLE_SETUP: PhoneSetup = {
  name: 'Taro Yamada',
  nameKatakana: 'ヤマダ・タロウ',
  phone: '080-1234-5678',
  postalCode: '160-0022',
  addressJa: '東京都新宿区新宿1-2-3',
  addressRomaji: 'Toukyou-to Shinjuku-ku Shinjuku 1-2-3',
  dob: '1999-05-14',
  email: 'taro@example.com',
  notes: 'Prefer afternoon delivery',
  vocabulary: ['新宿', '駐車場'],
};

console.log('\nphoneDraftSchema ordering');
{
  const bare = phoneDraftSchema([]);
  const order = bare.propertyOrdering ?? [];
  const isQuestionIdx = order.indexOf('is_question');
  check('includes is_question in propertyOrdering', isQuestionIdx >= 0, JSON.stringify(order));
  for (const field of ['call_summary', 'key_details', 'is_ivr', 'ivr_options'] as const) {
    const idx = order.indexOf(field);
    check(
      `places ${field} strictly before is_question`,
      idx >= 0 && idx < isQuestionIdx,
      `${field}@${idx}, is_question@${isQuestionIdx}`,
    );
  }
  check('omits prepared_id when preparedIds is empty', !order.includes('prepared_id'), JSON.stringify(order));
  check('PHONE_SCHEMA_ORDER matches canonical order',
    PHONE_SCHEMA_ORDER.indexOf('call_summary') < PHONE_SCHEMA_ORDER.indexOf('is_question') &&
    PHONE_SCHEMA_ORDER.indexOf('ivr_options') < PHONE_SCHEMA_ORDER.indexOf('is_question'));

  const withPrepared = phoneDraftSchema(['p1', 'p2']);
  const pOrder = withPrepared.propertyOrdering ?? [];
  check('includes prepared_id when preparedIds provided',
    pOrder.includes('prepared_id') && pOrder.indexOf('prepared_id') < pOrder.indexOf('japanese'),
    JSON.stringify(pOrder));
  check('prepared_id enum contains none plus ids',
    JSON.stringify(withPrepared.properties?.prepared_id?.enum) === JSON.stringify(['none', 'p1', 'p2']),
    JSON.stringify(withPrepared.properties?.prepared_id?.enum));
}

console.log('\nstreamPhoneDraft with non-question facts (is_question: false)');
resetHealth();
{
  const payload = JSON.stringify({
    call_summary: 'Parking office confirming dates',
    key_details: [
      { category: 'price', label: 'Monthly fee', value_en: '¥18,000/mo', value_ja: '月額1万8000円' },
    ],
    is_ivr: false,
    ivr_options: [],
    is_question: false,
    understood: 'Confirming monthly fee',
    japanese: '',
    romaji: '',
    english: '',
    key_vocab: [],
    followup_risk: '',
  });
  const split = payload.indexOf('"is_question"');
  const { ai } = fake([payload.slice(0, split), payload.slice(split)]);
  const events: DraftEvent[] = [];

  await streamPhoneDraft(
    ai,
    {
      intent: 'respond',
      turns: [
        { speaker: 'interviewer', ja: '月額は1万8000円になります。', en: 'The monthly fee is ¥18,000.' },
      ],
      phoneContext: { kind: 'planned', goal: 'Rent parking', details: 'Near Shinjuku' },
    },
    SAMPLE_SETUP,
    (e) => events.push(e),
    new AbortController().signal,
  );

  const partials = events.filter((e): e is Extract<DraftEvent, { type: 'partial' }> => e.type === 'partial');
  const finalEv = events.find((e): e is Extract<DraftEvent, { type: 'final' }> => e.type === 'final');
  const firstPartialWithFacts = partials.find((p) => p.draft.call_summary && p.draft.key_details?.length);

  check('emits start event', events[0]?.type === 'start', JSON.stringify(events[0]));
  check('streams partial with call_summary and key_details before final',
    !!firstPartialWithFacts &&
    firstPartialWithFacts.draft.call_summary === 'Parking office confirming dates' &&
    firstPartialWithFacts.draft.key_details?.[0]?.value_en === '¥18,000/mo',
    JSON.stringify(partials));
  check('final draft carries call_summary, key_details, and is_question: false',
    !!finalEv &&
    finalEv.draft.is_question === false &&
    finalEv.draft.call_summary === 'Parking office confirming dates' &&
    finalEv.draft.key_details?.length === 1 &&
    finalEv.draft.key_details[0]?.category === 'price',
    JSON.stringify(finalEv));
}

console.log('\nstreamPhoneDraft for IVR keypad menu');
resetHealth();
{
  const ivrPayload = JSON.stringify({
    call_summary: 'Automated support menu',
    key_details: [],
    is_ivr: true,
    ivr_options: [
      { key: '2', label_en: 'Refunds', label_ja: '返金について' },
    ],
    is_question: true,
    understood: 'Press 2 for refunds',
    japanese: '',
    romaji: '',
    english: '',
    key_vocab: [],
    followup_risk: '',
  });
  const { ai } = fake([ivrPayload]);
  const events: DraftEvent[] = [];

  await streamPhoneDraft(
    ai,
    {
      intent: 'respond',
      turns: [
        { speaker: 'interviewer', ja: '返金については2番を押してください。', en: 'For refunds, press 2.' },
      ],
      phoneContext: { kind: 'planned', goal: 'Request refund', details: 'Order #1234' },
    },
    SAMPLE_SETUP,
    (e) => events.push(e),
    new AbortController().signal,
  );

  const finalEv = events.find((e): e is Extract<DraftEvent, { type: 'final' }> => e.type === 'final');
  check('final draft sets is_ivr === true and is_question === true',
    !!finalEv && finalEv.draft.is_ivr === true && finalEv.draft.is_question === true,
    JSON.stringify(finalEv));
  check('final draft includes 1 IVR option',
    !!finalEv &&
    finalEv.draft.ivr_options?.length === 1 &&
    finalEv.draft.ivr_options[0]?.key === '2' &&
    finalEv.draft.ivr_options[0]?.label_en === 'Refunds',
    JSON.stringify(finalEv?.draft.ivr_options));
  check('IVR draft keeps spoken japanese, romaji, and english empty',
    !!finalEv &&
    finalEv.draft.japanese === '' &&
    finalEv.draft.romaji === '' &&
    finalEv.draft.english === '',
    JSON.stringify(finalEv));
}

console.log('\nstreamPhoneDraft IVR safety enforcement & prepared matching');
resetHealth();
{
  // Even if model emits is_question: false or stray text alongside is_ivr: true, server normalizes it.
  const sloppyIvr = JSON.stringify({
    call_summary: 'Clinic phone tree',
    key_details: [],
    is_ivr: true,
    ivr_options: [{ key: '1', label_en: 'Appointments', label_ja: '予約' }],
    is_question: false,
    understood: 'Press 1 for appointments',
    japanese: 'いちばんを押します。',
    romaji: 'Ichiban o oshimasu.',
    english: 'I will press 1.',
    key_vocab: [],
    followup_risk: '',
  });
  const { ai } = fake([sloppyIvr]);
  const events: DraftEvent[] = [];
  await streamPhoneDraft(
    ai,
    { intent: 'respond', turns: [{ speaker: 'interviewer', ja: '予約は1番' }] },
    SAMPLE_SETUP,
    (e) => events.push(e),
    new AbortController().signal,
  );
  const finalEv = events.find((e): e is Extract<DraftEvent, { type: 'final' }> => e.type === 'final');
  check('forces is_question: true and clears spoken fields when is_ivr is true',
    !!finalEv && finalEv.draft.is_question === true &&
    finalEv.draft.japanese === '' && finalEv.draft.romaji === '' && finalEv.draft.english === '',
    JSON.stringify(finalEv));

  // Prepared answer matching + cleanRomaji
  const matchedPayload = JSON.stringify({
    call_summary: 'Parking lot inquiry',
    key_details: [],
    is_ivr: false,
    ivr_options: [],
    is_question: true,
    understood: 'Asking desired start date',
    prepared_id: 'q-date',
    japanese: '',
    romaji: '',
    english: '',
    key_vocab: [{ term: '開始日', reading: 'かいしび', meaning: 'start date' }],
    followup_risk: '',
  });
  const { ai: ai2 } = fake([matchedPayload]);
  const ev2: DraftEvent[] = [];
  await streamPhoneDraft(
    ai2,
    {
      intent: 'respond',
      turns: [{ speaker: 'interviewer', ja: 'いつからご希望ですか？', en: 'From when would you like it?' }],
      phoneContext: {
        kind: 'planned',
        goal: 'Rent parking',
        details: 'From April',
        prepared: [
          {
            id: 'q-date',
            question_ja: 'いつから利用したいですか？',
            question_en: 'When do you want to start?',
            answer: {
              japanese: '来月からお願いいたします。',
              romaji: 'raigetsu kara onegaiいたします。',
              english: 'From next month, please.',
            },
          },
        ],
      },
    },
    SAMPLE_SETUP,
    (e) => ev2.push(e),
    new AbortController().signal,
  );
  const finalMatch = ev2.find((e): e is Extract<DraftEvent, { type: 'final' }> => e.type === 'final');
  check('matches prepared_id and cleans romaji on matched answer',
    !!finalMatch &&
    finalMatch.draft.prepared_id === 'q-date' &&
    finalMatch.draft.prepared === 'When do you want to start?' &&
    finalMatch.draft.japanese === '来月からお願いいたします。' &&
    finalMatch.draft.romaji === 'Raigetsu kara onegai itashimasu.',
    JSON.stringify(finalMatch));
}

console.log('\nbuildPhonePrompt content and mode isolation');
{
  const prompt = buildPhonePrompt({
    intent: 'respond',
    turns: [
      { speaker: 'interviewer', ja: 'お名前とご住所をお願いします。', en: 'Name and address please.' },
    ],
    phoneContext: {
      kind: 'planned',
      goal: 'Rent monthly parking near Shinjuku',
      details: 'Compact car, budget 20000 yen',
      existingSummary: 'Shinjuku parking company',
      existingKeyDetails: [
        { category: 'price', label: 'Deposit', value_en: '¥18,000', value_ja: '1万8000円' },
      ],
    },
  }, SAMPLE_SETUP);

  check('includes PhoneSetup nameKatakana, phone, and addressJa',
    prompt.includes(SAMPLE_SETUP.nameKatakana) &&
    prompt.includes(SAMPLE_SETUP.phone) &&
    prompt.includes(SAMPLE_SETUP.addressJa),
    prompt);
  check('includes phoneContext goal and details',
    prompt.includes('Rent monthly parking near Shinjuku') &&
    prompt.includes('Compact car, budget 20000 yen'),
    prompt);
  check('includes existingSummary and existingKeyDetails',
    prompt.includes('Shinjuku parking company') && prompt.includes('Deposit'),
    prompt);
  check('does not leak CANDIDATE PROFILE or interview terms (御社 / 志望動機)',
    !prompt.includes('CANDIDATE PROFILE') &&
    !prompt.includes('御社') &&
    !prompt.includes('志望動機') &&
    !prompt.includes('INTERVIEWER:'),
    prompt);

  const askPrompt = buildPhonePrompt({
    intent: 'ask',
    note: 'can you send by SMS',
    turns: [{ speaker: 'interviewer', ja: 'ご連絡方法をご案内します。' }],
    phoneContext: { kind: 'unexpected', goal: '', details: '' },
  }, SAMPLE_SETUP);
  check('ask prompt keeps phone framing and clears IVR/metadata',
    askPrompt.includes('CALLER:') &&
    askPrompt.includes('is_ivr to false') &&
    !askPrompt.includes('CANDIDATE PROFILE') &&
    !askPrompt.includes('御社'),
    askPrompt);

  const adjustPrompt = buildPhonePrompt({
    intent: 'adjust',
    adjust: 'shorter',
    turns: [],
    previous: { japanese: '確認して折り返します。', english: 'I will check and call back.', understood: 'Offer callback' },
    phoneContext: { kind: 'unexpected', goal: '', details: '' },
  }, SAMPLE_SETUP);
  check('adjust prompt reworks draft without interview references',
    adjustPrompt.includes('確認して折り返します。') &&
    !adjustPrompt.includes('CANDIDATE PROFILE') &&
    !adjustPrompt.includes('御社'),
    adjustPrompt);
}

console.log('\npreparePhoneCall generation and cleaning');
resetHealth();
{
  const prepJson = JSON.stringify({
    opening: {
      japanese: 'お忙しいところ失礼いたします。駐車場についてお伺いしたいのですが。',
      romaji: 'oisogashii tokoro shitsureiいたします。 chuushajou ni tsuite oukagai shitai no desu ga.',
      english: 'Excuse me while you are busy. I would like to ask about the parking spot.',
    },
    likelyQuestions: [
      {
        id: 'car-size',
        question_ja: 'お車のサイズを教えていただけますか。',
        question_en: 'Could you tell me your car size?',
        answer: {
          japanese: '普通車です。',
          romaji: 'futsuusha です。',
          english: 'It is a standard car.',
        },
      },
    ],
    vocabulary: ['駐車場', ' 駐車場 ', '月額', ''],
  });
  const { ai, calls } = fake([prepJson]);
  const res = await preparePhoneCall(ai, {
    goal: 'Rent parking',
    details: 'Near Shinjuku',
  }, SAMPLE_SETUP);

  check('cleans opening romaji via cleanRomaji',
    res.opening.romaji === 'Oisogashii tokoro shitsurei itashimasu. Chuushajou ni tsuite oukagai shitai no desu ga.',
    res.opening.romaji);
  check('returns likelyQuestions with cleaned answer romaji',
    res.likelyQuestions.length === 1 &&
    res.likelyQuestions[0]?.id === 'car-size' &&
    res.likelyQuestions[0]?.question_ja === 'お車のサイズを教えていただけますか。' &&
    res.likelyQuestions[0]?.question_en === 'Could you tell me your car size?' &&
    res.likelyQuestions[0]?.answer.romaji === 'Futsuusha desu.',
    JSON.stringify(res.likelyQuestions));
  check('deduplicates and trims vocabulary',
    JSON.stringify(res.vocabulary) === JSON.stringify(['駐車場', '月額']),
    JSON.stringify(res.vocabulary));
  check('prompt sent to model isolates from interview terms',
    calls.length === 1 &&
    !calls[0]!.contents.includes('CANDIDATE PROFILE') &&
    !calls[0]!.contents.includes('御社') &&
    !calls[0]!.contents.includes('志望動機'),
    calls[0]?.contents);
}

console.log('\nreadDraftRequest phoneContext parsing');
{
  const phoneReq = readDraftRequest({
    intent: 'respond',
    turns: [],
    phoneContext: {
      kind: 'planned',
      goal: 'Rent parking',
      details: 'Near Shinjuku',
    },
  });
  check('preserves intent and phoneContext',
    phoneReq.intent === 'respond' &&
    phoneReq.phoneContext?.kind === 'planned' &&
    phoneReq.phoneContext?.goal === 'Rent parking' &&
    phoneReq.phoneContext?.details === 'Near Shinjuku',
    JSON.stringify(phoneReq));

  const bareReq = readDraftRequest({
    intent: 'ask',
    note: 'say hello',
    turns: [{ speaker: 'me', ja: 'こんにちは' }],
  });
  check('handles ask request without phoneContext',
    bareReq.intent === 'ask' && bareReq.note === 'say hello' && bareReq.phoneContext === undefined,
    JSON.stringify(bareReq));

  const parsedFence = parseJsonObject<{ ok: boolean }>('```json\n{"ok":true}\n```');
  check('parseJsonObject handles fenced JSON', parsedFence.ok === true);
}

console.log('\nliveConfig phone language lock and phoneLiveVocabulary');
{
  const phoneCfg = liveConfig('translate', { languageCodes: ['ja-JP'], vocabulary: ['午前'] });
  check('phone translate config locks languageCodes to ja-JP',
    JSON.stringify(phoneCfg.inputAudioTranscription?.languageCodes) === JSON.stringify(['ja-JP']),
    JSON.stringify(phoneCfg.inputAudioTranscription));
  check('phone translate config keeps customVocabulary',
    JSON.stringify(phoneCfg.inputAudioTranscription?.customVocabulary) === JSON.stringify(['午前']),
    JSON.stringify(phoneCfg.inputAudioTranscription));

  const interviewCfg = liveConfig('translate');
  check('default interview translate config keeps ja-JP and en-US',
    JSON.stringify(interviewCfg.inputAudioTranscription?.languageCodes) === JSON.stringify(['ja-JP', 'en-US']),
    JSON.stringify(interviewCfg.inputAudioTranscription));

  const emptyVocabSetup: PhoneSetup = {
    ...SAMPLE_SETUP,
    nameKatakana: 'ヤマダ　タロウ',
    addressJa: '〒150-0001 東京都渋谷区神南1-2-3, サンプルハイツ 101',
    vocabulary: [],
  };
  const liveVocab = phoneLiveVocabulary(emptyVocabSetup, ['駐車場', '150-0001']);
  check('places extra call terms ahead of auto-extracted and anchor terms',
    liveVocab[0] === '駐車場',
    JSON.stringify(liveVocab.slice(0, 6)));
  check('auto-extracts Japanese nameKatakana and addressJa tokens even when setup.vocabulary is empty',
    liveVocab.includes('ヤマダ') &&
    liveVocab.includes('タロウ') &&
    liveVocab.includes('東京都渋谷区神南1-2-3') &&
    liveVocab.includes('サンプルハイツ'),
    JSON.stringify(liveVocab));
  check('skips pure postal/ASCII-digit fragments when extracting address tokens',
    !liveVocab.includes('101') && !liveVocab.includes('〒150-0001'),
    JSON.stringify(liveVocab));
  check('seeds Japanese phone anchor phrases',
    liveVocab.includes('午前') && liveVocab.includes('お知らせします') && liveVocab.includes('もしもし'),
    JSON.stringify(liveVocab));
}

console.log(failures === 0 ? '\nall checks passed\n' : `\n${failures} CHECK(S) FAILED\n`);
process.exit(failures === 0 ? 0 : 1);
