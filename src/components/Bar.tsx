import { useEffect, useState } from 'react';
import { pipSupported } from '../lib/pip';
import { useStore } from '../lib/store';
import { callAudio, feedUrl, retryPhoneCaller, sources, startSource, stopAll, toggleSpeakerMuted, type CallerCapture, type Source } from '../state/sources';
import { useAnySourceActive, useShowStart } from '../state/view';
import { Icon, type IconName } from './Icon';
import { Meter } from './Meter';

export type Panel = 'setup' | 'sessions';
export type Theme = 'dark' | 'light';

const LIVE_STATES = new Set(['connecting', 'live', 'reconnecting']);

export function Bar({ panel, togglePanel, theme, toggleTheme, scale, step, canShrink, canGrow, floating, toggleFloat }: {
  panel: Panel | null;
  togglePanel(p: Panel): void;
  theme: Theme;
  toggleTheme(): void;
  scale: number;
  step(d: number): void;
  canShrink: boolean;
  canGrow: boolean;
  floating: boolean;
  toggleFloat(): void;
}) {
  const call = useStore(callAudio, (c) => c);
  const listening = useAnySourceActive();
  // The start screen has its own big buttons; chips there would say it twice.
  const starting = useShowStart();
  const isSpeakerphone = call.capture === 'speakerphone';

  return (
    <header className="bar">
      <h1 className="brand">
        <span lang="ja">日本語ヘルパー</span>
        {starting && <span className="brand__sub">Nihongo Helper</span>}
      </h1>

      {!starting && (
        <div className="bar__sources">
          <SourceChip which="tab" capture={call.capture} />
          {!isSpeakerphone && <SourceChip which="mic" capture={call.capture} />}
          {isSpeakerphone && listening && (
            <button
              className={`source ${call.speakerMuted ? 'source--muted is-on' : ''}`}
              onClick={toggleSpeakerMuted}
              aria-pressed={call.speakerMuted}
              title={call.speakerMuted ? 'Resume caller listening  M' : 'Mute caller capture while you speak  M'}
            >
              <Icon name={call.speakerMuted ? 'mute' : 'speaker'} size={15} />
              <span className="source__name">{call.speakerMuted ? 'Speaking (muted)' : 'Mute (M)'}</span>
            </button>
          )}
          <Elapsed />
        </div>
      )}

      <div className="bar__tools">
        {!starting && (
          <div className="sizer" role="group" aria-label={`Text size ${Math.round(scale * 100)}%`}>
            <button onClick={() => step(-1)} disabled={!canShrink} aria-label="Smaller text">
              <Icon name="minus" size={15} />
            </button>
            <button onClick={() => step(1)} disabled={!canGrow} aria-label="Larger text">
              <Icon name="plus" size={15} />
            </button>
          </div>
        )}
        {(!starting || floating) && pipSupported && (
          <button
            className={`btn btn--ghost btn--icon ${floating ? 'is-on' : ''}`}
            onClick={toggleFloat}
            aria-pressed={floating}
            title={floating ? 'Bring the reply back into this window' : 'Float the reply above other windows'}
          >
            <Icon name="pip" size={16} /><span className="btn__label">Float</span>
          </button>
        )}
        {listening && (
          <button
            className="btn btn--ghost btn--icon"
            onClick={stopAll}
            title="Stop listening"
          >
            <Icon name="stop" size={15} /><span className="btn__label">Stop</span>
          </button>
        )}
        <button
          className="btn btn--ghost btn--icon"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={15} />
        </button>
        <button
          className={`btn btn--ghost btn--icon ${panel === 'sessions' ? 'is-on' : ''}`}
          onClick={() => togglePanel('sessions')}
          aria-pressed={panel === 'sessions'}
          title="Past calls"
        >
          <Icon name="history" size={16} /><span className="btn__label">History</span>
        </button>
        <button
          className={`btn btn--ghost btn--icon ${panel === 'setup' ? 'is-on' : ''}`}
          onClick={() => togglePanel('setup')}
          aria-pressed={panel === 'setup'}
          title="Your name, phone, address, and terms to listen for"
        >
          <Icon name="settings" size={16} />
          <span className="btn__label">Personal Info</span>
        </button>
      </div>
    </header>
  );
}

/**
 * Carries live level while running, so a dead session is visible at a
 * glance -- and becomes the button to (re)start its source whenever it is
 * not running, so a cancelled picker or a dropped share is one click away.
 */
function SourceChip({ which, capture }: {
  which: Source;
  capture: CallerCapture;
}) {
  const s = useStore(sources, (x) => x[which]);
  const isCaller = which === 'tab';
  const label = isCaller
    ? (capture === 'speakerphone' ? 'Speakerphone' : 'System audio')
    : 'Mic';
  const icon: IconName = isCaller
    ? (capture === 'speakerphone' ? 'speaker' : 'phone')
    : 'mic';

  if (LIVE_STATES.has(s.status)) {
    const note = s.status === 'connecting' ? (s.detail ?? 'connecting') : s.status === 'reconnecting' ? 'reconnecting' : null;
    return (
      <span className={`source source--${s.status}`} title={`${label}: ${s.detail ?? s.status}`}>
        <Icon name={icon} size={15} />
        <span className="source__name">{label}</span>
        {note ? <em>{note}</em> : <Meter which={which} />}
      </span>
    );
  }

  const verb = which === 'mic'
    ? 'Start mic'
    : (feedUrl ? 'Play test audio' : capture === 'speakerphone' ? 'Start speakerphone' : 'Share system audio');

  const retry = () => {
    if (isCaller) return retryPhoneCaller();
    return startSource(which);
  };

  return (
    <button
      className={`source source--off ${s.status === 'error' ? 'source--error' : ''}`}
      onClick={() => void retry()}
      title={s.status === 'error' ? `${s.detail ?? 'Failed'} — click to try again` : verb}
    >
      <Icon name={icon} size={15} />
      <span className="source__name">{s.status === 'error' ? `${label} · retry` : verb}</span>
    </button>
  );
}

/** How long the sockets have been billing: wall-clock, not speech. */
function Elapsed() {
  const since = useStore(sources, (s) => {
    const starts = (['tab', 'mic'] as const)
      .filter((k) => LIVE_STATES.has(s[k].status) && s[k].since)
      .map((k) => s[k].since!);
    return starts.length ? Math.min(...starts) : 0;
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  if (!since) return null;
  const secs = Math.max(0, Math.floor((now - since) / 1000));
  const m = Math.floor(secs / 60);
  return <span className="elapsed" title="Time listening">{m}:{String(secs % 60).padStart(2, '0')}</span>;
}
