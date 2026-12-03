import { appStorage } from '../../utils/storageNamespace';
import { loadRecorderWorklet, RECORDER_PROCESSOR, type RecorderMessage } from './recorderWorklet';

/**
 * Live recording from an input device (`getUserMedia`): a microphone, an audio
 * interface, a hardware loopback or a virtual cable. Or from a share
 * (`getDisplayMedia`): a tab's audio, or the system's with a whole screen.
 * Takes stay in RAM as a list of float32 blocks at the context's rate; only the
 * range a cut needs is ever copied out, so a 5-minute take is never held twice.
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

/** Start at sound: a take waits for a block whose peak reaches this, in dBFS. */
export const START_THRESHOLD_DB = -40;
/** Start at sound keeps this much from before the block that started it, so a soft attack isn't cut. */
export const PRE_ROLL_SECONDS = 0.25;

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

/** An input device, or a share of a tab, window or screen. */
export type InputSource = 'device' | 'display';
/** A share's stand-in for a device id: its channel mode is kept under it. */
export const DISPLAY_SOURCE = 'display';
const SOURCE_KEY = 'record_input_source';

export const loadInputSource = (): InputSource =>
    appStorage.getItem(SOURCE_KEY) === 'display' && shareAudioSupported() ? 'display' : 'device';
export const saveInputSource = (source: InputSource) => appStorage.setItem(SOURCE_KEY, source);

const AT_SOUND_KEY = 'record_start_at_sound';
export const loadStartAtSound = () => appStorage.getItem(AT_SOUND_KEY) === '1';
export const saveStartAtSound = (on: boolean) => appStorage.setItem(AT_SOUND_KEY, on ? '1' : '0');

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

/**
 * Chromium on a computer can share a tab's audio. `userAgentData` is in Chromium
 * only: Firefox and Safari have `getDisplayMedia` but share no audio. Phones have
 * no share picker.
 */
export const shareAudioSupported = () =>
    typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function' && 'userAgentData' in navigator;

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

/** What was shared: a tab, a window or a whole screen. */
export type ShareSurface = 'browser' | 'window' | 'monitor';

/** A share that came without audio: its audio box wasn't ticked, or the surface has none on this system. */
export class NoShareAudio extends Error {
    readonly surface: ShareSurface | undefined;
    constructor(surface: ShareSurface | undefined) {
        super('The share has no audio');
        this.name = 'NoShareAudio';
        this.surface = surface;
    }
}

/** A share error as `[what failed] + [how to fix it]`. */
export function describeShareError(error: unknown): string {
    if (error instanceof NoShareAudio) {
        return error.surface === 'browser'
            ? 'The tab was shared without its audio. Share it again and leave its audio option ticked.'
            : 'The share has no audio. Share a tab, or share the whole screen and tick its system audio option: Windows and ChromeOS have it, a Mac only on recent versions, Linux not at all.';
    }
    const name = error instanceof DOMException || error instanceof Error ? error.name : '';
    switch (name) {
        case 'NotAllowedError':
            return 'Nothing was shared. Choose a tab or screen in Chrome’s picker, then Share.';
        case 'InvalidStateError':
            return 'Chrome only opens its share picker right after a click. Click Choose what to share.';
        default:
            return `The share couldn’t start (${error instanceof Error ? error.message : String(error)}). Try again, or share a tab.`;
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
    source: InputSource;
    /** `DISPLAY_SOURCE` for a share. */
    deviceId: string;
    label: string;
    sampleRate: number;
    /** A share's surface. */
    surface?: ShareSurface;
}

/** Chrome's share options, newer than TypeScript's DOM types. */
interface ShareOptions extends DisplayMediaStreamOptions {
    audio: MediaTrackConstraints & { suppressLocalAudioPlayback?: boolean };
    systemAudio?: 'include' | 'exclude';
    selfBrowserSurface?: 'include' | 'exclude';
    surfaceSwitching?: 'include' | 'exclude';
    monitorTypeSurfaces?: 'include' | 'exclude';
}

/** Voice processing off: echo cancellation and noise suppression sum to mono and clip transients, auto gain pumps. */
const RAW_AUDIO = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

export interface RecorderCallbacks {
    /** Input peaks (0 to 1) per channel, about 40 times a second, recording or not. */
    onLevel?: (left: number, right: number) => void;
    /** The take grew. */
    onProgress?: (take: Take) => void;
    /**
     * The input went away: unplugged, permission revoked or the share stopped
     * (`ended`), or paused by the system (`muted`: on a phone, a call or a hidden
     * tab). A take in progress is already stopped and kept.
     */
    onInputLost?: (reason: 'ended' | 'muted', wasRecording: boolean) => void;
    /** The take reached its length cap and is stopped. */
    onLimitReached?: () => void;
    /** A take started at sound has heard it: from here it records. */
    onSound?: () => void;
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
    /**
     * Start at sound, still silent: blocks go to `preRoll` instead of the take.
     * Stays set until the worklet's last block, so a block that arrives after
     * `stop()` can't start the take.
     */
    private waiting = false;
    private preRoll: Float32Array[][] = [];
    private preRollFrames = 0;
    private stopping: Promise<Take | null> | null = null;
    private onStopped: (() => void) | null = null;
    private limitFrames = Infinity;
    private wakeLock: WakeLockSentinel | null = null;
    /** Counts opens and closes, so a slow `open()` can tell it was overtaken. */
    private openToken = 0;

    callbacks: RecorderCallbacks = {};

    get isOpen() { return this.stream !== null; }
    /** True from `start()` to `stop()`, while waiting for a sound too. */
    get isRecording() { return this.recording; }
    get isWaiting() { return this.waiting && this.recording; }

    /** The context for capture and for auditioning a take. Lives until `dispose()`. */
    context(): AudioContext {
        if (!this.ctx || this.ctx.state === 'closed') this.ctx = new AudioContext();
        return this.ctx;
    }

    /**
     * Opens `deviceId`, or the default input when it is gone. Asks for permission
     * when the browser hasn't granted it yet.
     */
    async open(deviceId?: string): Promise<OpenInput> {
        this.closeInput();
        const token = this.openToken;
        const constraints = (id?: string): MediaStreamConstraints => ({
            audio: { ...(id ? { deviceId: { exact: id } } : {}), channelCount: { ideal: 2 }, ...RAW_AUDIO },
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
        const track = stream.getAudioTracks()[0];
        return this.attach(stream, token, {
            source: 'device', deviceId: track.getSettings().deviceId ?? deviceId ?? '', label: track.label,
        });
    }

    /**
     * Opens Chrome's share picker and keeps only the audio of what is picked: the
     * video track stops at once, and Chrome's sharing bar stays up while the audio
     * runs. Needs a click or key press just before. This app's own tab isn't
     * offered, so its playback never comes back in.
     */
    async openDisplay(): Promise<OpenInput> {
        this.closeInput();
        const token = this.openToken;
        const options: ShareOptions = {
            video: true,
            audio: { channelCount: { ideal: 2 }, ...RAW_AUDIO, suppressLocalAudioPlayback: false },
            systemAudio: 'include',
            selfBrowserSurface: 'exclude',
            surfaceSwitching: 'exclude',
            monitorTypeSurfaces: 'include',
        };
        const stream = await navigator.mediaDevices.getDisplayMedia(options);
        const video = stream.getVideoTracks()[0];
        const surface = video?.getSettings().displaySurface as ShareSurface | undefined;
        for (const t of stream.getVideoTracks()) {
            t.stop();
            stream.removeTrack(t);
        }
        if (stream.getAudioTracks().length === 0) {
            stream.getTracks().forEach(t => t.stop());
            throw new NoShareAudio(surface);
        }
        return this.attach(stream, token, { source: 'display', deviceId: DISPLAY_SOURCE, label: '', surface });
    }

    /** Feeds `stream` to the worklet in a new context, unless a later open or a close overtook it. */
    private async attach(stream: MediaStream, token: number, info: Omit<OpenInput, 'sampleRate'>): Promise<OpenInput> {
        const overtaken = () => {
            if (token === this.openToken) return false;
            stream.getTracks().forEach(t => t.stop());
            return true;
        };
        if (overtaken()) throw new InputSuperseded();

        // A new context after the stream: on iOS, opening the microphone switches
        // the audio session, and a context made before it can run at the wrong rate.
        if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
        this.ctx = null;
        const ctx = this.context();
        try {
            await loadRecorderWorklet(ctx);
        } catch (e) {
            // A later open may have closed this context under the load.
            if (overtaken()) throw new InputSuperseded();
            stream.getTracks().forEach(t => t.stop());
            throw e;
        }
        if (overtaken()) throw new InputSuperseded();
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
        // A share is never paused by the system the way a phone's microphone is.
        if (info.source === 'device') track.addEventListener('mute', () => void this.lose(stream, 'muted'));

        return { ...info, sampleRate: ctx.sampleRate };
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

    /**
     * Starts a new take. The mono modes keep one channel in RAM. With `atSound`
     * the take stays empty until the input reaches `START_THRESHOLD_DB`, then
     * begins `PRE_ROLL_SECONDS` before that block and calls `onSound`.
     */
    start(mode: ChannelMode, limitSeconds: number, atSound = false): Take {
        if (!this.node || !this.ctx) throw new Error('No input open');
        void this.ctx.resume().catch(() => { /* the meter shows it stays silent */ });
        this.mode = mode;
        this.take = new Take(this.ctx.sampleRate, mode === 'stereo' ? 2 : 1, this.blockFrames);
        this.limitFrames = Math.round(limitSeconds * this.ctx.sampleRate);
        this.waiting = atSound;
        this.preRoll = [];
        this.preRollFrames = 0;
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
            this.waiting = false;
            this.preRoll = [];
            this.preRollFrames = 0;
            this.stopping = null;
            this.releaseWakeLock();
            document.removeEventListener('visibilitychange', this.onVisibility);
            return this.take;
        });
        return this.stopping;
    }

    private receive(m: RecorderMessage) {
        this.callbacks.onLevel?.(m.peakL, m.peakR);
        if (m.l && m.r && this.collecting && this.waiting) {
            this.listen(m.peakL, m.peakR, m.l, m.r);
        } else if (m.l && m.r && this.collecting && this.take) {
            this.take.append(this.channelsFor(m.l, m.r));
            this.callbacks.onProgress?.(this.take);
            if (this.recording && this.take.length >= this.limitFrames) {
                void this.stop().then(() => this.callbacks.onLimitReached?.());
            }
        }
        if (m.type === 'stopped') this.onStopped?.();
    }

    /** Start at sound: keeps the pre-roll, and starts the take on a loud enough block. */
    private listen(peakL: number, peakR: number, left: Float32Array, right: Float32Array) {
        if (!this.recording || !this.take || !this.ctx) return;
        const peak = this.mode === 'left' ? peakL : this.mode === 'right' ? peakR : Math.max(peakL, peakR);
        const block = this.channelsFor(left, right);
        if (peak > 0 && 20 * Math.log10(peak) >= START_THRESHOLD_DB) {
            for (const kept of this.preRoll) this.take.append(kept);
            this.take.append(block);
            this.preRoll = [];
            this.preRollFrames = 0;
            this.waiting = false;
            this.callbacks.onSound?.();
            this.callbacks.onProgress?.(this.take);
            return;
        }
        this.preRoll.push(block);
        this.preRollFrames += block[0].length;
        const keep = PRE_ROLL_SECONDS * this.ctx.sampleRate;
        while (this.preRoll.length > 1 && this.preRollFrames - this.preRoll[0][0].length >= keep) {
            this.preRollFrames -= this.preRoll.shift()![0].length;
        }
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
        // Waiting for a sound counts as not recording: the take is still empty.
        const wasRecording = this.recording && !this.waiting;
        // A muted track that isn't recording just reads silence until it unmutes.
        if (reason === 'muted' && !wasRecording) return;
        if (this.recording) await this.stop();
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
