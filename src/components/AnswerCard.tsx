import { useState } from 'react';
import type { Adjustment, Draft, PhoneSessionMeta, PhoneSetup } from '../../shared/types';
import { cleanRomaji, cleanVocabReading } from '../../shared/romaji';
import type { Phrase } from '../lib/phrases';
import { useJapaneseSpeech } from '../lib/speech';
import { useStore } from '../lib/store';
import { isBackchannel } from '../lib/turns';
import { dismissError, drafting, isCompleteDraft, jumpToLatestDraft, requestDraft, showPhrase, toggleLock } from '../state/drafting';
import { phoneSetup } from '../state/phoneSetup';
import { session, stepCursor } from '../state/session';
import type { Status as SourceStatus } from '../lib/live';
import { activity } from '../state/activity';
import { callAudio, sources, toggleSpeakerMuted } from '../state/sources';
import { useAnySourceActive } from '../state/view';
import { Icon } from './Icon';
import { Meter } from './Meter';

/**
 * Past this many characters the interviewer is saying something, not
 * making the あいづち (はい, ええ, なるほど) they make while you talk.
 * Only real speech marks the answer on screen as out of date.
 */
const SPEECH_CHARS = 6;

/**
 * What you read while speaking.
 *
 * Romaji leads because that is the line that gets vocalised under pressure;
 * the Japanese sits beneath it as the record of what you are actually saying,
 * and the English last, as a check rather than a thing to read aloud.
 */
export function AnswerCard() {
  const phone = useStore(session, (s) => s.phone);
  const call = useStore(callAudio, (c) => c);
  const setupData = useStore(phoneSetup, (s) => s.data);
  const listening = useAnySourceActive();
  const isSpeakerphone = call.capture === 'speakerphone';
  const speakerMuted = isSpeakerphone && listening && call.speakerMuted;

  const phrase = useStore(drafting, (d) => d.phrase);
  const pending = useStore(drafting, (d) => d.pending);
  const stall = useStore(drafting, (d) => d.stall);
  const error = useStore(drafting, (d) => d.error);
  const locked = useStore(drafting, (d) => d.locked);
  const drafts = useStore(session, (s) => s.drafts);
  const cursor = useStore(session, (s) => s.cursor);
  const heard = useStore(session, (s) => {
    const live = s.live.interviewer;
    return live.ja.trim().length > SPEECH_CHARS && !isBackchannel(live.ja, live.en);
  });
  const tab = useStore(sources, (s) => s.tab.status);
  // You are mid-answer: whatever they say now is a reaction, not a question.
  const talking = useStore(activity, (a) => a.meTalking);
  const tabLoud = useStore(activity, (a) => a.tabLoud);

  const index = cursor ?? drafts.length - 1;
  const shown = drafts[index];
  const newerCount = cursor !== null ? Math.max(0, drafts.length - 1 - cursor) : 0;
  // When locked or viewing an earlier answer, never replace the screen until
  // the user unlocks or advances.
  const holdScreen = (locked || cursor !== null) && !!shown;
  const pendingReady = !!(pending && isCompleteDraft(pending));

  // The status says so the moment there is sound; the transcript runs a
  // second or more behind the voice.
  const speaking = (heard || tabLoud) && !talking && !stall;
  // Whatever is on screen answers the previous question once they are
  // asking the next one; it must not look current while they do. Dimming
  // waits for real words, so a quick はい does not fade what you are reading.
  const stale = heard && !talking && !locked && !stall && !pending && !phrase;

  let body;
  if (phrase) {
    body = <PhraseView phrase={phrase} />;
  } else if (pending && pendingReady && !holdScreen) {
    // Same key as the draft it becomes, so finishing does not replay the entrance.
    body = <DraftView key={pending.id} draft={pending} streaming />;
  } else if (shown) {
    // Keep the current answer full-size and readable while checking or waiting
    // for the next one; never collapse it into a 2-line preview mid-read.
    body = (
      <>
        {stall && !holdScreen && <FillerPill stall={stall} />}
        {pending?.understood && !pendingReady && !holdScreen && (
          <p className="draft__next">Next: {pending.understood}</p>
        )}
        <DraftView key={shown.id} draft={shown} stale={stale} />
      </>
    );
  } else if (stall) {
    // Before the first answer of the interview: show the full filler line.
    body = (
      <>
        <Filler stall={stall} />
        {pending?.understood && <p className="draft__asked">{pending.understood}</p>}
      </>
    );
  } else if (pending) {
    body = (
      <>
        {pending.understood
          ? <p className="draft__asked">{pending.understood}</p>
          : <Idle isSpeakerphone={isSpeakerphone} />}
      </>
    );
  } else {
    body = <Idle isSpeakerphone={isSpeakerphone} />;
  }

  return (
    <div className="answer">
      <Status
        speakerMuted={speakerMuted}
        phrase={!!phrase}
        pending={pending}
        pendingReady={pendingReady}
        stall={!!stall}
        speaking={speaking}
        tab={tab}
        locked={locked}
        hasAnswer={!!shown}
        newerCount={newerCount}
        pager={!phrase && drafts.length > 1 ? { index, total: drafts.length } : null}
      />
      <CallBanner phone={phone} speakerMuted={speakerMuted} info={setupData} />
      {error && !pending && !phrase && (
        <div className="answer__error" role="alert">
          <p>Could not draft a reply: {error}</p>
          <button className="btn btn--sm" onClick={() => void requestDraft({ intent: 'respond', manual: true })}>
            <Icon name="refresh" size={14} />Try again
          </button>
          <button className="icon-btn" onClick={dismissError} aria-label="Dismiss">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      {body}
    </div>
  );
}

function personalInfoItems(info: PhoneSetup): { label: string; value: string; lang?: string }[] {
  const items: { label: string; value: string; lang?: string }[] = [];
  if (info.name.trim()) items.push({ label: 'Name', value: info.name.trim() });
  if (info.nameKatakana.trim()) items.push({ label: 'Katakana', value: info.nameKatakana.trim(), lang: 'ja' });
  if (info.phone.trim()) items.push({ label: 'Phone', value: info.phone.trim() });
  if (info.postalCode.trim()) items.push({ label: 'Postal', value: info.postalCode.trim() });
  if (info.addressJa.trim()) items.push({ label: 'Address (JA)', value: info.addressJa.trim(), lang: 'ja' });
  if (info.addressRomaji.trim()) items.push({ label: 'Address', value: info.addressRomaji.trim() });
  if (info.dob.trim()) items.push({ label: 'DOB', value: info.dob.trim() });
  if (info.email.trim()) items.push({ label: 'Email', value: info.email.trim() });
  if (info.notes.trim()) items.push({ label: 'Notes', value: info.notes.trim() });
  return items;
}

function CallBanner({ phone, speakerMuted, info }: {
  phone?: PhoneSessionMeta;
  speakerMuted: boolean;
  info: PhoneSetup;
}) {
  const [showInfo, setShowInfo] = useState(false);
  const summary = phone?.summary.trim() ?? '';
  const goal = phone?.goal.trim() ?? '';
  const hasSeparateGoal = !!(summary && goal && summary !== goal);
  const infoItems = personalInfoItems(info);
  const hasExtras = hasSeparateGoal || infoItems.length > 0;
  if (!summary && !goal && !speakerMuted && !infoItems.length) return null;

  return (
    <div className="call-summary">
      <div className="call-summary__row">
        {(summary || goal) && (
          <div className="call-summary__main">
            <p className="call-summary__text" title={summary || goal}>
              <span className="call-summary__label">{summary ? 'Caller:' : 'Goal:'}</span>
              {summary || goal}
            </p>
          </div>
        )}
        <div className="call-summary__badges">
          {speakerMuted && (
            <button
              type="button"
              className="call-summary__mute"
              onClick={toggleSpeakerMuted}
              title="Resume caller listening (M)"
            >
              <Icon name="mute" size={12} />
              <span>Resume listening (M)</span>
            </button>
          )}
          {hasExtras && (
            <button
              type="button"
              className={`call-summary__toggle ${showInfo ? 'is-on' : ''}`}
              onClick={() => setShowInfo((v) => !v)}
              aria-expanded={showInfo}
            >
              {infoItems.length > 0 ? 'My info' : 'Goal'}
            </button>
          )}
        </div>
      </div>

      {showInfo && hasExtras && (
        <div className="call-summary__drawer">
          {hasSeparateGoal && (
            <p className="call-summary__goal">
              <strong>Goal:</strong> {goal}
            </p>
          )}
          {infoItems.length > 0 && (
            <dl className="call-summary__info">
              {infoItems.map((item) => (
                <div key={item.label} className="call-summary__info-item">
                  <dt>{item.label}</dt>
                  <dd lang={item.lang}>{item.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * One line, always in the same place, for where the pipeline is. It is the
 * polite live region too: a screen reader hears "Drafting", not every token
 * of the answer as it streams.
 */
function Status({ speakerMuted, phrase, pending, pendingReady, stall, speaking, tab, locked, hasAnswer, newerCount, pager }: {
  speakerMuted: boolean;
  phrase: boolean;
  pending: Draft | null;
  pendingReady: boolean;
  stall: boolean;
  speaking: boolean;
  tab: SourceStatus;
  locked: boolean;
  hasAnswer: boolean;
  newerCount: number;
  pager: { index: number; total: number } | null;
}) {
  let tone: string;
  let text: string;
  let meter = false;
  if (phrase) {
    tone = 'phrase';
    text = 'Backup phrase';
  } else if (locked) {
    tone = 'active';
    text = pending
      ? 'Reply locked · drafting next…'
      : newerCount > 0 ? 'Reply locked' : 'Reply locked while you speak';
  } else if (pendingReady) {
    tone = 'active';
    text = pending?.is_ivr
      ? 'Reading keypad menu…'
      : 'Writing the reply…';
  } else if (stall) {
    tone = 'active';
    text = 'Getting your reply — say this meanwhile';
  } else if (speaking) {
    tone = 'speaking';
    text = 'They’re speaking';
    meter = true;
  } else if (pending) {
    tone = 'working';
    text = pending.intent === 'respond' ? 'Reading what they said…' : 'Writing…';
  } else if (speakerMuted && tab === 'live') {
    tone = 'muted';
    text = 'Muted — reading aloud';
  } else if (tab === 'live') {
    tone = 'listening';
    text = 'Listening';
  } else if (tab === 'reconnecting') {
    tone = 'working';
    text = 'Reconnecting — audio from the gap is kept';
  } else if (tab === 'connecting') {
    tone = 'working';
    text = 'Connecting…';
  } else {
    tone = 'off';
    text = 'Not listening';
  }

  return (
    <div className={`status status--${tone}`}>
      <span className="status__dot" aria-hidden="true" />
      <span className="status__text" role="status" aria-live="polite">{text}</span>
      {meter && <Meter which="tab" />}
      <span className="spacer" />
      {newerCount > 0 && (
        <button
          className="status__ready"
          onClick={jumpToLatestDraft}
          title="Show the newest drafted reply  Space"
        >
          New reply ready ({newerCount}) <kbd>Space</kbd>
        </button>
      )}
      {hasAnswer && !phrase && (
        <button
          className={`status__action ${locked ? 'is-on' : ''}`}
          onClick={() => toggleLock()}
          aria-pressed={locked}
          title={locked ? 'Unlock reply so new drafts appear automatically  Space' : 'Lock this reply on screen while speaking  Space'}
        >
          <Icon name={locked ? 'lock' : 'unlock'} size={13} />
          {locked ? 'Locked' : 'Lock'}
          {newerCount === 0 && <kbd>Space</kbd>}
        </button>
      )}
      {phrase && (
        <button className="status__action" onClick={() => showPhrase(null)} title="Back to the answer  Esc">
          Back <kbd>Esc</kbd>
        </button>
      )}
      {pager && (
        <div className="pager" role="group" aria-label="Earlier answers">
          <button className="icon-btn" onClick={() => stepCursor(-1)} disabled={pager.index === 0} aria-label="Previous answer" title="Previous answer  [">
            <Icon name="left" size={15} />
          </button>
          <span className="pager__count">{pager.index + 1}/{pager.total}</span>
          <button className="icon-btn" onClick={() => stepCursor(1)} disabled={pager.index === pager.total - 1} aria-label="Next answer" title="Next answer  ]">
            <Icon name="right" size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * One sentence per line. Read aloud under pressure, a line break is where
 * you breathe, and a sentence that starts at the left edge is one you cannot
 * lose your place in.
 */
function Lines({ text, lang, className }: { text: string; lang?: string; className: string }) {
  const parts = lang === 'ja'
    ? text.split(/(?<=[。？！?!])/)
    : text.split(/(?<=[.?!…])\s+/);
  return (
    <p className={className} lang={lang}>
      {parts.filter((p) => p.trim()).map((p, i) => <span key={i} className="line">{p.trim()}</span>)}
    </p>
  );
}

const ADJUSTMENTS: { kind: Adjustment; label: string }[] = [
  { kind: 'shorter', label: 'Shorter' },
  { kind: 'simpler', label: 'Simpler' },
  { kind: 'longer', label: 'More detail' },
  { kind: 'rephrase', label: 'Another way' },
];

function DraftView({ draft, streaming = false, stale = false }: {
  draft: Draft;
  streaming?: boolean;
  stale?: boolean;
}) {
  const isIvr = !!(draft.is_ivr && draft.ivr_options?.length);
  // What this answers: the typed request, or the question it was drafted for
  // (a reworked answer keeps the question of the one it came from).
  const context = draft.intent === 'ask' ? draft.note : draft.understood;
  const tag = draft.prepared === 'Opening'
    ? 'Opening'
    : draft.prepared
      ? 'Prepared'
      : isIvr
        ? 'Keypad menu'
        : draft.intent === 'adjust' ? draft.note
        : draft.intent === 'ask' ? 'You asked'
        : null;
  const tagClass = draft.prepared ? 'tag--prepared' : isIvr ? 'tag--ivr' : '';

  return (
    <article className={`draft ${streaming ? 'draft--streaming' : ''} ${stale ? 'draft--stale' : ''}`} aria-busy={streaming}>
      {(tag || context) && (
        <p className="draft__asked">
          {tag && <span className={`tag ${tagClass}`}>{tag}</span>}
          {context}
        </p>
      )}

      {isIvr ? (
        <div className="ivr-card" role="region" aria-label="Automated keypad menu">
          <ul className="ivr-card__list">
            {draft.ivr_options!.map((opt, i) => (
              <li key={`${opt.key}-${i}`} className="ivr-chip">
                <span className="ivr-chip__key">Press {opt.key}</span>
                <span className="ivr-chip__labels">
                  <span className="ivr-chip__en">{opt.label_en}</span>
                  {opt.label_ja && <span className="ivr-chip__ja" lang="ja">{opt.label_ja}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          <Lines className="answer__romaji answer__romaji--hero" text={cleanRomaji(draft.romaji, !streaming)} />
          {draft.japanese && <Lines className="answer__ja" lang="ja" text={draft.japanese} />}
          {draft.english && <p className="answer__en">{draft.english}</p>}

          {!streaming && (
            <div className="rework" role="group" aria-label="Rework this answer">
              {ADJUSTMENTS.map((a) => (
                <button key={a.kind} onClick={() => void requestDraft({ intent: 'adjust', adjust: a.kind })}>
                  {a.label}
                </button>
              ))}
              {draft.japanese && <SpeakButton text={draft.japanese} />}
            </div>
          )}
        </>
      )}

      {draft.servedBy && (
        <p className="answer__note">First-choice model was busy — drafted by {draft.servedBy}.</p>
      )}
      {draft.status === 'error' && (
        <p className="answer__note answer__note--bad">Cut off before the end: {draft.error}</p>
      )}

      {draft.key_vocab.length > 0 && (
        <dl className="vocab">
          {draft.key_vocab.map((v, i) => (
            <VocabRow key={`${v.term}-${i}`} term={v.term} reading={cleanVocabReading(v.reading)} meaning={v.meaning} />
          ))}
        </dl>
      )}

      {draft.followup_risk && (
        <p className="answer__followup">
          <strong>Likely next</strong>
          {draft.followup_risk}
        </p>
      )}
    </article>
  );
}

function SpeakButton({ text }: { text: string }) {
  const { available, speaking, toggle } = useJapaneseSpeech(text);
  if (!available) return null;
  return (
    <button onClick={toggle} aria-pressed={speaking} title="Hear Japanese pronunciation">
      <Icon name={speaking ? 'stop' : 'volume'} size={13} />
      {speaking ? 'Stop' : 'Listen'}
    </button>
  );
}

function VocabRow({ term, reading, meaning }: { term: string; reading: string; meaning: string }) {
  const { available, speaking, toggle } = useJapaneseSpeech(term);
  const readingLang = /[\u3040-\u30ff\u4e00-\u9faf]/.test(reading) ? 'ja' : undefined;
  return (
    <div className="vocab__row">
      <dt lang="ja">
        {available ? (
          <button
            type="button"
            className={`vocab__speak ${speaking ? 'is-speaking' : ''}`}
            onClick={toggle}
            title="Click to hear pronunciation"
          >
            {term}
            <span className="vocab__reading" lang={readingLang}>{reading}</span>
          </button>
        ) : (
          <>
            {term}
            <span className="vocab__reading" lang={readingLang}>{reading}</span>
          </>
        )}
      </dt>
      <dd>{meaning}</dd>
    </div>
  );
}

/**
 * Compact filler pill shown above the current answer so what you were reading
 * stays full-size on screen while the next answer is being prepared.
 */
function FillerPill({ stall }: { stall: Phrase }) {
  return (
    <div className="filler-pill" role="note" aria-label="Say this while waiting">
      <span className="filler-pill__label">Meanwhile</span>
      <strong className="filler-pill__romaji">{stall.romaji}</strong>
      <span className="filler-pill__ja" lang="ja">{stall.ja}</span>
    </div>
  );
}

/**
 * The gap between the first question ending and its answer appearing: a line
 * you can say right now.
 */
function Filler({ stall }: { stall: Phrase }) {
  return (
    <div className="filler">
      <p className="answer__romaji answer__romaji--hero">{stall.romaji}</p>
      <p className="answer__ja" lang="ja">{stall.ja}</p>
    </div>
  );
}

function PhraseView({ phrase }: { phrase: Phrase }) {
  return (
    <div className="phrase">
      <p className="answer__romaji answer__romaji--hero">{phrase.romaji}</p>
      <p className="answer__ja" lang="ja">{phrase.ja}</p>
      <p className="answer__en">{phrase.en}</p>
    </div>
  );
}

function Idle({ isSpeakerphone }: { isSpeakerphone: boolean }) {
  return (
    <div className="idle">
      <p className="idle__lead">
        When the caller finishes speaking, what to say appears here.
      </p>
      <ul className="keys">
        <li><kbd>⌘</kbd><kbd>↵</kbd> draft now</li>
        <li><kbd>Space</kbd> lock reply</li>
        <li><kbd>/</kbd> type what to say</li>
        <li><kbd>1</kbd>–<kbd>6</kbd> backup phrases</li>
        <li><kbd>[</kbd> <kbd>]</kbd> earlier replies</li>
        {isSpeakerphone && <li><kbd>M</kbd> mute speakerphone</li>}
      </ul>
    </div>
  );
}
