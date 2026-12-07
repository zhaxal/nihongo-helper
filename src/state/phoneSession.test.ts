/**
 * Phone Call mode client-state checks. Run with: npx tsx src/state/phoneSession.test.ts
 */
import type { DraftEvent, PhonePrepResult, PhoneSetup, SessionFile } from '../../shared/types.ts';
import { openLiveSession } from '../lib/live.ts';
import { clearPlannedDraft, loadPhoneSetup, phoneSetup, plannedDraft, prepareCall, updatePlannedDraft } from './phoneSetup.ts';
import {
  appendText,
  currentFile,
  dismissPhoneKeyDetail,
  endTurn,
  hasUnsavedChanges,
  loadSession,
  mergePhoneKeyDetails,
  newSession,
  restoreRecent,
  saveSessionNow,
  session,
  startPhoneSession,
  updatePhoneSummary,
} from './session.ts';
import {
  callAudio,
  levels,
  resetSources,
  retryPhoneCaller,
  setSpeakerMuted,
  shouldGateCallerPcm,
  sources,
  startPhoneAudio,
  startSource,
  stopAll,
  toggleSpeakerMuted,
} from './sources.ts';
import { activity, noteLevel } from './activity.ts';
import { applyPhoneMetadata, drafting, isCompleteDraft, requestDraft } from './drafting.ts';

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}${cond ? '' : '  <- ' + detail}`);
  if (!cond) failures++;
}

console.log('\nstartPhoneSession pre-loads goal and opening line');
{
  const prep: PhonePrepResult = {
    opening: {
      japanese: 'すみません、月極駐車場についてお伺いしたいのですが。',
      romaji: 'Sumimasen, tsukigime chuushajou ni tsuite oukagai shitai no desu ga.',
      english: 'Excuse me, I would like to ask about monthly parking.',
    },
    likelyQuestions: [
      {
        id: 'car-size',
        question_ja: 'お車のサイズはお決まりですか。',
        question_en: 'Do you know your car size?',
        answer: {
          japanese: '普通車です。',
          romaji: 'Futsuusha desu.',
          english: 'It is a standard car.',
        },
      },
    ],
    vocabulary: ['月極駐車場', '普通車'],
  };

  startPhoneSession({ kind: 'planned', goal: 'Rent parking', details: 'Near station', prep });
  const s = session.get();
  check('sets phone goal on session', s.phone?.goal === 'Rent parking', s.phone?.goal);
  check('pre-loads prep.opening as drafts[0] done with Opening tag',
    s.drafts.length === 1
    && s.drafts[0]?.status === 'done'
    && s.drafts[0]?.prepared === 'Opening'
    && s.drafts[0]?.japanese === prep.opening.japanese
    && s.drafts[0]?.romaji === prep.opening.romaji,
    JSON.stringify(s.drafts[0]));

  startPhoneSession({ kind: 'unexpected', goal: '', details: '' });
  check('unexpected call starts with empty drafts',
    session.get().phone?.kind === 'unexpected'
    && session.get().drafts.length === 0);
}

console.log('\nphone summary & key details updates preserve turns');
{
  startPhoneSession({ kind: 'planned', goal: 'Rent parking', details: '' });
  appendText('interviewer', 'はい、山田駐車場でございます。', 'Yes, Yamada Parking.');
  const turn = endTurn('interviewer');
  const turnsBefore = session.get().turns;

  updatePhoneSummary('Parking office');
  mergePhoneKeyDetails([
    { category: 'price', label: 'Fee', value_en: '¥15,000', value_ja: '1万5000円' },
  ]);

  check('updates phone summary', session.get().phone?.summary === 'Parking office', session.get().phone?.summary);
  check('merges key detail',
    session.get().phone?.keyDetails.length === 1
    && session.get().phone?.keyDetails[0]?.value_en === '¥15,000',
    JSON.stringify(session.get().phone?.keyDetails));
  check('summary & detail updates leave turns untouched',
    !!turn && session.get().turns === turnsBefore && session.get().turns.length === 1);

  dismissPhoneKeyDetail(99);
  check('dismissing out-of-range index is a safe no-op', session.get().phone?.keyDetails.length === 1);

  dismissPhoneKeyDetail(0);
  check('dismissPhoneKeyDetail(0) removes the entry cleanly',
    session.get().phone?.keyDetails.length === 0 && session.get().turns === turnsBefore);
}

console.log('\nspeakerphone mute gating');
{
  check('gates PCM when speakerphone is muted', shouldGateCallerPcm('speakerphone', true) === true);
  check('does not gate PCM when speakerphone is unmuted', shouldGateCallerPcm('speakerphone', false) === false);
  check('does not gate PCM when capture is system', shouldGateCallerPcm('system', true) === false);

  setSpeakerMuted(false);
  toggleSpeakerMuted();
  check('toggleSpeakerMuted flips callAudio.speakerMuted', callAudio.get().speakerMuted === true);
  setSpeakerMuted(false);
  check('setSpeakerMuted(false) unmutes', callAudio.get().speakerMuted === false);
}

console.log('\napplyPhoneMetadata preserves facts even on is_question: false');
{
  startPhoneSession({ kind: 'unexpected', goal: '', details: '' });
  applyPhoneMetadata({
    call_summary: 'Delivery driver',
    key_details: [{ category: 'date', label: 'Window', value_en: '2-4pm', value_ja: '14時〜16時' }],
    is_question: false,
  });

  const phone = session.get().phone;
  check('persists call_summary when is_question is false',
    phone?.summary === 'Delivery driver',
    phone?.summary);
  check('persists key_details when is_question is false',
    phone?.keyDetails.length === 1 && phone.keyDetails[0]?.value_en === '2-4pm',
    JSON.stringify(phone?.keyDetails));
}

console.log('\nisCompleteDraft & IVR settlement');
{
  check('IVR draft with options and empty romaji is complete',
    isCompleteDraft({
      romaji: '',
      is_ivr: true,
      ivr_options: [{ key: '2', label_en: 'Refunds', label_ja: '返金' }],
    }) === true);
  check('empty non-IVR draft is incomplete',
    isCompleteDraft({ romaji: '', is_ivr: false, ivr_options: [] }) === false);
  check('IVR draft with zero options and empty romaji is incomplete',
    isCompleteDraft({ romaji: '', is_ivr: true, ivr_options: [] }) === false);
  check('normal draft with romaji is complete',
    isCompleteDraft({ romaji: 'Hai, onegai shimasu.', is_ivr: false, ivr_options: [] }) === true);

  const file: SessionFile = {
    id: '20261203-0100-ivr1',
    mode: 'phone',
    startedAt: 1000,
    updatedAt: 2000,
    turns: [],
    drafts: [
      {
        id: 'd1',
        at: 1500,
        intent: 'respond',
        status: 'streaming',
        understood: 'IVR menu',
        japanese: '',
        romaji: '',
        english: '',
        key_vocab: [],
        followup_risk: '',
        is_ivr: true,
        ivr_options: [{ key: '2', label_en: 'Refunds', label_ja: '返金' }],
      },
    ],
    phone: {
      kind: 'unexpected',
      goal: '',
      details: '',
      summary: 'Support IVR',
      keyDetails: [],
    },
  };
  loadSession(file);
  check('loadSession preserves phone meta and settles streaming IVR draft to done',
    session.get().phone?.summary === 'Support IVR'
    && session.get().drafts[0]?.status === 'done');
  check('currentFile exports mode phone and phone metadata',
    currentFile().mode === 'phone' && currentFile().phone?.summary === 'Support IVR');
}

console.log('\nwire integration (requestDraft, openLiveSession, phoneSetup, restoreRecent)');
{
  const origFetch = globalThis.fetch;
  const ndjsonResponse = (events: DraftEvent[]) => {
    const payload = events.map((e) => `${JSON.stringify(e)}\n`).join('');
    const stream = new ReadableStream({
      start(ctl) {
        ctl.enqueue(new TextEncoder().encode(payload));
        ctl.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  };

  try {
    // 1. phoneSetup + prepareCall
    const savedSetup: PhoneSetup = {
      name: 'Alex',
      nameKatakana: 'アレックス',
      phone: '080-0000-0000',
      postalCode: '150-0001',
      addressJa: '渋谷区',
      addressRomaji: 'Shibuya-ku',
      dob: '1995-01-01',
      email: 'alex@example.com',
      notes: '',
      vocabulary: ['月極駐車場'],
    };
    const prepResp: PhonePrepResult = {
      opening: { japanese: 'すみません', romaji: 'Sumimasen', english: 'Excuse me' },
      likelyQuestions: [
        {
          id: 'name',
          question_ja: 'お名前をお願いします。',
          question_en: 'Your name please.',
          answer: { japanese: 'アレックスです。', romaji: 'Arekkusu desu.', english: 'It is Alex.' },
        },
      ],
      vocabulary: ['アレックス'],
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/phone/setup') {
        return new Response(JSON.stringify(savedSetup), { status: 200 });
      }
      if (url === '/api/phone/prepare') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { goal?: string };
        if (body.goal === 'Book parking') {
          return new Response(JSON.stringify(prepResp), { status: 200 });
        }
      }
      return new Response(JSON.stringify({ error: 'unexpected ' + url }), { status: 500 });
    }) as typeof fetch;

    await loadPhoneSetup();
    const prep = await prepareCall({ goal: 'Book parking', details: 'Standard car' });
    check('loadPhoneSetup populates phoneSetup store',
      phoneSetup.get().loaded && phoneSetup.get().data.name === 'Alex');
    check('prepareCall returns PhonePrepResult',
      prep.opening.romaji === 'Sumimasen' && prep.likelyQuestions.length === 1);

    // 2. openLiveSession passes vocabulary to /api/token
    let tokenBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/token') {
        tokenBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      }
      return new Response(JSON.stringify({ error: 'probe' }), { status: 400 });
    }) as typeof fetch;
    try {
      await openLiveSession(
        'translate',
        { onText() {}, onInterim() {}, onUtteranceEnd() {}, onStatus() {} },
        { vocabulary: ['月極駐車場', 'アレックス'] },
      );
    } catch {
      // Expected probe abort
    }
    check('openLiveSession passes vocabulary to /api/token',
      tokenBody?.kind === 'translate'
      && Array.isArray(tokenBody?.vocabulary)
      && (tokenBody.vocabulary as string[]).includes('月極駐車場'),
      JSON.stringify(tokenBody));

    // 3. requestDraft: phoneContext + non-question metadata + sequential IVR drafts
    startPhoneSession({ kind: 'planned', goal: 'Book parking', details: 'Standard car', prep });
    appendText('interviewer', '月額は1万5000円です。', 'Monthly fee is 15,000 yen.');
    endTurn('interviewer');

    let capturedDraftReq: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedDraftReq = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return ndjsonResponse([
        { type: 'start', model: 'm1', fellBack: false },
        {
          type: 'partial',
          draft: {
            call_summary: 'Parking office pricing',
            key_details: [{ category: 'price', label: 'Monthly fee', value_en: '¥15,000', value_ja: '1万5000円' }],
            is_ivr: false,
            ivr_options: [],
            is_question: false,
          },
        },
      ]);
    }) as typeof fetch;

    await requestDraft({ intent: 'respond', manual: true });
    const ctx = capturedDraftReq?.phoneContext as Record<string, unknown> | undefined;
    check('requestDraft sends prepared questions in phoneContext',
      ctx?.goal === 'Book parking'
      && Array.isArray(ctx?.prepared)
      && (ctx.prepared as unknown[]).length === 1,
      JSON.stringify(capturedDraftReq));
    check('requestDraft saves summary and key_details even when is_question is false',
      session.get().phone?.summary === 'Parking office pricing'
      && session.get().phone?.keyDetails[0]?.value_en === '¥15,000'
      && session.get().drafts.length === 1
      && drafting.get().pending === null,
      JSON.stringify(session.get().phone));

    // Sequential IVR menus must both be added (empty romaji must not collide)
    let ivrCall = 0;
    globalThis.fetch = (async () => {
      ivrCall++;
      return ndjsonResponse([
        { type: 'start', model: 'm1', fellBack: false },
        {
          type: 'final',
          draft: {
            call_summary: 'Parking office IVR',
            key_details: [],
            is_ivr: true,
            ivr_options: [{ key: String(ivrCall), label_en: `Option ${ivrCall}`, label_ja: `選択肢${ivrCall}` }],
            is_question: true,
            understood: `Menu ${ivrCall}`,
            prepared_id: '',
            japanese: '',
            romaji: '',
            english: '',
            key_vocab: [],
            followup_risk: '',
          },
        },
      ]);
    }) as typeof fetch;

    await requestDraft({ intent: 'respond', manual: true });
    await requestDraft({ intent: 'respond', manual: true });
    check('sequential IVR drafts with empty romaji are both kept in session.drafts',
      session.get().drafts.length === 3
      && session.get().drafts[1]?.is_ivr === true
      && session.get().drafts[1]?.ivr_options?.[0]?.key === '1'
      && session.get().drafts[2]?.is_ivr === true
      && session.get().drafts[2]?.ivr_options?.[0]?.key === '2',
      JSON.stringify(session.get().drafts.map((d) => ({ is_ivr: d.is_ivr, ivr: d.ivr_options }))));

    // 4. restoreRecent queries /api/sessions
    newSession();
    let sessionsQuery = '';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      sessionsQuery = String(input);
      return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
    }) as typeof fetch;
    await restoreRecent();
    check('restoreRecent fetches /api/sessions',
      sessionsQuery === '/api/sessions',
      sessionsQuery);

    // 5. startPhoneSession with prep.opening marks session unsaved and persists via saveSessionNow
    let putUrl = '';
    let putBody: SessionFile | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      putUrl = String(input);
      putBody = JSON.parse(String(init?.body ?? '{}')) as SessionFile;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    startPhoneSession({ kind: 'planned', goal: 'Rent parking', details: '', prep });
    check('startPhoneSession with prep.opening starts with unsaved changes',
      hasUnsavedChanges() === true);
    await saveSessionNow();
    check('saveSessionNow sends PUT /api/sessions/<id> with Opening draft',
      putUrl === `/api/sessions/${session.get().id}`
      && putBody?.mode === 'phone'
      && putBody?.drafts[0]?.prepared === 'Opening'
      && hasUnsavedChanges() === false,
      putUrl);

    startPhoneSession({ kind: 'unexpected', goal: '', details: '' });
    check('empty unexpected call has no unsaved changes until turns or drafts arrive',
      hasUnsavedChanges() === false);

    // 6. restoreRecent does not overwrite session started while file fetch is in flight
    newSession();
    let fileRequestStarted!: () => void;
    const fileRequested = new Promise<void>((r) => { fileRequestStarted = r; });
    let resolveFile!: (res: Response) => void;
    const pendingFile = new Promise<Response>((r) => { resolveFile = r; });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/sessions') {
        return new Response(JSON.stringify({
          sessions: [{
            id: '20261203-0001-old1',
            mode: 'phone',
            startedAt: 1000,
            updatedAt: Date.now() - 1000,
            turns: 1,
            drafts: 0,
            title: 'Old call',
          }],
        }), { status: 200 });
      }
      if (url === '/api/sessions/20261203-0001-old1') {
        fileRequestStarted();
        return pendingFile;
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const restoring = restoreRecent();
    await fileRequested;
    startPhoneSession({ kind: 'unexpected', goal: 'Urgent call', details: '' });
    const activePhoneId = session.get().id;
    resolveFile(new Response(JSON.stringify({
      id: '20261203-0001-old1',
      mode: 'phone',
      startedAt: 1000,
      updatedAt: Date.now() - 1000,
      turns: [{ id: 't1', speaker: 'interviewer', ja: 'テスト', at: 1000 }],
      drafts: [],
    }), { status: 200 }));
    await restoring;
    check('restoreRecent does not overwrite phone session started while file fetch was in flight',
      session.get().id === activePhoneId
      && session.get().phone?.goal === 'Urgent call',
      `${session.get().id}`);

    // 7. Fix 2: startPhoneAudio stops previous tab capture when switching between speakerphone and system
    const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
      let micTrackStopped = false;
      let resolveMic!: (stream: MediaStream) => void;
      const micPromise = new Promise<MediaStream>((r) => { resolveMic = r; });
      const fakeMicTrack = { stop: () => { micTrackStopped = true; }, addEventListener() {} };
      const fakeMicStream = {
        getVideoTracks: () => [],
        getAudioTracks: () => [fakeMicTrack],
        getTracks: () => [fakeMicTrack],
        removeTrack: () => {},
      } as unknown as MediaStream;

      let displayCalls = 0;
      const fakeDisplayTrack = { stop: () => {}, addEventListener() {} };
      const fakeDisplayStream = {
        getVideoTracks: () => [],
        getAudioTracks: () => [fakeDisplayTrack],
        getTracks: () => [fakeDisplayTrack],
        removeTrack: () => {},
      } as unknown as MediaStream;

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          mediaDevices: {
            getUserMedia: () => micPromise,
            getDisplayMedia: async () => {
              displayCalls++;
              return fakeDisplayStream;
            },
          },
        },
      });
      globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'probe' }), { status: 400 })) as typeof fetch;

      const p1 = startPhoneAudio('speakerphone');
      const p2 = startPhoneAudio('system+mic');
      resolveMic(fakeMicStream);
      await Promise.all([p1, p2]);
      check('switching from speakerphone to system+mic stops old capture and switches to system audio',
        displayCalls === 1 && callAudio.get().capture === 'system' && micTrackStopped,
        `displayCalls=${displayCalls}, capture=${callAudio.get().capture}, micStopped=${micTrackStopped}`);
    } finally {
      stopAll();
      if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
      else delete (globalThis as Record<string, unknown>).navigator;
    }

  } finally {
    globalThis.fetch = origFetch;
  }
}

console.log('\nplannedDraft persistence and clearing');
{
  const prep: PhonePrepResult = {
    opening: { japanese: 'もしもし', romaji: 'Moshimoshi', english: 'Hello' },
    likelyQuestions: [],
    vocabulary: ['診察券'],
  };
  clearPlannedDraft();
  check('clearPlannedDraft initializes empty draft',
    plannedDraft.get().goal === '' && plannedDraft.get().details === '' && plannedDraft.get().prep === null);

  updatePlannedDraft({ goal: 'Reschedule clinic' });
  updatePlannedDraft({ details: 'Friday afternoon', prep });
  check('updatePlannedDraft merges goal, details, and prep',
    plannedDraft.get().goal === 'Reschedule clinic'
    && plannedDraft.get().details === 'Friday afternoon'
    && plannedDraft.get().prep === prep);

  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    updatePlannedDraft({ goal: 'Reschedule clinic', details: 'Friday afternoon', prep });

    const cancelErr = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { mediaDevices: { getDisplayMedia: async () => { throw cancelErr; } } },
    });
    await startPhoneAudio('system+mic');
    check('cancelling getDisplayMedia keeps plannedDraft intact',
      sources.get().tab.status === 'idle'
      && plannedDraft.get().goal === 'Reschedule clinic'
      && plannedDraft.get().details === 'Friday afternoon'
      && plannedDraft.get().prep === prep,
      JSON.stringify({ tab: sources.get().tab, draft: plannedDraft.get() }));

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { mediaDevices: { getDisplayMedia: async () => { throw new Error('No system audio came through.'); } } },
    });
    await startPhoneAudio('system+mic');
    check('screen-share error keeps plannedDraft intact',
      sources.get().tab.status === 'error'
      && plannedDraft.get().goal === 'Reschedule clinic'
      && plannedDraft.get().details === 'Friday afternoon'
      && plannedDraft.get().prep === prep,
      JSON.stringify({ tab: sources.get().tab, draft: plannedDraft.get() }));
  } finally {
    resetSources();
    clearPlannedDraft();
    if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
    else delete (globalThis as Record<string, unknown>).navigator;
  }
}

console.log('\nresetSources state cleanup');
{
  noteLevel('tab', 0.2, Date.now());
  levels.set({ tab: 0.4, mic: 0.3 });
  callAudio.set({ capture: 'speakerphone', speakerMuted: true });
  sources.set({
    tab: { status: 'error', detail: 'Share failed' },
    mic: { status: 'error', detail: 'Mic blocked' },
  });

  resetSources();
  check('resetSources clears error statuses, levels, activity, and callAudio',
    sources.get().tab.status === 'idle'
    && sources.get().tab.detail === undefined
    && sources.get().mic.status === 'idle'
    && sources.get().mic.detail === undefined
    && callAudio.get().capture === 'system'
    && callAudio.get().speakerMuted === false
    && levels.get().tab === 0
    && levels.get().mic === 0
    && !activity.get().tabLoud
    && !activity.get().tabPaused
    && !activity.get().meTalking,
    JSON.stringify({ sources: sources.get(), callAudio: callAudio.get(), levels: levels.get(), activity: activity.get() }));
}

console.log('\nretryPhoneCaller preserves active mic');
{
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const fakeMicTrack = { stop: () => {}, addEventListener() {} };
  const fakeMicStream = {
    getVideoTracks: () => [],
    getAudioTracks: () => [fakeMicTrack],
    getTracks: () => [fakeMicTrack],
    removeTrack: () => {},
  } as unknown as MediaStream;
  let resolveMic!: (stream: MediaStream) => void;
  const micPromise = new Promise<MediaStream>((r) => { resolveMic = r; });

  try {
    let micCalls = 0;
    let displayCalls = 0;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: () => {
            micCalls++;
            return micPromise;
          },
          getDisplayMedia: async () => {
            displayCalls++;
            throw new Error('Retry share failed');
          },
        },
      },
    });

    // Active connecting mic with system capture: retryPhoneCaller must not stop mic
    const micStart = startSource('mic');
    callAudio.set({ capture: 'system', speakerMuted: false });
    sources.set((s) => ({ ...s, tab: { status: 'error', detail: 'No audio' } }));

    await retryPhoneCaller();
    check('retryPhoneCaller keeps connecting mic active while retrying system tab',
      displayCalls === 1
      && micCalls === 1
      && sources.get().mic.status === 'connecting'
      && callAudio.get().capture === 'system',
      JSON.stringify({ displayCalls, micCalls, mic: sources.get().mic, callAudio: callAudio.get() }));

    resetSources();
    resolveMic(fakeMicStream);
    await micStart;

    // Live mic stays live on retryPhoneCaller
    displayCalls = 0;
    micCalls = 0;
    callAudio.set({ capture: 'system', speakerMuted: false });
    sources.set({
      tab: { status: 'error', detail: 'Dropped' },
      mic: { status: 'live', since: 4242 },
    });
    await retryPhoneCaller();
    check('retryPhoneCaller leaves live mic untouched',
      displayCalls === 1
      && micCalls === 0
      && sources.get().mic.status === 'live'
      && sources.get().mic.since === 4242,
      JSON.stringify({ displayCalls, micCalls, mic: sources.get().mic }));

    // Speakerphone retry uses speakerphone capture
    displayCalls = 0;
    micCalls = 0;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => {
            micCalls++;
            throw new Error('Mic denied');
          },
          getDisplayMedia: async () => {
            displayCalls++;
            return fakeMicStream;
          },
        },
      },
    });
    callAudio.set({ capture: 'speakerphone', speakerMuted: false });
    sources.set({ tab: { status: 'error', detail: 'Mic denied' }, mic: { status: 'idle' } });
    await retryPhoneCaller();
    check('retryPhoneCaller preserves speakerphone capture selection',
      micCalls === 1 && displayCalls === 0 && callAudio.get().capture === 'speakerphone',
      JSON.stringify({ micCalls, displayCalls, callAudio: callAudio.get() }));
  } finally {
    resetSources();
    if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
    else delete (globalThis as Record<string, unknown>).navigator;
  }
}

console.log(failures ? `\n${failures} check(s) failed\n` : '\nall checks passed\n');
process.exit(failures ? 1 : 0);
