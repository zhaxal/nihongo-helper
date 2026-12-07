/** 16 kHz mono is what the Live API expects; the browser resamples for us. */
export const SAMPLE_RATE = 16000;

export interface AudioTap {
  stop(): void;
  /** Underlying tracks, so callers can notice when the user hits "Stop sharing". */
  stream: MediaStream;
}

type OnChunk = (base64Pcm: string, rms: number) => void;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  // Chunked to stay well clear of the argument-count limit on large buffers.
  let bin = '';
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) {
    bin += String.fromCharCode(...bytes.subarray(i, i + STEP));
  }
  return btoa(bin);
}

function extractDisplayAudio(stream: MediaStream, noAudioMessage: string): MediaStream {
  for (const track of stream.getVideoTracks()) {
    track.stop();
    stream.removeTrack(track);
  }

  if (stream.getAudioTracks().length === 0) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error(noAudioMessage);
  }
  return stream;
}

const RAW_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

/**
 * Grabs Mac system audio (e.g. an iPhone Continuity call routed through macOS)
 * via Chrome's screen-share picker, requesting `systemAudio: 'include'` and
 * dropping the video track immediately.
 */
export async function captureSystemAudio(): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: RAW_AUDIO_CONSTRAINTS,
    systemAudio: 'include',
  } as DisplayMediaStreamOptions);

  return extractDisplayAudio(
    stream,
    'No system audio came through. Share again, pick Entire Screen, and tick Also share system audio.',
  );
}

/**
 * The candidate's own mic. Echo cancellation matters here: without headphones
 * the mic would otherwise pick the interviewer up off the speakers and we'd
 * transcribe them twice, once per session.
 */
export async function captureMic(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });
}

const streamCleanups = new WeakMap<MediaStream, () => void>();

export function stopStream(stream: MediaStream): void {
  stream.getTracks().forEach((t) => t.stop());
  const cleanup = streamCleanups.get(stream);
  if (cleanup) {
    streamCleanups.delete(stream);
    cleanup();
  }
}

/**
 * Plays an audio file into a stream, standing in for the meeting tab: a
 * rehearsal with a recorded interview, or a test without a real call. The
 * stream stays open after the file ends, as a quiet call would.
 */
export async function captureFile(url: string): Promise<MediaStream> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status}).`);
  const ctx = new AudioContext();
  let audio: AudioBuffer;
  try {
    audio = await ctx.decodeAudioData(await res.arrayBuffer());
  } catch (err) {
    void ctx.close();
    throw err;
  }
  const source = ctx.createBufferSource();
  source.buffer = audio;
  const out = ctx.createMediaStreamDestination();
  source.connect(out);
  // Audible too, so you hear what the interviewer side is hearing.
  source.connect(ctx.destination);
  source.start(ctx.currentTime + 0.3);
  const cleanup = () => {
    try { source.stop(); } catch { /* already stopped */ }
    void ctx.close();
  };
  streamCleanups.set(out.stream, cleanup);
  out.stream.getAudioTracks()[0]?.addEventListener('ended', () => {
    streamCleanups.delete(out.stream);
    void ctx.close();
  });
  return out.stream;
}

/** Pumps a MediaStream through the worklet, handing base64 PCM to onChunk. */
export async function pipeToPcm(stream: MediaStream, onChunk: OnChunk): Promise<AudioTap> {
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  await ctx.audioWorklet.addModule('/pcm16-worklet.js');

  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'pcm16', {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    channelCount: 1,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
  });

  node.port.onmessage = (ev) => {
    onChunk(toBase64(ev.data.pcm as ArrayBuffer), ev.data.rms as number);
  };

  source.connect(node);
  // A worklet with no outputs still needs the graph pulled; Chrome keeps
  // rendering as long as the context is running and a source is connected.
  if (ctx.state === 'suspended') await ctx.resume();

  return {
    stream,
    stop() {
      node.port.onmessage = null;
      try { source.disconnect(); } catch { /* already torn down */ }
      try { node.disconnect(); } catch { /* already torn down */ }
      stopStream(stream);
      void ctx.close();
    },
  };
}
