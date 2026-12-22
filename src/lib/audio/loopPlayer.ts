/**
 * Sample-accurate loop playback for the editor.
 *
 * WaveSurfer plays through an <audio> element, and looping that from JavaScript
 * restarts the region whenever a `timeupdate` happens to notice the end has
 * passed: late by a different amount every pass, then a seek. Even
 * `media.loop = true` leaves the browser a small, uneven gap at the wrap.
 *
 * Here one span is an `AudioBufferSourceNode` with `loop`, `loopStart` and
 * `loopEnd`: the audio thread wraps on the exact sample, with no JavaScript in the
 * way. Several spans (Normalize's or EQ's parts) are scheduled on the context's
 * clock, each starting on the sample the one before ends. WaveSurfer is left to
 * draw; the editor moves its cursor from `position()`.
 *
 * Takes are the same audio, one heard at a time: the preview and the file, for
 * Hear original. They all play in step, and a switch is a crossfade, as in ABPlayer.
 */
import type { Span } from './cuts';

/** Seconds of fade out and in where one part meets the next, so the join doesn't click. */
const JOIN_FADE = 0.005;
/** Hear original's crossfade, as in ABPlayer. */
const CROSSFADE = 0.01;
/** Several parts are scheduled this many seconds ahead, topped up every TICK_MS. */
const LOOKAHEAD = 0.5;
const TICK_MS = 100;
/** Seconds: a loop or a part shorter than this is left out. */
const MIN_SPAN = 0.005;

/**
 * The spans to loop, in frames, in time order. Spans that overlap or touch are joined,
 * so no join fades in the middle of the sound. Clipped to the file, and spans under 5 ms
 * are left out.
 */
export function loopLayout(spans: readonly Span[], frames: number, sampleRate: number): Span[] {
    const parts: Span[] = [];
    for (const span of [...spans].sort((a, b) => a.start - b.start)) {
        const start = Math.max(0, Math.round(span.start * sampleRate));
        const end = Math.min(frames, Math.round(span.end * sampleRate));
        if (end <= start) continue;
        const last = parts.at(-1);
        if (last && start <= last.end) last.end = Math.max(last.end, end);
        else parts.push({ start, end });
    }
    const min = Math.round(MIN_SPAN * sampleRate);
    return parts.filter(p => p.end - p.start >= min);
}

/** Where parts play from for a play or a click at `frame`: there inside a part, else the next part's start, and after the last the first. */
export function partsStart(parts: readonly Span[], frame: number): { index: number; frame: number } {
    const inside = parts.findIndex(p => frame >= p.start && frame < p.end);
    if (inside >= 0) return { index: inside, frame };
    const after = parts.findIndex(p => p.start > frame);
    const index = Math.max(0, after);
    return { index, frame: parts[index].start };
}

export class LoopPlayer {
    private ctx: AudioContext | null = null;
    /** The start ramp, the stop fade and the editor's fades. */
    private master: GainNode | null = null;
    /** One per take: which one is heard. */
    private takeGains: GainNode[] = [];
    private sources = new Set<AudioBufferSourceNode>();
    private takes: AudioBuffer[] = [];
    private heard = 0;
    /** Seconds, as asked for: a seek starts over from them. */
    private spans: Span[] = [];
    /** Frames: one span the node loops itself, or several played in turn. */
    private parts: Span[] = [];
    /** From play(), a start before the loop plays in to it. From playParts(), it goes to the next part. */
    private playIn = true;
    /** One span: context time and buffer position of the last anchor. position() counts from here. */
    private anchorTime = 0;
    private anchorPos = 0;
    /** Several parts: what is scheduled, in seconds, and the next part to schedule. */
    private segments: { when: number; pos: number; dur: number }[] = [];
    private next = { index: 0, frame: 0, when: 0 };
    private timer: ReturnType<typeof setInterval> | null = null;
    /**
     * True from the moment play() is called, not once the context has resumed:
     * the editor must be able to tell, synchronously, that the looper owns the
     * transport. A stop() during the resume cancels the start (the token moves on).
     */
    private active = false;
    private token = 0;

    get isPlaying() { return this.active; }
    /** Playing Normalize's or EQ's parts, not a selection. */
    get playsParts() { return this.active && !this.playIn; }

    private get rate() { return this.takes[0]?.sampleRate ?? 48000; }

    private context(): AudioContext {
        if (!this.ctx || this.ctx.state === 'closed') this.ctx = new AudioContext();
        return this.ctx;
    }

    /** Plays `buffer` from `offset`, wrapping `[loopStart, loopEnd)` until stopped. */
    play(buffer: AudioBuffer, loopStart: number, loopEnd: number, offset = loopStart) {
        return this.start([buffer], [{ start: loopStart, end: loopEnd }], offset, true, 0);
    }

    /**
     * Plays `spans` of `takes` one after the other from `offset`, and from the last back to
     * the first, until stopped. From outside the spans it starts at the next one. `heard` is
     * the take heard first.
     */
    playParts(takes: AudioBuffer[], spans: readonly Span[], offset: number, heard = 0) {
        return this.start(takes, spans, offset, false, heard);
    }

    private async start(takes: AudioBuffer[], spans: readonly Span[], offset: number, playIn: boolean, heard: number) {
        this.release(0);
        const token = ++this.token;
        this.active = true;
        this.takes = takes;
        this.heard = heard;
        this.spans = [...spans];
        this.playIn = playIn;
        this.parts = loopLayout(spans, takes[0].length, this.rate);
        if (!this.parts.length) this.parts = [{ start: 0, end: takes[0].length }];
        const frame = Math.round(offset * this.rate);
        // One span from play(): before the loop it plays in (the node only wraps at loopEnd), past it from the start.
        const [first] = this.parts;
        const from = this.parts.length === 1 && playIn
            ? { index: 0, frame: frame >= 0 && frame < first.end ? frame : first.start }
            : partsStart(this.parts, frame);
        this.anchorPos = from.frame / this.rate;

        const ctx = this.context();
        if (ctx.state === 'suspended') {
            try { await ctx.resume(); } catch { /* the start below still tries */ }
        }
        if (token !== this.token) return;

        const now = ctx.currentTime;
        const master = ctx.createGain();
        master.connect(ctx.destination);
        // A 5 ms ramp in on the first start only: a wrap or a join stays untouched by it.
        master.gain.setValueAtTime(0, now);
        master.gain.linearRampToValueAtTime(1, now + 0.005);
        this.master = master;
        this.takeGains = takes.map((_, i) => {
            const gain = ctx.createGain();
            gain.gain.value = i === heard ? 1 : 0;
            gain.connect(master);
            return gain;
        });

        // setLoop may have moved a single loop during the resume.
        if (this.parts.length === 1) {
            const [part] = this.parts;
            takes.forEach((take, i) => {
                const source = ctx.createBufferSource();
                source.buffer = take;
                source.loop = true;
                source.loopStart = part.start / this.rate;
                source.loopEnd = part.end / this.rate;
                source.connect(this.takeGains[i]);
                source.start(now, this.anchorPos);
                this.sources.add(source);
            });
            this.anchorTime = now;
        } else {
            this.next = { ...from, when: now };
            this.schedule();
            this.timer = setInterval(() => this.schedule(), TICK_MS);
        }
    }

    /** Several parts: schedules them up to LOOKAHEAD ahead, each with its join fades, every take in step. */
    private schedule() {
        const ctx = this.ctx;
        if (!ctx || !this.master || !this.active) return;
        // A timer held up past the schedule: go on from now rather than start parts in the past.
        if (this.next.when < ctx.currentTime) this.next.when = ctx.currentTime;
        while (this.next.when < ctx.currentTime + LOOKAHEAD) {
            const { index, frame, when } = this.next;
            const part = this.parts[index];
            const pos = frame / this.rate, dur = (part.end - frame) / this.rate;
            const fade = Math.min(JOIN_FADE, dur / 2);
            this.takes.forEach((take, i) => {
                const gain = ctx.createGain();
                gain.gain.setValueAtTime(0, when);
                gain.gain.linearRampToValueAtTime(1, when + fade);
                gain.gain.setValueAtTime(1, when + dur - fade);
                gain.gain.linearRampToValueAtTime(0, when + dur);
                gain.connect(this.takeGains[i]);
                const source = ctx.createBufferSource();
                source.buffer = take;
                source.connect(gain);
                source.onended = () => { source.disconnect(); gain.disconnect(); this.sources.delete(source); };
                source.start(when, pos, dur);
                this.sources.add(source);
            });
            this.segments.push({ when, pos, dur });
            const following = (index + 1) % this.parts.length;
            this.next = { index: following, frame: this.parts[following].start, when: when + dur };
        }
        const now = ctx.currentTime;
        while (this.segments.length > 1 && this.segments[0].when + this.segments[0].dur <= now) this.segments.shift();
    }

    /** Moves a selection's loop points while playing; the audio thread picks them up on its next block. */
    setLoop(loopStart: number, loopEnd: number) {
        if (!this.active || !this.playIn || !this.takes.length) return;
        const [part] = loopLayout([{ start: loopStart, end: loopEnd }], this.takes[0].length, this.rate);
        if (!part || (part.start === this.parts[0].start && part.end === this.parts[0].end)) return;
        this.reanchor();
        this.spans = [{ start: loopStart, end: loopEnd }];
        this.moveLoop(part);
    }

    /** One span: new loop points for the nodes. Past the new end the node wraps straight to the start. */
    private moveLoop(part: Span) {
        this.parts = [part];
        for (const source of this.sources) {
            source.loopStart = part.start / this.rate;
            source.loopEnd = part.end / this.rate;
        }
        if (this.anchorPos >= part.end / this.rate) this.anchorPos = part.start / this.rate;
    }

    /**
     * New parts while they play (a part dragged). With several parts before and after,
     * what is scheduled plays out and the parts after it follow the new ones. One part
     * before and after: its loop points move. Anything else starts over from where it is.
     */
    setParts(spans: readonly Span[]) {
        if (!this.active || this.playIn) return;
        const parts = loopLayout(spans, this.takes[0].length, this.rate);
        if (JSON.stringify(parts) === JSON.stringify(this.parts)) return;
        const last = this.segments.at(-1);
        if (parts.length > 1 && this.parts.length > 1 && last) {
            this.spans = [...spans];
            this.parts = parts;
            const end = Math.round((last.pos + last.dur) * this.rate);
            const index = Math.max(0, parts.findIndex(p => p.start >= end));
            this.next = { index, frame: parts[index].start, when: this.next.when };
            return;
        }
        const at = this.position();
        const frame = Math.round(at * this.rate);
        if (parts.length === 1 && this.parts.length === 1 && this.master && frame >= parts[0].start && frame < parts[0].end) {
            this.reanchor();
            this.spans = [...spans];
            this.moveLoop(parts[0]);
            return;
        }
        void this.start(this.takes, spans, at, false, this.heard);
    }

    /** Jumps to `time` (a click on the wave), keeping the loop. In parts, from outside them it goes to the next. */
    seek(time: number) {
        if (!this.active || !this.takes.length) return;
        void this.start(this.takes, this.spans, time, this.playIn, this.heard);
    }

    /** The take to hear, crossfaded in while playing. */
    hear(index: number) {
        this.heard = index;
        const ctx = this.ctx;
        if (!ctx) return;
        const now = ctx.currentTime;
        this.takeGains.forEach((gain, i) => {
            gain.gain.cancelScheduledValues(now);
            gain.gain.setValueAtTime(gain.gain.value, now);
            gain.gain.linearRampToValueAtTime(i === index ? 1 : 0, now + CROSSFADE);
        });
    }

    /** Where in the buffer the audio is now, in seconds. */
    position(): number {
        const ctx = this.ctx;
        if (!ctx || !this.master) return this.anchorPos;
        const now = ctx.currentTime;
        if (this.parts.length > 1) {
            const segment = this.segments.find(s => now < s.when + s.dur) ?? this.segments.at(-1);
            if (!segment) return this.anchorPos;
            return segment.pos + Math.min(Math.max(0, now - segment.when), segment.dur);
        }
        const loopStart = this.parts[0].start / this.rate, loopEnd = this.parts[0].end / this.rate;
        const pos = this.anchorPos + (now - this.anchorTime);
        if (pos < loopEnd) return pos;
        return loopStart + ((pos - loopEnd) % (loopEnd - loopStart));
    }

    private reanchor() {
        if (!this.ctx || !this.master) return;
        this.anchorPos = this.position();
        this.anchorTime = this.ctx.currentTime;
    }

    /** Level from the editor's fades. Smoothed over a few ms so a frame step doesn't click. */
    setVolume(v: number) {
        if (!this.master || !this.ctx) return;
        this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.003);
    }

    /** Stops, fading out over `fade` seconds (10 ms by default) so it doesn't pop. */
    stop(fade = 0.01) {
        this.token++;
        this.active = false;
        this.release(fade);
    }

    private release(fade: number) {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        const ctx = this.ctx, master = this.master;
        if (!ctx || !master) return;
        this.reanchor();
        const now = ctx.currentTime;
        master.gain.cancelScheduledValues(now);
        master.gain.setValueAtTime(master.gain.value, now);
        master.gain.linearRampToValueAtTime(0, now + fade);
        for (const source of this.sources) {
            try { source.stop(now + fade + 0.005); } catch { /* already stopped */ }
        }
        // Parts scheduled ahead never start: their ended event can't be counted on to clean up.
        setTimeout(() => master.disconnect(), (fade + 0.05) * 1000);
        this.sources.clear();
        this.master = null;
        this.takeGains = [];
        this.segments = [];
    }

    dispose() {
        this.stop(0);
        void this.ctx?.close().catch(() => { /* already closed */ });
        this.ctx = null;
        this.takes = [];
    }
}
