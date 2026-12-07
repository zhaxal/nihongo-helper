import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Speaker, Turn } from '../../shared/types';
import { cleanJaText } from '../../shared/romaji';
import { useStore } from '../lib/store';
import { requestDraft } from '../state/drafting';
import { session, type LiveText } from '../state/session';
import { Icon } from './Icon';

const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function Transcript() {
  const turns = useStore(session, (s) => s.turns);
  const live = useStore(session, (s) => s.live);
  const scroller = useRef<HTMLDivElement>(null);
  // Follows new speech only while you are already at the bottom: scrolling
  // up to re-read something must not be yanked back by the next word.
  const [pinned, setPinned] = useState(true);
  const pinnedRef = useRef(pinned);

  useLayoutEffect(() => {
    pinnedRef.current = pinned;
    const el = scroller.current;
    if (el && pinned) el.scrollTop = el.scrollHeight;
  }, [turns, live, pinned]);

  // The pane also changes size without new speech -- a long answer above it,
  // a resized window -- and following the bottom must survive that too.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const keep = new ResizeObserver(() => {
      if (pinnedRef.current) el.scrollTop = el.scrollHeight;
    });
    keep.observe(el);
    return () => keep.disconnect();
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (el) setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  };

  const jump = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    setPinned(true);
  };

  const heard = turns.length > 0 || !!(live.interviewer.ja || live.me.ja || live.me.interim);

  return (
    <div className="transcript-wrap">
      <div className="transcript" ref={scroller} onScroll={onScroll}>
        <div className="transcript__inner">
          {!heard && (
            <p className="transcript__empty">
              Nothing heard yet. What the caller says appears here, in Japanese and English.
            </p>
          )}
          {turns.map((t) => <TurnRow key={t.id} turn={t} />)}
          <LiveRow speaker="interviewer" text={live.interviewer} />
          <LiveRow speaker="me" text={live.me} />
        </div>
      </div>
      {!pinned && (
        <button className="jump" onClick={jump}>
          <Icon name="down" size={14} />Latest
        </button>
      )}
    </div>
  );
}

function TurnRow({ turn }: { turn: Turn }) {
  const isMe = turn.speaker === 'me';
  return (
    <div className={`turn turn--${turn.speaker}`}>
      <div className="turn__meta">
        <span className={`turn__speaker ${isMe ? 'turn__speaker--me' : ''}`}>
          {isMe ? 'You' : 'Caller'}
        </span>
        <span className="turn__meta-right">
          {!isMe && (
            <button
              className="turn__action"
              onClick={() => void requestDraft({ intent: 'respond', uptoTurnId: turn.id, manual: true })}
              title="Draft a reply to this"
            >
              Answer this
            </button>
          )}
          <time className="turn__time" dateTime={new Date(turn.at).toISOString()}>
            {time(turn.at)}
          </time>
        </span>
      </div>
      <div className="turn__ja" lang="ja">{cleanJaText(turn.ja)}</div>
      {turn.en && <div className="turn__en">{turn.en}</div>}
    </div>
  );
}

function LiveRow({ speaker, text }: { speaker: Speaker; text: LiveText }) {
  const ja = cleanJaText((text.ja + (text.interim ? ` ${text.interim}` : '')).trim());
  const en = text.en.trim();
  if (!ja && !en) return null;
  const isMe = speaker === 'me';
  return (
    <div className={`turn turn--${speaker} turn--live`}>
      <div className="turn__meta">
        <span className={`turn__speaker ${isMe ? 'turn__speaker--me' : ''}`}>
          {isMe ? 'You' : 'Caller'}
        </span>
        <span className="turn__live-tag">Speaking…</span>
      </div>
      <div className="turn__ja" lang="ja">{ja}</div>
      {en && <div className="turn__en">{en}</div>}
    </div>
  );
}
