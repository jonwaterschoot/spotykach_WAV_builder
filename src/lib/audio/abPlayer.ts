/**
 * A/B listening: takes of the same audio that play in step, one heard at a time.
 *
 * Each take is an `AudioBufferSourceNode`, all started on the same context time, so they
 * stay on the same sample. A switch is a 10 ms crossfade between their gains: no gap and
 * no jump in time, which loading another blob into WaveSurfer can't avoid.
 *
 * WaveSurfer stays the transport, muted: the editor starts, moves and stops this from
 * WaveSurfer's play, seeking and pause events, so the cursor, clicks on the wave and the
 * play button work as they always do.
 */
const CROSSFADE = 0.01;

export class ABPlayer {
    private ctx: AudioContext | null = null;
    private takes: AudioBuffer[] = [];
    private heard = 0;
    private nodes: { source: AudioBufferSourceNode; gain: GainNode }[] = [];
    /** True from the moment play() is called, not once the context has resumed. */
    private active = false;
    private token = 0;

    get isPlaying() { return this.active; }

    private context(): AudioContext {
        if (!this.ctx || this.ctx.state === 'closed') this.ctx = new AudioContext();
        return this.ctx;
    }

    /** The takes, all the same length, and the one that is heard. Stops what plays. */
    load(takes: AudioBuffer[], heard = 0) {
        this.stop(0);
        this.takes = takes;
        this.heard = heard;
    }

    /** Plays every take from `offset` seconds: a play while playing starts over from there. */
    async play(offset: number) {
        this.release(0);
        const token = ++this.token;
        this.active = true;
        const ctx = this.context();
        if (ctx.state === 'suspended') {
            try { await ctx.resume(); } catch { /* the start below still tries */ }
        }
        if (token !== this.token || !this.takes.length) return;

        const now = ctx.currentTime;
        const at = Math.max(0, Math.min(offset, this.takes[0].duration));
        this.nodes = this.takes.map((buffer, i) => {
            const gain = ctx.createGain();
            gain.connect(ctx.destination);
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            source.connect(gain);
            // A 5 ms ramp in, so a start or a seek doesn't click.
            gain.gain.setValueAtTime(0, now);
            gain.gain.linearRampToValueAtTime(i === this.heard ? 1 : 0, now + 0.005);
            source.start(now, at);
            return { source, gain };
        });
    }

    /** The take to hear, crossfaded in while playing. */
    hear(index: number) {
        this.heard = index;
        const ctx = this.ctx;
        if (!ctx) return;
        const now = ctx.currentTime;
        this.nodes.forEach(({ gain }, i) => {
            gain.gain.cancelScheduledValues(now);
            gain.gain.setValueAtTime(gain.gain.value, now);
            gain.gain.linearRampToValueAtTime(i === index ? 1 : 0, now + CROSSFADE);
        });
    }

    /** Stops, fading out over `fade` seconds so it doesn't pop. */
    stop(fade = CROSSFADE) {
        this.token++;
        this.active = false;
        this.release(fade);
    }

    private release(fade: number) {
        const ctx = this.ctx;
        if (!ctx) return;
        const now = ctx.currentTime;
        for (const { source, gain } of this.nodes) {
            gain.gain.cancelScheduledValues(now);
            gain.gain.setValueAtTime(gain.gain.value, now);
            gain.gain.linearRampToValueAtTime(0, now + fade);
            source.onended = () => { source.disconnect(); gain.disconnect(); };
            try { source.stop(now + fade + 0.005); } catch { /* already stopped */ }
        }
        this.nodes = [];
    }

    dispose() {
        this.stop(0);
        void this.ctx?.close().catch(() => { /* already closed */ });
        this.ctx = null;
        this.takes = [];
    }
}
