/**
 * Persistence checks for personal phone info and mode-aware session storage.
 *
 * Run with:  npx tsx server/store.test.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionFile } from '../shared/types.js';
import {
  EMPTY_PHONE_SETUP,
  cleanPhoneMeta,
  deleteSession,
  listSessions,
  readPhoneSetup,
  readSession,
  writePhoneSetup,
  writeSession,
} from './store.js';

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}${cond ? '' : '  <- ' + detail}`);
  if (!cond) failures++;
}

const dir = mkdtempSync(join(tmpdir(), 'nihongo-store-'));

try {
  console.log('\nphone setup defaults and atomic persistence');
  {
    const initial = readPhoneSetup(dir);
    check('returns EMPTY_PHONE_SETUP when phone-setup.json is absent',
      JSON.stringify(initial) === JSON.stringify(EMPTY_PHONE_SETUP),
      JSON.stringify(initial));

    const saved = writePhoneSetup({
      name: 'Taro',
      phone: '080-1234-5678',
      vocabulary: ['渋谷', ' 渋谷 ', ''],
    }, dir);

    check('persists name and phone', saved.name === 'Taro' && saved.phone === '080-1234-5678', JSON.stringify(saved));
    check('deduplicates and trims vocabulary',
      saved.vocabulary.length === 1 && saved.vocabulary[0] === '渋谷',
      JSON.stringify(saved.vocabulary));
    check('writes phone-setup.json on disk', existsSync(join(dir, 'phone-setup.json')));
    check('leaves no leftover tmp files', !readdirSync(dir).some((n) => n.endsWith('.tmp')));

    const partial = writePhoneSetup({ email: 'taro@example.com' }, dir);
    check('partial update preserves existing fields',
      partial.name === 'Taro' && partial.phone === '080-1234-5678' && partial.email === 'taro@example.com',
      JSON.stringify(partial));

    const reloaded = readPhoneSetup(dir);
    check('readPhoneSetup reloads persisted values',
      reloaded.name === 'Taro' && reloaded.email === 'taro@example.com' && reloaded.vocabulary[0] === '渋谷',
      JSON.stringify(reloaded));
  }

  console.log('\nnon-phone session filtering');
  {
    const sessionsDir = join(dir, 'sessions');
    mkdirSync(sessionsDir, { recursive: true });
    const legacy = {
      id: '20260924-0119-qs4l',
      startedAt: 1000,
      updatedAt: 2000,
      turns: [
        {
          id: 't1',
          speaker: 'interviewer',
          ja: '自己紹介をお願いします。',
          en: 'Please introduce yourself.',
          at: 1500,
        },
      ],
      drafts: [],
    };
    writeFileSync(join(sessionsDir, `${legacy.id}.json`), JSON.stringify(legacy), 'utf8');

    const loaded = readSession(legacy.id, dir);
    check('readSession ignores non-phone session', loaded === undefined, JSON.stringify(loaded));

    const phoneList = listSessions(dir);
    check('legacy non-phone session is excluded from listSessions', phoneList.length === 0, JSON.stringify(phoneList));
  }

  console.log('\nphone session title priority and metadata preservation');
  {
    const withSummary: SessionFile = {
      id: '20261203-0100-ph01',
      mode: 'phone',
      startedAt: 1000,
      updatedAt: 5000,
      turns: [
        { id: 't1', speaker: 'interviewer', ja: 'お電話ありがとうございます。東京ガスでございます。', en: 'Thank you for calling Tokyo Gas.', at: 1100 },
      ],
      drafts: [],
      phone: {
        kind: 'planned',
        goal: 'Start gas service',
        details: 'Moving into Shibuya apartment',
        summary: 'Tokyo Gas activation scheduled',
        keyDetails: [
          { category: 'date', label: 'Visit date', value_en: 'Dec 10, 10:00-12:00', value_ja: '12月10日 10時〜12時' },
        ],
      },
    };

    const withGoalOnly: SessionFile = {
      id: '20261203-0200-ph02',
      mode: 'phone',
      startedAt: 2000,
      updatedAt: 4000,
      turns: [
        { id: 't1', speaker: 'interviewer', ja: 'どのようなご用件でしょうか。', en: 'How may I help you?', at: 2100 },
      ],
      drafts: [],
      phone: {
        kind: 'planned',
        goal: 'Reschedule dentist appointment',
        details: '',
        summary: '   ',
        keyDetails: [],
      },
    };

    const withTurnFallback: SessionFile = {
      id: '20261203-0300-ph03',
      mode: 'phone',
      startedAt: 3000,
      updatedAt: 3000,
      turns: [
        { id: 't0', speaker: 'interviewer', ja: 'はい。', en: 'Yes.', at: 3050 },
        { id: 't1', speaker: 'interviewer', ja: 'ヤマト運輸の再配達についてご連絡いたしました。', en: 'Calling about Yamato redelivery.', at: 3100 },
      ],
      drafts: [],
      phone: {
        kind: 'unexpected',
        goal: '',
        details: '',
        summary: '',
        keyDetails: [],
      },
    };

    writeSession(withSummary, dir);
    writeSession(withGoalOnly, dir);
    writeSession(withTurnFallback, dir);

    const phoneList = listSessions(dir);
    check('phone list includes all 3 phone sessions sorted by updatedAt desc',
      phoneList.length === 3 && phoneList[0]?.id === '20261203-0100-ph01' && phoneList[2]?.id === '20261203-0300-ph03',
      JSON.stringify(phoneList));
    check('title priority 1: uses phone.summary first',
      phoneList[0]?.title === 'Tokyo Gas activation scheduled' && phoneList[0]?.mode === 'phone',
      JSON.stringify(phoneList[0]));
    check('title priority 2: falls back to phone.goal',
      phoneList[1]?.title === 'Reschedule dentist appointment',
      JSON.stringify(phoneList[1]));
    check('title priority 3: falls back to first substantive caller turn',
      phoneList[2]?.title === 'Calling about Yamato redelivery.',
      JSON.stringify(phoneList[2]));

    const loadedPhone = readSession('20261203-0100-ph01', dir);
    check('readSession preserves mode phone and keyDetails',
      loadedPhone?.mode === 'phone' &&
      loadedPhone.phone?.keyDetails.length === 1 &&
      loadedPhone.phone.keyDetails[0]?.value_en === 'Dec 10, 10:00-12:00',
      JSON.stringify(loadedPhone));

    deleteSession('20261203-0300-ph03', dir);
    check('deleteSession removes session from disk', readSession('20261203-0300-ph03', dir) === undefined);
  }

  console.log('\nmode isolation');
  {
    const setupPath = join(dir, 'setup.json');
    const profilePath = join(dir, 'profile.md');
    const setupRaw = JSON.stringify({ job: 'Senior QA Engineer', vocabulary: ['Selenium'] });
    const profileRaw = '# Candidate Profile\nQA lead in Tokyo.';
    writeFileSync(setupPath, setupRaw, 'utf8');
    writeFileSync(profilePath, profileRaw, 'utf8');

    const phone = readPhoneSetup(dir);
    check('readPhoneSetup ignores setup.json vocabulary and fields',
      !phone.vocabulary.includes('Selenium') && phone.notes === '',
      JSON.stringify(phone));

    writePhoneSetup({ name: 'Isolated User', notes: 'Building B 302', vocabulary: ['渋谷区'] }, dir);
    check('writePhoneSetup does not modify setup.json', readFileSync(setupPath, 'utf8') === setupRaw);
    check('writePhoneSetup does not modify profile.md', readFileSync(profilePath, 'utf8') === profileRaw);
  }

  console.log('\nsanitizing corrupt or non-phone s.phone metadata');
  {
    const sessionsDir = join(dir, 'sessions');
    mkdirSync(sessionsDir, { recursive: true });

    writeFileSync(join(sessionsDir, '20261203-0400-bad1.json'), JSON.stringify({
      id: '20261203-0400-bad1',
      mode: 'phone',
      startedAt: 4000,
      updatedAt: 4100,
      turns: [{ id: 't1', speaker: 'interviewer', ja: 'お電話ありがとうございます。東京電力です。', en: 'Thank you for calling TEPCO.', at: 4050 }],
      drafts: [],
      phone: ['not', 'an', 'object'],
    }), 'utf8');

    writeFileSync(join(sessionsDir, '20261203-0400-bad2.json'), JSON.stringify({
      id: '20261203-0400-bad2',
      mode: 'phone',
      startedAt: 4200,
      updatedAt: 4300,
      turns: [{ id: 't1', speaker: 'interviewer', ja: '予約の確認でお電話いたしました。', en: 'Calling to confirm your reservation.', at: 4250 }],
      drafts: [],
      phone: 'corrupted-string',
    }), 'utf8');

    writeFileSync(join(sessionsDir, '20261203-0400-bad3.json'), JSON.stringify({
      id: '20261203-0400-bad3',
      mode: 'phone',
      startedAt: 4400,
      updatedAt: 4500,
      turns: [{ id: 't1', speaker: 'interviewer', ja: 'どのようなご用件でしょうか。', en: 'How may I help you?', at: 4450 }],
      drafts: [],
      phone: {
        kind: 'planned',
        summary: 12345,
        goal: { nested: true },
        details: ['bad'],
        keyDetails: ['bad-item', null, ['nested-array'], { category: 'price', label: 99, value_en: '¥500', value_ja: null }],
        prep: ['not-an-object'],
      },
    }), 'utf8');

    writeFileSync(join(sessionsDir, '20261203-0400-bad4.json'), JSON.stringify({
      id: '20261203-0400-bad4',
      mode: 'interview',
      startedAt: 4600,
      updatedAt: 4700,
      turns: [{ id: 't1', speaker: 'interviewer', ja: '志望動機を教えてください。', en: 'Why do you want to join?', at: 4650 }],
      drafts: [],
      phone: {
        kind: 'planned',
        goal: 'Should be stripped',
        details: '',
        summary: 'Should be stripped',
        keyDetails: [],
      },
    }), 'utf8');

    check('cleanPhoneMeta rejects arrays and primitives',
      cleanPhoneMeta(['bad']) === undefined && cleanPhoneMeta('bad') === undefined && cleanPhoneMeta(null) === undefined);

    const bad1 = readSession('20261203-0400-bad1', dir);
    check('readSession omits array phone field',
      !!bad1 && bad1.phone === undefined && !('phone' in bad1),
      JSON.stringify(bad1));

    const bad2 = readSession('20261203-0400-bad2', dir);
    check('readSession omits primitive phone field',
      !!bad2 && bad2.phone === undefined && !('phone' in bad2),
      JSON.stringify(bad2));

    const bad3 = readSession('20261203-0400-bad3', dir);
    check('readSession sanitizes non-string phone fields and drops array prep',
      !!bad3
      && bad3.phone?.summary === ''
      && bad3.phone?.goal === ''
      && bad3.phone?.details === ''
      && bad3.phone?.prep === undefined
      && bad3.phone?.keyDetails.length === 1
      && bad3.phone?.keyDetails[0]?.label === ''
      && bad3.phone?.keyDetails[0]?.value_en === '¥500',
      JSON.stringify(bad3));

    const bad4 = readSession('20261203-0400-bad4', dir);
    check('readSession ignores non-phone sessions even with stray phone field',
      bad4 === undefined,
      JSON.stringify(bad4));

    const listedPhone = listSessions(dir);
    check('listSessions survives corrupt s.phone fields and falls back to caller turn',
      listedPhone.find((s) => s.id === '20261203-0400-bad1')?.title === 'Thank you for calling TEPCO.'
      && listedPhone.find((s) => s.id === '20261203-0400-bad2')?.title === 'Calling to confirm your reservation.'
      && listedPhone.find((s) => s.id === '20261203-0400-bad3')?.title === 'How may I help you?'
      && !listedPhone.some((s) => s.id === '20261203-0400-bad4'),
      JSON.stringify(listedPhone));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nall checks passed\n' : `\n${failures} CHECK(S) FAILED\n`);
process.exit(failures === 0 ? 0 : 1);
