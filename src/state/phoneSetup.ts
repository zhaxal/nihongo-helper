import type { PhonePrepResult, PhoneSetup } from '../../shared/types';
import { api } from '../lib/api';
import { createStore } from '../lib/store';

export interface PhoneSetupState {
  loaded: boolean;
  data: PhoneSetup;
  save: 'idle' | 'saving' | 'saved' | 'error';
  saveError?: string;
}

export interface PlannedCallDraft {
  goal: string;
  details: string;
  prep: PhonePrepResult | null;
}

const EMPTY_PLANNED_DRAFT: PlannedCallDraft = {
  goal: '',
  details: '',
  prep: null,
};

/** Preserves Planned Call inputs across screen-share cancellations or errors until capture goes live. */
export const plannedDraft = createStore<PlannedCallDraft>({ ...EMPTY_PLANNED_DRAFT });

export function updatePlannedDraft(patch: Partial<PlannedCallDraft>): void {
  plannedDraft.set((d) => ({ ...d, ...patch }));
}

export function clearPlannedDraft(): void {
  plannedDraft.set({ ...EMPTY_PLANNED_DRAFT });
}

const EMPTY_PHONE_SETUP: PhoneSetup = {
  name: '',
  nameKatakana: '',
  phone: '',
  postalCode: '',
  addressJa: '',
  addressRomaji: '',
  dob: '',
  email: '',
  notes: '',
  vocabulary: [],
};

export const phoneSetup = createStore<PhoneSetupState>({
  loaded: false,
  data: EMPTY_PHONE_SETUP,
  save: 'idle',
});

/** Loads saved personal info and phone-mode vocabulary from the local server. */
export async function loadPhoneSetup(): Promise<void> {
  try {
    const data = await api<PhoneSetup>('/api/phone/setup');
    phoneSetup.set((s) => ({
      ...s,
      loaded: true,
      data,
      ...(s.save === 'error' ? { save: 'idle' as const, saveError: undefined } : {}),
    }));
  } catch (err) {
    phoneSetup.set((s) => ({ ...s, loaded: true, save: 'error', saveError: (err as Error).message }));
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
let queued: Partial<PhoneSetup> = {};

/**
 * Edits apply at once and save a moment after typing pauses, so closing the
 * drawer never loses personal details.
 */
export function updatePhoneSetup(patch: Partial<PhoneSetup>): void {
  phoneSetup.set((s) => ({ ...s, data: { ...s.data, ...patch }, save: 'saving' }));
  queued = { ...queued, ...patch };
  clearTimeout(timer);
  timer = setTimeout(() => void flush(), 700);
}

async function flush(): Promise<void> {
  const body = queued;
  queued = {};
  try {
    await api<PhoneSetup>('/api/phone/setup', { method: 'PUT', body });
    if (!Object.keys(queued).length) {
      phoneSetup.set((s) => ({ ...s, save: 'saved', saveError: undefined }));
    }
  } catch (err) {
    queued = { ...body, ...queued };
    phoneSetup.set((s) => ({ ...s, save: 'error', saveError: (err as Error).message }));
  }
}

/** Generates a Japanese opening line, likely questions, and ASR vocabulary for a planned call. */
export async function prepareCall(input: { goal: string; details: string }): Promise<PhonePrepResult> {
  // Ensure the server sees unsaved personal info currently on screen.
  clearTimeout(timer);
  if (Object.keys(queued).length) await flush();
  return api<PhonePrepResult>('/api/phone/prepare', { method: 'POST', body: input });
}
