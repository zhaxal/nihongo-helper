import { useEffect, useState } from 'react';
import type { SessionFile, SessionSummary } from '../../shared/types';
import { api } from '../lib/api';
import { downloadMarkdown } from '../lib/markdown';
import { useStore } from '../lib/store';
import { currentFile, loadSession, newSession, session } from '../state/session';
import { anyRunning, sources } from '../state/sources';
import { Icon } from './Icon';

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Every phone call is saved as it happens; this is where they come back. */
export function SessionsPanel({ onClose }: { onClose(): void }) {
  const currentId = useStore(session, (s) => s.id);
  const currentTurns = useStore(session, (s) => s.turns.length);
  const currentDrafts = useStore(session, (s) => s.drafts.length);
  const currentPhone = useStore(session, (s) => s.phone);
  const hasContent = currentTurns > 0 || currentDrafts > 0;
  // Re-read on every change so a source starting or stopping updates the buttons.
  useStore(sources, (s) => s);
  const busy = anyRunning();
  const [list, setList] = useState<SessionSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const refresh = () => {
    api<{ sessions: SessionSummary[] }>('/api/sessions')
      .then((r) => setList(r.sessions))
      .catch((err) => setError((err as Error).message));
  };
  useEffect(refresh, [currentId]);

  const open = async (id: string) => {
    try {
      loadSession(await api<SessionFile>(`/api/sessions/${id}`));
      onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const exportOne = async (id: string) => {
    try {
      downloadMarkdown(id === currentId ? currentFile() : await api<SessionFile>(`/api/sessions/${id}`));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const remove = async (id: string) => {
    setConfirming(null);
    try {
      await api(`/api/sessions/${id}`, { method: 'DELETE' });
      if (id === currentId) newSession();
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const currentTopic = currentPhone?.summary.trim() || currentPhone?.goal.trim() || '';

  return (
    <div className="setup sessions">
      <div className="setup__head">
        <h2>Phone Calls</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <Icon name="close" size={16} />
        </button>
      </div>

      <div className="sessions__current">
        <p>
          {hasContent
            ? `This call · ${currentTurns} turns${currentDrafts ? ` · ${currentDrafts} replies` : ''}${currentPhone?.keyDetails.length ? ` · ${currentPhone.keyDetails.length} details` : ''}`
            : 'This call has nothing in it yet.'}
        </p>
        {currentTopic && <p className="sessions__topic">{currentTopic}</p>}
        <div className="sessions__actions">
          <button className="btn btn--sm" onClick={() => downloadMarkdown(currentFile())} disabled={!hasContent}>
            <Icon name="download" size={14} />Export
          </button>
          <button
            className="btn btn--sm"
            onClick={() => { newSession(); onClose(); }}
            disabled={!hasContent}
            title="This one stays saved here"
          >
            <Icon name="plus" size={14} />New call
          </button>
        </div>
      </div>

      {error && <p className="field__hint field__hint--bad">{error}</p>}
      {list === null && !error && <p className="muted">Loading…</p>}
      {list?.length === 0 && (
        <p className="muted">
          Nothing saved yet. Phone calls are saved here as they happen.
        </p>
      )}

      <ul className="sessions__list">
        {list?.filter((s) => s.id !== currentId).map((s) => (
          <li key={s.id} className="session-row">
            <div className="session-row__main">
              <p className="session-row__when">{when(s.startedAt)}</p>
              <p className="session-row__title">{s.title || 'No caller speech'}</p>
              <p className="session-row__meta">
                {Math.max(1, Math.round((s.updatedAt - s.startedAt) / 60_000))} min · {s.turns} turns · {s.drafts} replies
              </p>
            </div>
            <div className="session-row__actions">
              <button className="btn btn--sm" onClick={() => void open(s.id)} disabled={busy} title={busy ? 'Stop listening first' : 'Open'}>
                Open
              </button>
              <button className="icon-btn" onClick={() => void exportOne(s.id)} aria-label="Export as Markdown" title="Export as Markdown">
                <Icon name="download" size={15} />
              </button>
              {confirming === s.id ? (
                <button
                  className="btn btn--sm btn--danger"
                  autoFocus
                  onClick={() => void remove(s.id)}
                  onBlur={() => setConfirming(null)}
                >
                  Delete?
                </button>
              ) : (
                <button className="icon-btn" onClick={() => setConfirming(s.id)} aria-label="Delete" title="Delete">
                  <Icon name="trash" size={15} />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
