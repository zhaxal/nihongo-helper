/**
 * Slices the incoming mono stream into fixed 100 ms frames of 16-bit PCM.
 *
 * The AudioContext is constructed at 16 kHz, so the browser has already
 * resampled for us by the time audio reaches here; all this does is buffer
 * 128-sample render quanta up to a chunk size worth sending over the wire,
 * and report a level so the UI can show who is talking.
 */
const FRAME = 1600; // 100 ms at 16 kHz

class PCM16Worklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(FRAME);
    this._n = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    // No input connected yet (or the track ended); keep the node alive.
    if (!ch) return true;

    let read = 0;
    while (read < ch.length) {
      const take = Math.min(FRAME - this._n, ch.length - read);
      this._buf.set(ch.subarray(read, read + take), this._n);
      this._n += take;
      read += take;

      if (this._n === FRAME) {
        const pcm = new Int16Array(FRAME);
        let sumSq = 0;
        for (let i = 0; i < FRAME; i++) {
          const s = Math.max(-1, Math.min(1, this._buf[i]));
          sumSq += s * s;
          // Asymmetric scaling: Int16 range is -32768..32767.
          pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        this.port.postMessage(
          { pcm: pcm.buffer, rms: Math.sqrt(sumSq / FRAME) },
          [pcm.buffer],
        );
        this._n = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm16', PCM16Worklet);
