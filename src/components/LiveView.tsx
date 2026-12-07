import { useStore } from '../lib/store';
import { drafting, requestDraft, setAuto } from '../state/drafting';
import { newSession, session } from '../state/session';
import { useShowStart } from '../state/view';
import { AnswerPanel } from './Dock';
import { Icon } from './Icon';
import { KeyDetailsStrip } from './KeyDetailsStrip';
import { PhoneStartScreen } from './PhoneStartScreen';
import { Transcript } from './Transcript';

export function LiveView({ floating, unfloat, openSetup }: {
  floating: boolean;
  unfloat(): void;
  openSetup(): void;
}) {
  const showStart = useShowStart();
  if (showStart) {
    return <PhoneStartScreen openSetup={openSetup} />;
  }

  return (
    <main className="panes">
      <section className="pane pane--answer">
        {floating ? (
          <div className="floating-note">
            <Icon name="pip" size={18} />
            <p>The reply is in the floating window.</p>
            <button className="btn btn--sm" onClick={unfloat}>Bring it back</button>
          </div>
        ) : (
          <AnswerPanel />
        )}
      </section>

      <section className="pane pane--talk">
        <TalkHead />
        <KeyDetailsStrip />
        <Transcript />
      </section>
    </main>
  );
}

/**
 * Only what the call needs. Starting a new transcript and exporting live in
 * History, where a stray click mid-call cannot reach them.
 */
function TalkHead() {
  const auto = useStore(drafting, (d) => d.auto);
  const busy = useStore(drafting, (d) => !!d.pending);
  const resumedFrom = useStore(session, (s) => s.resumedFrom);

  return (
    <div className="pane__head">
      <h2>Conversation</h2>
      {resumedFrom && (
        <span className="resumed" title="Picked up after a reload. Start a new one to clear; this one stays saved in History.">
          continued from {new Date(resumedFrom).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
          {' · '}
          <button className="link" onClick={() => newSession()}>New call</button>
        </span>
      )}
      <span className="spacer" />
      <label
        className="toggle"
        title="Draft a reply whenever the caller finishes"
      >
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
        Auto-draft
      </label>
      <button
        className="btn btn--sm"
        onClick={() => void requestDraft({ intent: 'respond', manual: true })}
        disabled={busy}
        title="Draft a reply to what they just said  ⌘↵"
      >
        Draft now
      </button>
    </div>
  );
}
