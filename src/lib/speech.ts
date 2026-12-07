import { useEffect, useRef, useState } from 'react';
import { activity } from '../state/activity';

export const speechAvailable = typeof window !== 'undefined' && 'speechSynthesis' in window;

let activeCancel: (() => void) | null = null;

export function stopSpeaking() {
  if (speechAvailable) window.speechSynthesis.cancel();
  const cancel = activeCancel;
  activeCancel = null;
  cancel?.();
}

// Never speak over the candidate when they start talking into the mic.
if (speechAvailable) {
  activity.subscribe(() => {
    if (activity.get().meTalking) stopSpeaking();
  });
}

export function useJapaneseSpeech(text: string) {
  const [speaking, setSpeaking] = useState(false);
  const speakingRef = useRef(false);
  const onStop = useRef(() => {
    speakingRef.current = false;
    setSpeaking(false);
  });

  useEffect(() => () => {
    if (activeCancel === onStop.current) stopSpeaking();
  }, []);

  useEffect(() => {
    if (speakingRef.current && activeCancel === onStop.current) stopSpeaking();
  }, [text]);

  const toggle = () => {
    if (!speechAvailable || !text.trim()) return;
    if (speakingRef.current) {
      stopSpeaking();
      return;
    }
    stopSpeaking();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ja-JP';
    u.rate = 0.88;
    const voices = window.speechSynthesis.getVoices();
    const voice = voices.find((v) => v.lang === 'ja-JP' && /Kyoko|O-Ren|Google/i.test(v.name))
      ?? voices.find((v) => v.lang.startsWith('ja'));
    if (voice) u.voice = voice;
    u.onend = u.onerror = () => {
      if (activeCancel === onStop.current) activeCancel = null;
      speakingRef.current = false;
      setSpeaking(false);
    };
    activeCancel = onStop.current;
    speakingRef.current = true;
    setSpeaking(true);
    window.speechSynthesis.speak(u);
  };

  return { available: speechAvailable, speaking, toggle };
}
