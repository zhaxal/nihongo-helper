import { createStore } from '../lib/store';
import { QUIET_RMS } from '../lib/turns';

/**
 * Who is making sound, from the audio levels, in real time.
 *
 * The transcript trails speech by over a second, so anything that has to
 * react the moment the interviewer stops -- putting a filler on screen --
 * listens to the audio instead. Only changes are published, so subscribers
 * hear about a handful of transitions, not ten frames a second.
 */
export interface Activity {
  /** The interviewer side has been quiet long enough to be a pause, not a breath. */
  tabPaused: boolean;
  /** Sound on the interviewer side right now. */
  tabLoud: boolean;
  /** You spoke a moment ago: you are mid-answer. */
  meTalking: boolean;
}

/** Breaths between phrases run to about half a second; this is past them. */
export const PAUSE_MS = 900;
/** Bridges the gaps between words and phrases, so "loud" does not flicker. */
const LOUD_HOLD_MS = 600;
/** Bridges the gaps between your sentences. */
const TALK_HOLD_MS = 1500;

export const activity = createStore<Activity>({ tabPaused: false, tabLoud: false, meTalking: false });

const lastLoud = { tab: 0, mic: 0 };

export function noteLevel(which: 'tab' | 'mic', rms: number, now = Date.now()) {
  if (rms >= QUIET_RMS) lastLoud[which] = now;
  const cur = activity.get();
  const next: Activity = which === 'tab'
    ? { ...cur, tabLoud: now - lastLoud.tab < LOUD_HOLD_MS, tabPaused: now - lastLoud.tab >= PAUSE_MS }
    : { ...cur, meTalking: now - lastLoud.mic < TALK_HOLD_MS };
  if (next.tabLoud !== cur.tabLoud || next.tabPaused !== cur.tabPaused || next.meTalking !== cur.meTalking) {
    activity.set(next);
  }
}

/** A stopped source is silent, not paused mid-sentence. */
export function resetActivity(which: 'tab' | 'mic') {
  lastLoud[which] = 0;
  activity.set((a) => (which === 'tab' ? { ...a, tabLoud: false, tabPaused: false } : { ...a, meTalking: false }));
}
