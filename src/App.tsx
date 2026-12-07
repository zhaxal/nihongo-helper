import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Bar, type Panel, type Theme } from './components/Bar';
import { AnswerPanel } from './components/Dock';
import { LiveView } from './components/LiveView';
import { Notices } from './components/Notices';
import { PhoneSetupPanel } from './components/PhoneSetupPanel';
import { SessionsPanel } from './components/SessionsPanel';
import { PHONE_LIFELINES } from './lib/phrases';
import { openPip } from './lib/pip';
import { drafting, jumpToLatestDraft, requestDraft, showPhrase, toggleLock } from './state/drafting';
import { loadPhoneSetup } from './state/phoneSetup';
import { restoreRecent, session, stepCursor } from './state/session';
import { anyRunning, callAudio, toggleSpeakerMuted } from './state/sources';
import './ui.css';

/** Reading distance varies; this is adjusted mid-interview, not in settings. */
const SCALES = [0.9, 1, 1.15, 1.32, 1.5];
const SCALE_KEY = 'nihongo.scale';
const THEME_KEY = 'nihongo.theme';

function readScale(): number {
  try {
    const v = Number(localStorage.getItem(SCALE_KEY));
    if (SCALES.includes(v)) return v;
  } catch {
    // Private window or blocked storage: the default is fine.
  }
  return 1.15;
}

function readTheme(): Theme {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === 'light' || t === 'dark') return t;
  } catch {
    // Private window or blocked storage: the default is fine.
  }
  return 'dark';
}

/**
 * Shortcuts for the middle of a call, when reaching for the mouse is one
 * thing too many. Bound in the main window and in the floating one.
 */
function onKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  const typing = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    void requestDraft({ intent: 'respond', manual: true });
    return;
  }
  if (e.key === 'Escape') {
    if (drafting.get().phrase) showPhrase(null);
    else if (typing) target!.blur();
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;

  const lifeline = PHONE_LIFELINES.find((l) => l.key === e.key);
  if (lifeline) {
    e.preventDefault();
    showPhrase(lifeline);
  } else if (
    (e.key === 'm' || e.key === 'M') &&
    callAudio.get().capture === 'speakerphone' &&
    anyRunning()
  ) {
    e.preventDefault();
    toggleSpeakerMuted();
  } else if (e.key === '/') {
    e.preventDefault();
    (target?.ownerDocument ?? document).querySelector<HTMLInputElement>('.ask__input')?.focus();
  } else if (e.key === ' ') {
    if (target?.tagName === 'BUTTON' || target?.tagName === 'A') return;
    const s = session.get();
    if (!s.drafts.length) return;
    e.preventDefault();
    if (s.cursor !== null && s.cursor < s.drafts.length - 1) {
      jumpToLatestDraft();
    } else {
      toggleLock();
    }
  } else if (e.key === '[') {
    stepCursor(-1);
  } else if (e.key === ']') {
    stepCursor(1);
  }
}

export default function App() {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [scale, setScale] = useState(readScale);
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [pip, setPip] = useState<Window | null>(null);
  const pipRef = useRef<Window | null>(null);

  useEffect(() => {
    void loadPhoneSetup();
    void restoreRecent();
  }, []);

  useEffect(() => {
    try { localStorage.setItem(SCALE_KEY, String(scale)); } catch { /* not essential */ }
  }, [scale]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const win = pipRef.current;
    if (win && !win.closed) {
      win.document.documentElement.dataset.theme = theme;
    }
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* not essential */ }
  }, [theme]);

  // Shortcuts belong to the live call, not to open drawers.
  useEffect(() => {
    if (panel) return;
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel]);

  useEffect(() => {
    if (!panel) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (typing || drafting.get().phrase) return;
      setPanel(null);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [panel]);

  useEffect(() => {
    if (!pip) return;
    const closed = () => {
      pipRef.current = null;
      setPip(null);
    };
    pip.addEventListener('keydown', onKey);
    pip.addEventListener('pagehide', closed);
    return () => {
      pip.removeEventListener('keydown', onKey);
      pip.removeEventListener('pagehide', closed);
    };
  }, [pip]);

  const toggleFloat = useCallback(async () => {
    if (pip) {
      pip.close();
      pipRef.current = null;
      setPip(null);
      return;
    }
    try {
      const win = await openPip();
      pipRef.current = win;
      setPip(win);
    } catch (err) {
      // Refused (no user gesture, or already open elsewhere): stay docked.
      console.warn('[float]', err);
    }
  }, [pip]);

  const step = (d: number) => setScale((s) =>
    SCALES[Math.min(SCALES.length - 1, Math.max(0, SCALES.indexOf(s) + d))] ?? s);
  const togglePanel = (p: Panel) => setPanel((cur) => (cur === p ? null : p));
  const toggleTheme = () => setTheme((cur) => (cur === 'dark' ? 'light' : 'dark'));
  const scaleStyle = { '--scale': scale } as CSSProperties;

  return (
    <div className="app" style={scaleStyle}>
      <Bar
        panel={panel}
        togglePanel={togglePanel}
        theme={theme}
        toggleTheme={toggleTheme}
        scale={scale}
        step={step}
        canShrink={scale !== SCALES[0]}
        canGrow={scale !== SCALES[SCALES.length - 1]}
        floating={!!pip}
        toggleFloat={() => void toggleFloat()}
      />
      <Notices />

      <div className="body">
        <LiveView
          floating={!!pip}
          unfloat={() => void toggleFloat()}
          openSetup={() => setPanel('setup')}
        />

        {panel && (
          <>
            <div className="drawer-backdrop" onClick={() => setPanel(null)} aria-hidden="true" />
            <aside
              className="drawer"
              aria-label={panel === 'setup' ? 'Personal Info' : 'Past calls'}
            >
              {panel === 'setup'
                ? <PhoneSetupPanel onClose={() => setPanel(null)} />
                : <SessionsPanel onClose={() => setPanel(null)} />}
            </aside>
          </>
        )}
      </div>

      {pip && createPortal(
        <div className="pip-root" style={scaleStyle}>
          <AnswerPanel />
        </div>,
        pip.document.body,
      )}
    </div>
  );
}
