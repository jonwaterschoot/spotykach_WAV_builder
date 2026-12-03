/**
 * The audio-thread half of the recorder: an `AudioWorkletProcessor` that hands
 * the input to the page as raw float32, so a take is lossless (`MediaRecorder`
 * would encode Opus or AAC).
 *
 * It collects the input into blocks of about 25 ms. Each block posts the peak of
 * each channel for the meter, and while recording also the samples themselves
 * (transferred, not copied). The input always arrives as two channels: the node
 * is set to explicit stereo with speaker up-mixing, so a mono device lands on
 * both sides.
 *
 * The processor is plain JavaScript in a string, loaded from a Blob URL: a
 * worklet module can't import, and this way it needs nothing from the bundler
 * in dev or in the build.
 */

export const RECORDER_PROCESSOR = 'wav-builder-recorder';

/** What the processor posts. `l` and `r` come only while recording. */
export interface RecorderMessage {
    type: 'block' | 'stopped';
    peakL: number;
    peakR: number;
    l?: Float32Array;
    r?: Float32Array;
}

const SOURCE = `
class Recorder extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.size = options.processorOptions.blockFrames;
    this.l = new Float32Array(this.size);
    this.r = new Float32Array(this.size);
    this.fill = 0;
    this.recording = false;
    this.port.onmessage = (e) => {
      if (e.data === 'start') {
        // A take starts on a fresh block: the partial one is pre-roll.
        this.fill = 0;
        this.recording = true;
      } else if (e.data === 'stop') {
        this.post('stopped');
        this.recording = false;
      }
    };
  }

  post(type) {
    const n = this.fill;
    let peakL = 0, peakR = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(this.l[i]), b = Math.abs(this.r[i]);
      if (a > peakL) peakL = a;
      if (b > peakR) peakR = b;
    }
    if (this.recording) {
      const l = n === this.size ? this.l : this.l.slice(0, n);
      const r = n === this.size ? this.r : this.r.slice(0, n);
      this.port.postMessage({ type, peakL, peakR, l, r }, [l.buffer, r.buffer]);
      this.l = new Float32Array(this.size);
      this.r = new Float32Array(this.size);
    } else {
      this.port.postMessage({ type, peakL, peakR });
    }
    this.fill = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const l = input[0], r = input[1] || input[0];
    for (let i = 0; i < l.length;) {
      const n = Math.min(l.length - i, this.size - this.fill);
      this.l.set(l.subarray(i, i + n), this.fill);
      this.r.set(r.subarray(i, i + n), this.fill);
      this.fill += n;
      i += n;
      if (this.fill === this.size) this.post('block');
    }
    return true;
  }
}
registerProcessor('${RECORDER_PROCESSOR}', Recorder);
`;

let url: string | null = null;

/** Registers the processor with `ctx`. Kept as one Blob URL for the page's life. */
export function loadRecorderWorklet(ctx: BaseAudioContext): Promise<void> {
    url ??= URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' }));
    return ctx.audioWorklet.addModule(url);
}
