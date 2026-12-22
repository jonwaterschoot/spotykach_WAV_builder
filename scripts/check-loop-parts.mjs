#!/usr/bin/env node
/**
 * Checks for Loop over the parts (src/lib/audio/loopPlayer.ts): the layout of the parts,
 * where a play or a click starts, and what the looper schedules, on a fake AudioContext
 * that records every node, start and gain change.
 *
 *   node scripts/check-loop-parts.mjs        (or: npm run check:loop-parts)
 *
 * Needs Node 22.18+ / 23.6+ (type stripping). Exits 1 on any failure.
 */

let failures = 0;
const check = (ok, label, detail = '') => {
    if (!ok) failures++;
    console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${detail ? `  (${detail})` : ''}`);
};
const section = title => console.log(`\n${title}`);
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

// The fake context: time only moves when the check moves it.
class Param {
    constructor(value) { this.value = value; this.events = []; }
    setValueAtTime(v, t) { this.events.push(['set', v, t]); this.value = v; }
    linearRampToValueAtTime(v, t) { this.events.push(['ramp', v, t]); }
    setTargetAtTime(v, t) { this.events.push(['target', v, t]); }
    cancelScheduledValues(t) { this.events.push(['cancel', t]); }
}
class Node {
    constructor(ctx) { this.ctx = ctx; this.outputs = []; }
    connect(node) { this.outputs.push(node); }
    disconnect() { this.outputs = []; }
}
class Context {
    constructor() { this.currentTime = 10; this.state = 'running'; this.destination = new Node(this); this.sources = []; fake.ctx = this; }
    createGain() { const g = new Node(this); g.gain = new Param(1); return g; }
    createBufferSource() {
        const s = new Node(this);
        Object.assign(s, { loop: false, loopStart: 0, loopEnd: 0, started: null, stopped: null, onended: null });
        s.start = (when, offset, duration) => { s.started = { when, offset, duration }; };
        s.stop = when => { s.stopped = when; };
        this.sources.push(s);
        return s;
    }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
}
const fake = { ctx: null };
globalThis.AudioContext = Context;

const { LoopPlayer, loopLayout, partsStart } = await import('../src/lib/audio/loopPlayer.ts');

const SR = 1000;
const buffer = (seconds, name = 'file') => ({ name, sampleRate: SR, length: Math.round(seconds * SR), duration: seconds, numberOfChannels: 2 });
/** The take a source plays, through its join gain and its take gain. */
const takeOf = s => s.buffer.name;
const started = (from = 0) => fake.ctx.sources.slice(from).filter(s => s.started);

section('loopLayout');
{
    const parts = loopLayout([{ start: 3, end: 4 }, { start: 1, end: 2 }, { start: 1.5, end: 2.5 }], 10 * SR, SR);
    check(JSON.stringify(parts) === JSON.stringify([{ start: 1000, end: 2500 }, { start: 3000, end: 4000 }]), 'in time order, overlapping parts joined', JSON.stringify(parts));
    const touching = loopLayout([{ start: 1, end: 2 }, { start: 2, end: 3 }], 10 * SR, SR);
    check(touching.length === 1 && touching[0].end === 3000, 'touching parts joined too: no join fade in the middle of the sound');
    const clipped = loopLayout([{ start: -1, end: 0.5 }, { start: 9.5, end: 12 }], 10 * SR, SR);
    check(clipped[0].start === 0 && clipped[1].end === 10000, 'clipped to the file');
    check(loopLayout([{ start: 1, end: 1.004 }, { start: 2, end: 2 }], 10 * SR, SR).length === 0, 'under 5 ms, or empty: left out');
}

section('partsStart');
{
    const parts = [{ start: 1000, end: 2000 }, { start: 4000, end: 5000 }, { start: 7000, end: 8000 }];
    const at = f => JSON.stringify(partsStart(parts, f));
    check(at(4500) === JSON.stringify({ index: 1, frame: 4500 }), 'inside a part: from there');
    check(at(2500) === JSON.stringify({ index: 1, frame: 4000 }), 'between parts: the next one');
    check(at(500) === JSON.stringify({ index: 0, frame: 1000 }), 'before the first: the first');
    check(at(9000) === JSON.stringify({ index: 0, frame: 1000 }), 'after the last: the first again');
    check(at(2000) === JSON.stringify({ index: 1, frame: 4000 }), "a part's end is outside it");
}

section('Several parts, one take');
{
    const player = new LoopPlayer();
    const file = buffer(10);
    await player.playParts([file], [{ start: 1, end: 2 }, { start: 4, end: 5 }, { start: 7, end: 7.5 }], 4.5);
    const t0 = fake.ctx.currentTime;
    check(started().length === 1 && near(started()[0].started.when, t0), 'at the start only what begins within half a second is scheduled', `${started().length} part`);
    check(near(player.position(), 4.5), 'position at the start: 4.5 s', player.position());
    // The timer's ticks, every 0.1 s
    const position = {};
    for (let k = 1; k <= 15; k++) {
        fake.ctx.currentTime = t0 + k / 10;
        player.schedule();
        position[k] = player.position();
    }
    const first = started();
    const plan = first.map(s => [s.started.when - t0, s.started.offset, s.started.duration].map(x => +x.toFixed(6)));
    check(JSON.stringify(plan) === JSON.stringify([[0, 4.5, 0.5], [0.5, 7, 0.5], [1, 1, 1]]),
        'from 4.5 s: the rest of the second part, the third, then the first again', JSON.stringify(plan));
    check(first.every((s, i) => i === 0 || near(s.started.when, first[i - 1].started.when + first[i - 1].started.duration)),
        'each part starts on the sample the one before ends');
    const join = first[1].outputs[0].gain.events.map(([kind, v, t]) => [kind, v, +(t - t0).toFixed(6)]);
    check(JSON.stringify(join) === JSON.stringify([['set', 0, 0.5], ['ramp', 1, 0.505], ['set', 1, 0.995], ['ramp', 0, 1]]),
        'each part fades in and out over 5 ms at its joins', JSON.stringify(join));
    check(near(position[2], 4.7) && near(position[5], 7) && near(position[7], 7.2) && near(position[12], 1.2),
        'the cursor: 4.7 s, then 7.0 at the join, 7.2, and 1.2 round again', [2, 5, 7, 12].map(k => position[k].toFixed(3)).join(', '));

    // A click between the parts: from the next one
    const before = fake.ctx.sources.length;
    player.seek(5.5);
    await Promise.resolve();
    const seek = started(before);
    check(near(seek[0].started.offset, 7) && near(seek[0].started.when, fake.ctx.currentTime), 'a click between the second and third part: from the third', seek[0].started.offset);
    check(fake.ctx.sources.slice(0, before).every(s => s.stopped !== null || s.started === null), 'and what was scheduled stops');

    player.stop();
    check(!player.isPlaying && fake.ctx.sources.every(s => s.stopped !== null || s.started === null), 'stop: every source stops, the ones ahead too');
}

section('Several parts, two takes (Hear original)');
{
    const player = new LoopPlayer();
    const preview = buffer(10, 'preview'), file = buffer(10, 'file');
    // Each player has its own context: its sources start from 0.
    await player.playParts([preview, file], [{ start: 1, end: 2 }, { start: 4, end: 5 }], 1.5, 0);
    const s = started();
    const pairs = [];
    for (let i = 0; i < s.length; i += 2) pairs.push([s[i], s[i + 1]]);
    check(pairs.every(([a, b]) => takeOf(a) === 'preview' && takeOf(b) === 'file' && a.started.when === b.started.when && a.started.offset === b.started.offset),
        'every part plays both takes, on the same time and sample', `${pairs.length} parts`);
    const takeGains = pairs[0].map(src => src.outputs[0].outputs[0]);
    check(takeGains[0].gain.value === 1 && takeGains[1].gain.value === 0, 'the preview heard first');
    player.hear(1);
    const t = fake.ctx.currentTime;
    check(JSON.stringify(takeGains[1].gain.events.at(-1)) === JSON.stringify(['ramp', 1, t + 0.01]) && JSON.stringify(takeGains[0].gain.events.at(-1)) === JSON.stringify(['ramp', 0, t + 0.01]),
        'Hear original: a 10 ms crossfade to the file');
    const n = fake.ctx.sources.length;
    player.seek(4.2);
    await Promise.resolve();
    const again = started(n);
    const gains = again.slice(0, 2).map(src => src.outputs[0].outputs[0].gain.value);
    check(JSON.stringify(gains) === JSON.stringify([0, 1]), 'after a click the file is still the one heard', JSON.stringify(gains));
    player.stop();
}

section('Dragging parts while they play');
{
    const player = new LoopPlayer();
    const file = buffer(10);
    await player.playParts([file], [{ start: 1, end: 2 }, { start: 4, end: 5 }], 1);
    const n = fake.ctx.sources.length;
    player.setParts([{ start: 1, end: 2 }, { start: 6, end: 6.5 }]);
    check(fake.ctx.sources.length === n && fake.ctx.sources.every(s => s.stopped === null), 'several parts before and after: nothing scheduled stops');
    fake.ctx.currentTime += 0.6;
    player.schedule();
    const offsets = started(n).map(s => s.started.offset);
    check(offsets.includes(6) && !offsets.includes(4), 'the parts after follow the new ones', JSON.stringify(offsets));
    player.stop();

    const one = new LoopPlayer();
    await one.playParts([file], [{ start: 1, end: 3 }], 2);
    const [node] = started(fake.ctx.sources.length - 1);
    check(node.loop && node.loopStart === 1 && node.loopEnd === 3 && node.started.offset === 2, 'one part: the node loops it on its own');
    const m = fake.ctx.sources.length;
    one.setParts([{ start: 1, end: 2.5 }]);
    check(fake.ctx.sources.length === m && node.loopEnd === 2.5, 'its end dragged: the loop points move, no restart');
    one.setParts([{ start: 6, end: 7 }]);
    check(fake.ctx.sources.length === m + 1 && node.stopped !== null, 'dragged away from where it plays: it starts over');
    check(fake.ctx.sources.at(-1).started?.offset === 6, 'at the part', fake.ctx.sources.at(-1).started?.offset);
    one.stop();
}

section('One selection, as Loop was');
{
    const player = new LoopPlayer();
    const file = buffer(10);
    await player.play(file, 2, 3, 1);
    const [node] = started();
    check(node.loop && node.loopStart === 2 && node.loopEnd === 3 && node.started.offset === 1, 'from before the selection it plays in to it');
    const t0 = fake.ctx.currentTime;
    fake.ctx.currentTime = t0 + 2.5;
    check(near(player.position(), 2.5), 'and wraps inside it', player.position());
    player.setLoop(2, 2.4);
    check(node.loopEnd === 2.4, 'setLoop moves the end');
    const m = fake.ctx.sources.length;
    player.seek(5);
    await Promise.resolve();
    check(started(m)[0].started.offset === 2, 'a click past it: from its start');
    check(!player.playsParts, 'not parts');
    player.stop();
}

console.log(failures ? `\n${failures} failed` : '\nAll passed');
process.exit(failures ? 1 : 0);
