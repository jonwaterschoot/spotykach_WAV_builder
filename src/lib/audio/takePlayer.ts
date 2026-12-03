import type { Take } from './audioRecorder';

/** Seconds of the take copied per scheduled segment. */
const SEGMENT_SECONDS = 4;
/** Segments are queued this far ahead. Background tabs run timers once a second. */
const LOOKAHEAD_SECONDS = 1.5;

interface Segment { source: AudioBufferSourceNode; time: number; frame: number; frames: number }

/**
 * Plays part of a take without copying all of it. A range up to 4 s is one
 * buffer (looped on the sample when `loop` is on). A longer one is copied 4 s at
 * a time, each segment starting on the exact sample the previous one ends, so a
 * 5-minute take is never held twice.
 */
export class TakePlayer {
    private ctx: AudioContext | null = null;
    private take: Take | null = null;
    private from = 0;
    private to = 0;
    private loop = false;
    private nextFrame = 0;
    private nextTime = 0;
    private segments: Segment[] = [];
    private timer: number | null = null;
    private token = 0;

    /** Called when playback reaches the end of a range that doesn't loop. */
    onEnded: (() => void) | null = null;

    get isPlaying() { return this.ctx !== null; }

    async play(ctx: AudioContext, take: Take, from: number, to: number, loop: boolean) {
        this.stop();
        const token = ++this.token;
        if (ctx.state === 'suspended') {
            try { await ctx.resume(); } catch { /* the start below still tries */ }
        }
        if (token !== this.token) return;

        this.ctx = ctx;
        this.take = take;
        this.from = Math.max(0, Math.min(take.length, Math.round(from)));
        this.to = Math.max(this.from, Math.min(take.length, Math.round(to)));
        this.loop = loop;
        this.nextFrame = this.from;
        this.nextTime = ctx.currentTime + 0.03;
        if (this.to - this.from < 1) { this.stop(); return; }

        if (this.to - this.from <= SEGMENT_SECONDS * take.sampleRate) {
            const source = this.startSegment(this.from, this.to);
            source.loop = loop;
            if (loop) this.nextFrame = this.to;
            return;
        }
        this.schedule();
        this.timer = window.setInterval(() => this.schedule(), 250);
    }

    stop() {
        this.token++;
        if (this.timer !== null) window.clearInterval(this.timer);
        this.timer = null;
        for (const s of this.segments) {
            s.source.onended = null;
            try { s.source.stop(); } catch { /* not started */ }
            s.source.disconnect();
        }
        this.segments = [];
        this.ctx = null;
        this.take = null;
    }

    /** The take frame playing now, or null when stopped. */
    position(): number | null {
        if (!this.ctx || !this.take) return null;
        const now = this.ctx.currentTime;
        const rate = this.take.sampleRate;
        for (const s of this.segments) {
            const elapsed = now - s.time;
            if (elapsed < 0) return s.frame;
            if (s.source.loop) return s.frame + Math.floor((elapsed * rate) % s.frames);
            if (elapsed * rate < s.frames) return s.frame + Math.floor(elapsed * rate);
        }
        return null;
    }

    private startSegment(from: number, to: number): AudioBufferSourceNode {
        const ctx = this.ctx!;
        const source = ctx.createBufferSource();
        source.buffer = this.take!.copy(from, to);
        source.connect(ctx.destination);
        source.start(this.nextTime);
        const segment: Segment = { source, time: this.nextTime, frame: from, frames: to - from };
        this.segments.push(segment);
        source.onended = () => {
            this.segments = this.segments.filter(s => s !== segment);
            source.disconnect();
            if (!this.segments.length && this.nextFrame >= this.to && !this.loop) {
                this.stop();
                this.onEnded?.();
            }
        };
        this.nextTime += (to - from) / this.take!.sampleRate;
        this.nextFrame = to;
        return source;
    }

    private schedule() {
        if (!this.ctx || !this.take) return;
        const segmentFrames = Math.round(SEGMENT_SECONDS * this.take.sampleRate);
        while (this.nextTime - this.ctx.currentTime < LOOKAHEAD_SECONDS) {
            if (this.nextFrame >= this.to) {
                if (!this.loop) return;
                this.nextFrame = this.from;
            }
            this.startSegment(this.nextFrame, Math.min(this.to, this.nextFrame + segmentFrames));
        }
    }
}
