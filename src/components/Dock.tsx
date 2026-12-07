import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { PHONE_LIFELINES } from '../lib/phrases';
import { useStore } from '../lib/store';
import { drafting, isCompleteDraft, requestDraft, showPhrase } from '../state/drafting';
import { session } from '../state/session';
import { AnswerCard } from './AnswerCard';
import { Icon } from './Icon';

/**
 * Always under the reply, never scrolled away: the phrases that need no
 * model, and a line to type into when the transcript is not enough.
 */
export function Dock() {
  const phrase = useStore(drafting, (d) => d.phrase);
  const [text, setText] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const note = text.trim();
    if (!note) return;
    void requestDraft({ intent: 'ask', note });
    setText('');
  };

  return (
    <div className="dock">
      <div className="lifelines" role="group" aria-label="Backup phrases">
        {PHONE_LIFELINES.map((l) => (
          <button
            key={l.key}
            className={`lifeline ${phrase === l ? 'is-on' : ''}`}
            onClick={() => showPhrase(l)}
            title={`${l.en}  (${l.key})`}
            aria-pressed={phrase === l}
          >
            <kbd>{l.key}</kbd>
            {l.label}
          </button>
        ))}
      </div>
      <form className="ask" onSubmit={submit}>
        <input
          className="ask__input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="How do I say…  ·  or type what they asked"
          aria-label="Ask for a line to say"
          enterKeyHint="send"
        />
        <button type="submit" className="icon-btn icon-btn--solid" disabled={!text.trim()} aria-label="Draft it">
          <Icon name="enter" size={15} />
        </button>
      </form>
    </div>
  );
}

/** The answer and its dock: rendered in the main window, or floating. */
export function AnswerPanel() {
  const scroller = useRef<HTMLDivElement>(null);
  // Whatever is on screen now: a new one always starts at its first line,
  // however far down the last one was scrolled. Do not reset scroll while a
  // background check has no text yet or while the answer is locked.
  const showing = useStore(drafting, (d) =>
    d.phrase?.romaji ?? (!d.locked && d.pending && isCompleteDraft(d.pending) ? d.pending.id : ''),
  );
  const cursor = useStore(session, (s) => s.drafts[s.cursor ?? s.drafts.length - 1]?.id ?? '');
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [showing, cursor]);

  return (
    <div className="answer-panel">
      <div className="answer-panel__scroll" ref={scroller} aria-label="What to say">
        <AnswerCard />
      </div>
      <Dock />
    </div>
  );
}
