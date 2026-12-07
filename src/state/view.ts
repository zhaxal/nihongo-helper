import { useStore } from '../lib/store';
import { drafting } from './drafting';
import { session } from './session';
import { sources } from './sources';

const ACTIVE = new Set(['connecting', 'live', 'reconnecting']);

export function useAnySourceActive(): boolean {
  return useStore(sources, (s) => ACTIVE.has(s.tab.status) || ACTIVE.has(s.mic.status));
}

/** Nothing heard, nothing running: the interview has not started. */
export function useShowStart(): boolean {
  const empty = useStore(session, (s) =>
    !s.turns.length && !s.drafts.length && !s.live.interviewer.ja && !s.live.me.ja && !s.live.me.interim);
  const idleDrafting = useStore(drafting, (d) => !d.pending && !d.phrase);
  const active = useAnySourceActive();
  return empty && idleDrafting && !active;
}
