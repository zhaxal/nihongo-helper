import { useState } from 'react';
import type { PrepAnswer } from '../../shared/types';
import { cleanRomaji } from '../../shared/romaji';
import { isPhoneSetupEmpty } from '../lib/phone';
import { useJapaneseSpeech } from '../lib/speech';
import { useStore } from '../lib/store';
import { phoneSetup, plannedDraft, prepareCall, updatePlannedDraft } from '../state/phoneSetup';
import { startPhoneSession } from '../state/session';
import { sources, startPhoneAudio, type PhoneAudioOption } from '../state/sources';
import { Icon } from './Icon';

/**
 * Two-door start screen for Phone Call mode: jump straight into listening for
 * an unexpected incoming call, or prepare an opening & likely questions first
 * for a planned call.
 */
export function PhoneStartScreen({ openSetup }: { openSetup(): void }) {
  const tabStatus = useStore(sources, (s) => s.tab.status);
  const setupData = useStore(phoneSetup, (s) => s.data);
  const setupEmpty = isPhoneSetupEmpty(setupData);
  const connecting = tabStatus === 'connecting';

  const { goal, details, prep } = useStore(plannedDraft, (d) => d);
  const [preparing, setPreparing] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);

  const startUnexpected = (option: PhoneAudioOption) => {
    startPhoneSession({ kind: 'unexpected', goal: '', details: '' });
    void startPhoneAudio(option);
  };

  const startPlanned = (option: PhoneAudioOption) => {
    startPhoneSession({
      kind: 'planned',
      goal: goal.trim(),
      details: details.trim(),
      ...(prep ? { prep } : {}),
    });
    void startPhoneAudio(option);
  };

  const runPrep = async () => {
    const cleanGoal = goal.trim();
    const cleanDetails = details.trim();
    if (!cleanGoal && !cleanDetails) return;
    setPreparing(true);
    setPrepError(null);
    try {
      updatePlannedDraft({ prep: await prepareCall({ goal: cleanGoal, details: cleanDetails }) });
    } catch (err) {
      setPrepError((err as Error).message);
    } finally {
      setPreparing(false);
    }
  };

  return (
    <div className="start phone-start">
      <div className="phone-start__doors">
        <section className="phone-door phone-door--unexpected" aria-labelledby="door-unexpected">
          <div className="phone-door__head">
            <h2 id="door-unexpected">Unexpected call</h2>
            <p>Someone just called in Japanese. Start listening at once — live translation, caller summary, and key details appear as they speak.</p>
          </div>

          <div className="phone-door__actions">
            <button
              type="button"
              className="btn btn--primary btn--lg phone-door__hero-btn"
              onClick={() => startUnexpected('system+mic')}
              disabled={connecting}
            >
              <Icon name="phone" size={17} />
              <Icon name="mic" size={16} />
              <span>{connecting ? 'Connecting audio…' : 'Listen now (System audio + Mic)'}</span>
            </button>
            <div className="phone-door__secondary">
              <button
                type="button"
                className="btn"
                onClick={() => startUnexpected('system')}
                disabled={connecting}
              >
                <Icon name="phone" size={15} />
                <span>System audio only</span>
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => startUnexpected('speakerphone')}
                disabled={connecting}
              >
                <Icon name="speaker" size={15} />
                <span>Speakerphone</span>
              </button>
            </div>
          </div>

          <p className="start__tip">
            For FaceTime, Skype, or macOS iPhone Continuity, choose <b>Entire Screen</b> and tick <b>Share system audio</b>.
            For a physical phone beside your Mac, choose <b>Speakerphone</b>.
          </p>

          {setupEmpty && (
            <p className="phone-door__hint">
              Need to give your name, phone number, or address on calls?{' '}
              <button type="button" className="link" onClick={openSetup}>Add Personal Info</button>
            </p>
          )}
        </section>

        <section className="phone-door phone-door--planned" aria-labelledby="door-planned">
          <div className="phone-door__head">
            <h2 id="door-planned">Planned call</h2>
            <p>Calling a clinic, delivery, bank, or landlord? Write your goal to generate a Japanese opening line and likely questions before you dial.</p>
          </div>

          <label className="field">
            <span>Goal</span>
            <textarea
              rows={2}
              value={goal}
              onChange={(e) => updatePlannedDraft({ goal: e.target.value })}
              placeholder="e.g. Reschedule today's Yamato delivery to tomorrow evening (19:00–21:00)"
            />
          </label>

          <label className="field">
            <span>Call details (optional)</span>
            <textarea
              rows={3}
              value={details}
              onChange={(e) => updatePlannedDraft({ details: e.target.value })}
              placeholder="Tracking number, clinic name, preferred dates, or specific questions to ask"
            />
          </label>

          <div className="phone-door__prep-action">
            <button
              type="button"
              className="btn"
              onClick={() => void runPrep()}
              disabled={preparing || (!goal.trim() && !details.trim())}
            >
              <Icon name="edit" size={15} />
              <span>{preparing ? 'Preparing…' : 'Prepare opening & likely questions'}</span>
            </button>
          </div>

          {prepError && <p className="field__hint field__hint--bad">{prepError}</p>}

          {prep && (
            <div className="phone-prep">
              <PrepAnswerCard
                badge="Opening"
                answer={prep.opening}
              />
              {prep.likelyQuestions.map((item) => (
                <PrepAnswerCard
                  key={item.id}
                  questionJa={item.question_ja}
                  questionEn={item.question_en}
                  answer={item.answer}
                />
              ))}
            </div>
          )}

          <div className="phone-door__actions phone-door__actions--footer">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => startPlanned('system+mic')}
              disabled={connecting}
            >
              <Icon name="phone" size={16} />
              <Icon name="mic" size={15} />
              <span>{connecting ? 'Connecting audio…' : 'Start call (System audio + Mic)'}</span>
            </button>
            <div className="phone-door__secondary">
              <button
                type="button"
                className="btn"
                onClick={() => startPlanned('system')}
                disabled={connecting}
              >
                <Icon name="phone" size={15} />
                <span>System audio only</span>
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => startPlanned('speakerphone')}
                disabled={connecting}
              >
                <Icon name="speaker" size={15} />
                <span>Speakerphone</span>
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

function PrepAnswerCard({ badge, questionJa, questionEn, answer }: {
  badge?: string;
  questionJa?: string;
  questionEn?: string;
  answer: PrepAnswer;
}) {
  return (
    <article className="prep-card phone-prep__card">
      {(badge || questionJa || questionEn) && (
        <div className="phone-prep__head">
          {badge && <span className="tag tag--prepared">{badge}</span>}
          {questionJa && <p className="prep-card__qja" lang="ja">{questionJa}</p>}
          {questionEn && <p className="prep-card__qen">{questionEn}</p>}
        </div>
      )}
      <div className="phone-prep__body">
        {answer.romaji && <p className="prep-card__romaji">{cleanRomaji(answer.romaji)}</p>}
        {answer.japanese && <p className="prep-card__ja" lang="ja">{answer.japanese}</p>}
        {answer.english && <p className="prep-card__en">{answer.english}</p>}
      </div>
      {answer.japanese && (
        <div className="prep-card__actions">
          <Listen text={answer.japanese} />
        </div>
      )}
    </article>
  );
}

function Listen({ text }: { text: string }) {
  const { available, speaking, toggle } = useJapaneseSpeech(text);
  if (!available) return null;

  return (
    <button type="button" className="btn btn--sm btn--ghost" onClick={toggle} aria-pressed={speaking}>
      <Icon name={speaking ? 'stop' : 'volume'} size={14} />
      {speaking ? 'Stop' : 'Listen'}
    </button>
  );
}
