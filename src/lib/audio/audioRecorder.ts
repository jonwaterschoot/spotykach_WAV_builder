import { appStorage } from '../../utils/storageNamespace';
import { loadRecorderWorklet, RECORDER_PROCESSOR, type RecorderMessage } from './recorderWorklet';

/**
 * Live recording from an input device (`getUserMedia`): a microphone, an audio
 * interface, a hardware loopback or a virtual cable. Takes stay in RAM as a list
 * of float32 blocks at the context's rate; only the range a cut needs is ever
 * copied out, so a 5-minute take is never held twice.
 */

export type ChannelMode = 'stereo' | 'left' | 'right' | 'sum';

export const CHANNEL_MODES: { id: ChannelMode; label: string }[] = [
    { id: 'stereo', label: 'Stereo (1+2)' },
    { id: 'left', label: 'Mono (L)' },
    { id: 'right', label: 'Mono (R)' },
    { id: 'sum', label: 'Mono (L+R)' },
];

/** Blocks the worklet posts per second: the meter's rate and the coarse waveform's resolution. */
const BLOCKS_PER_SECOND = 40;

/** Length caps. RAM is about 23 MB a minute in stereo. */
export const TAKE_LIMIT_SECONDS = { desktop: 300, phone: 120 };
/** The cap warning shows this many seconds before the auto-stop. */
export const TAKE_LIMIT_WARNING_SECONDS = 30;

/** A sample at or above this is counted as clipped. ADCs report a clipped sample as ±1.0. */
export const CLIP_LEVEL = 0.999;

/** Fade length at both ends of a cut with de-click on. */
const DECLICK_SECONDS = 0.005;

/** One recording: blocks of float32 per channel, one channel for the mono modes. */
export class Take {
    private blocks: Float32Array[][] = [];
    private offsets: number[] = [];
    /** Lowest and highest sample of each block over its channels: the coarse waveform. */
    private mins: number[] = [];
    private maxs: number[] = [];
    length = 0;
    readonly sampleRate: number;
    readonly channels: 1 | 2;
    private readonly blockFrames: number;

    constructor(sampleRate: number, channels: 1 | 2, blockFrames: number) {
        this.sampleRate = sampleRate;
        this.channels = channels;
        this.blockFrames = blockFrames;
    }

    get duration() { return this.length / this.sampleRate; }

    append(channels: Float32Array[]) {
        const n = channels[0].length;
        if (!n) return;
        let min = 0, max = 0;
        for (const ch of channels) {
            for (let i = 0; i < n; i++) {
                const v = ch[i];
                if (v < min) min = v;
                else if (v > max) max = v;
            }
        }
        this.blocks.push(channels);
        this.offsets.push(this.length);
        this.mins.push(min);
        this.maxs.push(max);
        this.length += n;
    }

    /** Index of the block holding `frame`. */
    private blockAt(frame: number): number {
        let lo = 0, hi = this.offsets.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.offsets[mid] <= frame) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }

    /** Frames `[start, end)` as a stereo buffer at the take's rate. A mono take fills both sides. */
    copy(start: number, end: number): AudioBuffer {
        start = Math.max(0, Math.min(this.length, Math.round(start)));
        end = Math.max(start, Math.min(this.length, Math.round(end)));
        const out = new AudioBuffer({ length: Math.max(1, end - start), numberOfChannels: 2, sampleRate: this.sampleRate });
        const left = out.getChannelData(0);
        const right = out.getChannelData(1);
        for (let i = this.blockAt(start), frame = start; frame < end && i < this.blocks.length; i++) {
            const block = this.blocks[i];
            const from = frame - this.offsets[i];
            const to = Math.min(block[0].length, end - this.offsets[i]);
            left.set(block[0].subarray(from, to), frame - start);
            right.set((block[1] ?? block[0]).subarray(from, to), frame - start);
            frame += to - from;
        }
        return out;
    }

    /**
     * Frames `[start, end)` folded to one channel (the mean of both sides), at the
     * take's rate: half the memory of `copy`, for analysis such as finding hits.
     */
    mono(start: number, end: number): Float32Array {
        start = Math.max(0, Math.min(this.length, Math.round(start)));
        end = Math.max(start, Math.min(this.length, Math.round(end)));
        const out = new Float32Array(end - start);
        for (let i = this.blockAt(start), frame = start; frame < end && i < this.blocks.length; i++) {
            const [left, right] = this.blocks[i];
            const from = frame - this.offsets[i];
            const to = Math.min(left.length, end - this.offsets[i]);
            const at = frame - start;
            if (right) for (let j = from; j < to; j++) out[at + j - from] = (left[j] + right[j]) / 2;
            else out.set(left.subarray(from, to), at);
            frame += to - from;
        }
        return out;
    }

    /** The waveform of `[start, end)` in `columns` columns: lowest and highest sample of each. */
    peaks(start: number, end: number, columns: number): { min: Float32Array; max: Float32Array } {
        const min = new Float32Array(columns);
        const max = new Float32Array(columns);
        if (end <= start || !this.length || columns < 1) return { min, max };
        const per = (end - start) / columns;
        const last = columns - 1;

        if (per >= 2 * this.blockFrames) {
            // Zoomed out: one block lands in one column.
            for (let i = this.blockAt(start); i < this.blocks.length && this.offsets[i] < end; i++) {
                const col = Math.min(last, Math.max(0, Math.floor((this.offsets[i] - start) / per)));
                if (this.mins[i] < min[col]) min[col] = this.mins[i];
                if (this.maxs[i] > max[col]) max[col] = this.maxs[i];
            }
            return { min, max };
        }

        for (let i = this.blockAt(start); i < this.blocks.length && this.offsets[i] < end; i++) {
            const off = this.offsets[i];
            const block = this.blocks[i];
            const from = Math.max(0, start - off);
            const to = Math.min(block[0].length, end - off);
            for (const ch of block) {
                for (let j = from; j < to; j++) {
                    const col = Math.min(last, Math.floor((off + j - start) / per));
                    const v = ch[j];
                    if (v < min[col]) min[col] = v;
                    if (v > max[col]) max[col] = v;
                }
            }
        }
        return { min, max };
    }
}

/**
 * Frames `[start, end)` of `take` as a 48 kHz stereo buffer, with a 5 ms fade at
 * both ends when `declick` is on. `fadeIn` false leaves the start alone, for a
 * hit that already starts on a zero crossing and whose attack a fade would soften.
 */
export async function extractCut(take: Take, start: number, end: number, declick: boolean, fadeIn = true): Promise<AudioBuffer> {
    const { audioProcessor } = await import('./audioProcessor');
    let buffer = await audioProcessor.resample(take.copy(start, end), 48000);
    if (declick) buffer = await audioProcessor.applyFades(buffer, fadeIn ? DECLICK_SECONDS : 0, DECLICK_SECONDS);
    return buffer;
}

// --- Input preferences: the device id and a channel mode per device, never a label.

const DEVICE_KEY = 'record_input_device';
const MODES_KEY = 'record_channel_modes';

export const loadInputDevice = (): string | undefined => appStorage.getItem(DEVICE_KEY) ?? undefined;
export const saveInputDevice = (deviceId: string) => appStorage.setItem(DEVICE_KEY, deviceId);

const loadModes = (): Record<string, ChannelMode> => {
    try { return JSON.parse(appStorage.getItem(MODES_KEY) ?? '{}') ?? {}; } catch { return {}; }
};

export function loadChannelMode(deviceId: string): ChannelMode {
    const mode = loadModes()[deviceId];
    return CHANNEL_MODES.some(m => m.id === mode) ? mode : 'stereo';
}

export function saveChannelMode(deviceId: string, mode: ChannelMode) {
    appStorage.setItem(MODES_KEY, JSON.stringify({ ...loadModes(), [deviceId]: mode }));
}

// --- Support and permission

/** Why recording can't work in this browser, or null when it can. */
export function recordingUnsupportedReason(): string | null {
    if (typeof window === 'undefined') return 'No browser window.';
    if (!window.isSecureContext) return 'Recording needs a secure connection. Open the app over https or on localhost.';
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') {
        return 'This browser can’t record. Use Chrome or Edge on a computer, Chrome on Android, or Safari on iPhone.';
    }
    return null;
}

/** True when the browser already allows the microphone, so opening it shows no prompt. */
export async function microphoneAllowed(): Promise<boolean> {
    try {
        const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        return status.state === 'granted';
    } catch {
        return false;
    }
}

/** An input error as `[what failed] + [how to fix it]`. */
export function describeInputError(error: unknown): string {
    const name = error instanceof DOMException || error instanceof Error ? error.name : '';
    switch (name) {
        case 'NotAllowedError':
        case 'SecurityError':
            return 'Microphone access is blocked. Allow it in the site settings (the icon left of the address bar), then try again.';
        case 'NotFoundError':
        case 'OverconstrainedError':
            return 'No audio input found. Connect a microphone or interface, then try again.';
        case 'NotReadableError':
        case 'AbortError':
            return 'The input couldn’t be opened. Close other apps that use it, or pick another input.';
        default:
            return `The input couldn’t be opened (${error instanceof Error ? error.message : String(error)}). Try again or pick another input.`;
    }
}

/** An `open()` overtaken by a later `open()` or by `closeInput()`. Its stream is already stopped. */
export class InputSuperseded extends Error {
    constructor() { super('Input open superseded'); this.name = 'InputSuperseded'; }
}

export interface InputDevice { deviceId: string; label: string }

/** Audio inputs. Labels are empty until the microphone has been allowed once. */
export async function listInputs(): Promise<InputDevice[]> {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all
        .filter(d => d.kind === 'audioinput')
        .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Input ${i + 1}` }));
}

export interface OpenInput {
    deviceId: string;
    label: string;
    sampleRate: number;
}

export interface RecorderCallbacks {
    /** Input peaks (0 to 1) per channel, about 40 times a second, recording or not. */
    onLevel?: (left: number, right: number) => void;
    /** The take grew. */
    onProgress?: (take: Take) => void;
    /**
     * The input went away: unplugged or permission revoked (`ended`), or paused by
     * the system (`muted`: on a phone, a call or a hidden tab). A take in progress
     * is already stopped and kept.
     */
    onInputLost?: (reason: 'ended' | 'muted', wasRecording: boolean) => void;
    /** The take reached its length cap and is stopped. */
    onLimitReached?: () => void;
}

export class AudioRecorder {
    private ctx: AudioContext | null = null;
    private stream: MediaStream | null = null;
    private source: MediaStreamAudioSourceNode | null = null;
    private node: AudioWorkletNode | null = null;
    private blockFrames = 0;
    private monitoring = false;
    private mode: ChannelMode = 'stereo';
    private take: Take | null = null;
    /** Blocks still go to the take between `stop()` and the worklet's last block. */
    private collecting = false;
    private recording = false;
    private stopping: Promise<Take | null> | null = null;
    private onStopped: (() => void) | null = null;
    private limitFrames = Infinity;
    private wakeLock: WakeLockSentinel | null = null;
    /** Counts opens and closes, so a slow `open()` can tell it was overtaken. */
    private openToken = 0;

    callbacks: RecorderCallbacks = {};

    get isOpen() { return this.stream !== null; }
    get isRecording() { return this.recording; }

    /** The context for capture and for auditioning a take. Lives until `dispose()`. */
    context(): AudioContext {
        if (!this.ctx || this.ctx.state === 'closed') this.ctx = new AudioContext();
        return this.ctx;
    }

    /**
     * Opens `deviceId`, or the default input when it is gone. Asks for permission
     * when the browser hasn't granted it yet. Voice processing is off: echo
     * cancellation and noise suppression sum to mono and clip transients, and auto
     * gain pumps.
     */
    async open(deviceId?: string): Promise<OpenInput> {
        this.closeInput();
        const token = this.openToken;
        const overtaken = (stream: MediaStream) => {
            if (token === this.openToken) return false;
            stream.getTracks().forEach(t => t.stop());
            return true;
        };
        const constraints = (id?: string): MediaStreamConstraints => ({
            audio: {
                ...(id ? { deviceId: { exact: id } } : {}),
                channelCount: { ideal: 2 },
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
            },
            video: false,
        });

        let stream: MediaStream;
        try {
            stream = await navigator.mediaDevices.getUserMedia(constraints(deviceId));
        } catch (e) {
            const gone = e instanceof DOMException && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError');
            if (!deviceId || !gone) throw e;
            stream = await navigator.mediaDevices.getUserMedia(constraints());
        }
        if (overtaken(stream)) throw new InputSuperseded();

        // A new context after the stream: on iOS, opening the microphone switches
        // the audio session, and a context made before it can run at the wrong rate.
        if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
        this.ctx = null;
        const ctx = this.context();
        try {
            await loadRecorderWorklet(ctx);
        } catch (e) {
            // A later open may have closed this context under the load.
            if (overtaken(stream)) throw new InputSuperseded();
            stream.getTracks().forEach(t => t.stop());
            throw e;
        }
        if (overtaken(stream)) throw new InputSuperseded();
        void ctx.resume().catch(() => { /* resumed again on Record */ });

        this.blockFrames = Math.round(ctx.sampleRate / BLOCKS_PER_SECOND);
        const node = new AudioWorkletNode(ctx, RECORDER_PROCESSOR, {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            channelCount: 2,
            channelCountMode: 'explicit',
            channelInterpretation: 'speakers',
            processorOptions: { blockFrames: this.blockFrames },
        });
        node.port.onmessage = (e: MessageEvent<RecorderMessage>) => this.receive(e.data);
        const source = ctx.createMediaStreamSource(stream);
        source.connect(node);
        // The processor writes nothing. Connected, the graph keeps pulling it.
        node.connect(ctx.destination);

        this.stream = stream;
        this.source = source;
        this.node = node;
        this.monitoring = false;

        const track = stream.getAudioTracks()[0];
        track.addEventListener('ended', () => void this.lose(stream, 'ended'));
        track.addEventListener('mute', () => void this.lose(stream, 'muted'));

        const settings = track.getSettings();
        return { deviceId: settings.deviceId ?? deviceId ?? '', label: track.label, sampleRate: ctx.sampleRate };
    }

    /** Stops the input and the browser's recording indicator. The context stays for audition. */
    closeInput() {
        this.openToken++;
        this.recording = false;
        this.collecting = false;
        this.releaseWakeLock();
        document.removeEventListener('visibilitychange', this.onVisibility);
        this.stream?.getTracks().forEach(t => t.stop());
        this.source?.disconnect();
        if (this.node) {
            this.node.port.onmessage = null;
            this.node.disconnect();
        }
        this.stream = null;
        this.source = null;
        this.node = null;
        this.monitoring = false;
    }

    dispose() {
        this.closeInput();
        this.take = null;
        if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
        this.ctx = null;
    }

    /** Plays the input through the speakers. Off on every open: it can feed back. */
    setMonitor(on: boolean) {
        if (!this.source || !this.ctx || on === this.monitoring) return;
        if (on) this.source.connect(this.ctx.destination);
        else this.source.disconnect(this.ctx.destination);
        this.monitoring = on;
    }

    /** Starts a new take. The mono modes keep one channel in RAM. */
    start(mode: ChannelMode, limitSeconds: number): Take {
        if (!this.node || !this.ctx) throw new Error('No input open');
        void this.ctx.resume().catch(() => { /* the meter shows it stays silent */ });
        this.mode = mode;
        this.take = new Take(this.ctx.sampleRate, mode === 'stereo' ? 2 : 1, this.blockFrames);
        this.limitFrames = Math.round(limitSeconds * this.ctx.sampleRate);
        this.collecting = true;
        this.recording = true;
        this.node.port.postMessage('start');
        void this.holdWakeLock();
        document.addEventListener('visibilitychange', this.onVisibility);
        return this.take;
    }

    /** Stops the take and resolves with it once the worklet has sent its last block. */
    stop(): Promise<Take | null> {
        if (this.stopping) return this.stopping;
        if (!this.recording) return Promise.resolve(this.take);
        this.recording = false;
        this.stopping = new Promise<void>(resolve => {
            // A suspended or closed context never answers.
            const timer = window.setTimeout(resolve, 1000);
            this.onStopped = () => { window.clearTimeout(timer); resolve(); };
            this.node?.port.postMessage('stop');
        }).then(() => {
            this.onStopped = null;
            this.collecting = false;
            this.stopping = null;
            this.releaseWakeLock();
            document.removeEventListener('visibilitychange', this.onVisibility);
            return this.take;
        });
        return this.stopping;
    }

    private receive(m: RecorderMessage) {
        this.callbacks.onLevel?.(m.peakL, m.peakR);
        if (m.l && m.r && this.collecting && this.take) {
            this.take.append(this.channelsFor(m.l, m.r));
            this.callbacks.onProgress?.(this.take);
            if (this.recording && this.take.length >= this.limitFrames) {
                void this.stop().then(() => this.callbacks.onLimitReached?.());
            }
        }
        if (m.type === 'stopped') this.onStopped?.();
    }

    private channelsFor(left: Float32Array, right: Float32Array): Float32Array[] {
        switch (this.mode) {
            case 'left': return [left];
            case 'right': return [right];
            case 'sum':
                for (let i = 0; i < left.length; i++) left[i] = (left[i] + right[i]) * 0.5;
                return [left];
            default: return [left, right];
        }
    }

    private async lose(stream: MediaStream, reason: 'ended' | 'muted') {
        if (stream !== this.stream) return;
        const wasRecording = this.recording;
        // A muted track that isn't recording just reads silence until it unmutes.
        if (reason === 'muted' && !wasRecording) return;
        if (wasRecording) await this.stop();
        if (reason === 'ended') this.closeInput();
        this.callbacks.onInputLost?.(reason, wasRecording);
    }

    // The screen lock stops the microphone on phones. Browsers drop the lock when
    // the tab is hidden, so it is taken again when the tab comes back.
    private async holdWakeLock() {
        try {
            const lock = await navigator.wakeLock?.request('screen');
            if (!lock) return;
            if (this.recording) this.wakeLock = lock;
            else void lock.release();
        } catch {
            this.wakeLock = null;
        }
    }

    private releaseWakeLock() {
        void this.wakeLock?.release().catch(() => { /* already released */ });
        this.wakeLock = null;
    }

    private onVisibility = () => {
        if (document.visibilityState === 'visible' && this.recording) void this.holdWakeLock();
    };
}
