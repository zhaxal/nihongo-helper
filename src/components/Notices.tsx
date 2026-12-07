import type { ReactNode } from 'react';
import { useStore } from '../lib/store';
import { saveState } from '../state/session';
import { callAudio, clearSourceError, retryPhoneCaller, sources, startSource, type Source } from '../state/sources';
import { Icon } from './Icon';

/** Problems with the sources and the disk, above everything else. */
export function Notices() {
  const capture = useStore(callAudio, (c) => c.capture);
  const tab = useStore(sources, (s) => s.tab);
  const mic = useStore(sources, (s) => s.mic);
  const saveFailed = useStore(saveState, (s) => s === 'error');

  const sourceLabel = (which: Source): string => {
    if (which === 'tab') {
      return capture === 'speakerphone' ? 'Speakerphone' : 'System audio';
    }
    return 'Microphone';
  };

  const retry = (which: Source) => {
    if (which === 'tab') {
      return retryPhoneCaller();
    }
    return startSource(which);
  };

  const out: ReactNode[] = [];
  for (const [which, s] of [['tab', tab], ['mic', mic]] as const) {
    if (s.status === 'error' && s.detail) {
      out.push(
        <Banner key={which} tone="bad" onDismiss={() => clearSourceError(which)}>
          <p>{s.detail}</p>
          <button className="btn btn--sm" onClick={() => void retry(which)}>Try again</button>
        </Banner>,
      );
    } else if (s.status === 'reconnecting' && s.detail) {
      out.push(
        <Banner key={which} tone="warn">
          <p>{sourceLabel(which)} keeps failing to reconnect ({s.detail}). Still retrying — audio from the gap is kept and sent when it is back.</p>
        </Banner>,
      );
    }
  }
  if (saveFailed) {
    out.push(
      <Banner key="save" tone="warn">
        <p>Could not save this call to disk. It is still here, and saving retries on the next change.</p>
      </Banner>,
    );
  }
  return <>{out}</>;
}

function Banner({ tone, onDismiss, children }: { tone: 'bad' | 'warn'; onDismiss?(): void; children: ReactNode }) {
  return (
    <div className={`banner banner--${tone}`} role="alert">
      {children}
      {onDismiss && (
        <button className="icon-btn" onClick={onDismiss} aria-label="Dismiss">
          <Icon name="close" size={15} />
        </button>
      )}
    </div>
  );
}
