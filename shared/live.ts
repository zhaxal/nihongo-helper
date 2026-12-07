/**
 * Single source of truth for model IDs and Live session config.
 *
 * Only the server calls liveConfig: it bakes the result into the ephemeral
 * token via liveConnectConstraints, then hands the same object back so the
 * browser connects with exactly what was locked. A leaked token cannot be
 * repointed at a different (more expensive) model.
 */
import { Modality, type LiveConnectConfig } from '@google/genai';

export const MODELS = {
  /** Audio-in -> audio-out translator. We ignore the audio and keep the two
   *  transcripts it emits: inputTranscription (ja) + outputTranscription (en). */
  translate: 'gemini-3.5-live-translate-preview',
  /** Audio-in -> text-out ASR, used for the user's own mic. */
  transcribe: 'gemini-3.5-transcribe-live',
  // Answer-drafting models are not listed here: they are a fallback chain,
  // owned by server/resilient.ts, and never referenced by the browser.
} as const;

export type SessionKind = 'translate' | 'transcribe';

export interface LiveOptions {
  /** Names and jargon to bias recognition towards. */
  vocabulary?: string[];
  /** Resume a dropped translate session where it left off. */
  handle?: string;
  /** Override input language hints (e.g. ['ja-JP'] for narrowband phone calls). */
  languageCodes?: string[];
}

/**
 * Checked against both models with real audio (Sept 2026):
 *
 * - The translate model never sends turnComplete, however long the silence,
 *   and no interim text either -- only word-sized chunks of final text. Turn
 *   boundaries are therefore found in the browser (src/lib/turns.ts).
 * - It does send resumption handles every second or so, and resuming from
 *   one works, which is what makes a reconnect seamless.
 * - The transcribe model sends interim text, then each utterance whole with
 *   generationComplete. It sends no resumption handles.
 * - Both accept customVocabulary and context-window compression. Transparent
 *   resumption is Vertex-only and is rejected here.
 */
export function liveConfig(kind: SessionKind, opts: LiveOptions = {}): LiveConnectConfig {
  const vocabulary = (opts.vocabulary ?? []).filter(Boolean);
  const languageCodes = opts.languageCodes?.length ? opts.languageCodes : ['ja-JP', 'en-US'];
  const inputAudioTranscription = {
    languageCodes,
    ...(vocabulary.length ? { customVocabulary: vocabulary } : {}),
  };
  // Without compression an audio session is capped at around 15 minutes,
  // shorter than many calls.
  const contextWindowCompression = { slidingWindow: {} };

  if (kind === 'translate') {
    return {
      // This model only supports AUDIO out. We never play it; we read the
      // transcripts that ride alongside it.
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription,
      outputAudioTranscription: {},
      translationConfig: {
        targetLanguageCode: 'en',
        // Stay silent when the caller is already speaking English, so we
        // are not billed for audio that would only echo them back.
        echoTargetLanguage: false,
      },
      sessionResumption: opts.handle ? { handle: opts.handle } : {},
      contextWindowCompression,
    };
  }

  // Your side: we only need to know what you said, not translate it.
  return {
    responseModalities: [Modality.TEXT],
    inputAudioTranscription,
    contextWindowCompression,
  };
}

export function modelFor(kind: SessionKind): string {
  return kind === 'translate' ? MODELS.translate : MODELS.transcribe;
}
