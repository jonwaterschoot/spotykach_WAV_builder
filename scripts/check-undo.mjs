#!/usr/bin/env node
/**
 * Checks for undo and redo (src/utils/history.ts): the steps of one value, and the
 * versions an editing session goes through.
 *
 *   node scripts/check-undo.mjs        (or: npm run check:undo)
 *
 * The edits here are `{ v, sel }`: `v` counts as a step, `sel` (a selection) does not.
 *
 * Needs Node 22.18+ / 23.6+ (type stripping). Exits 1 on any failure.
 */

import { arrived, edited, newHistory, newTrail, nextStop, previousStop, redone, undone, wentBack, wentForward } from '../src/utils/history.ts';

let failures = 0;
const check = (ok, label, detail = '') => {
    console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${!ok && detail ? `  (${detail})` : ''}`);
    if (!ok) failures++;
};
const section = title => console.log(`\n${title}`);

const isStep = (a, b) => a.v !== b.v;
const edit = (h, next, gesture, now = 0) => edited(h, typeof next === 'number' ? { ...h.present, v: next } : { ...h.present, ...next }, { now, gesture, mergeMs: 400, isStep });
const steps = h => [...h.past.map(p => p.v), `[${h.present.v}]`, ...h.future.map(p => p.v)].join(' ');
const is = (h, want, label) => check(steps(h) === want, label, `${steps(h)}, want ${want}`);
const start = () => newHistory({ v: 0, sel: false });

section('Steps');
{
    let h = start();
    h = edit(h, 1, 1); h = edit(h, 2, 1); h = edit(h, 3, 1);
    is(h, '0 [3]', 'one drag is one step');
    h = edit(h, 4, 2);
    is(h, '0 3 [4]', 'the next drag is another');
    is(undone(h), '0 [3] 4', 'undo');
    is(redone(undone(h)), '0 3 [4]', 'redo');
    is(undone(undone(undone(h))), '[0] 3 4', 'undo stops at the start');
    is(edit(undone(h), 5, 2), '0 3 [5]', 'an edit after undo is its own step, and clears redo');
    is(edit(edit(h, 5, 3), 4, 3), '0 3 [4]', 'dragged away and back: no step');
    const selected = edit(h, { sel: true }, 4);
    check(steps(selected) === '0 3 [4]' && selected.present.sel, 'a selection is not a step');
    is(edit(undone(h), { sel: true }, 5), '0 [3] 4', 'a selection keeps redo');
}
{
    let h = newHistory(0);
    const t = (next, now) => { h = edited(h, next, { now, mergeMs: 400 }); };
    t(1, 1000); t(2, 1300); t(3, 1600); t(4, 2100);
    check(h.past.join() === '0,3' && h.present === 4, 'without a gesture: merged within 400 ms', h.past.join());
    for (let i = 0; i < 150; i++) t(10 + i, 5000 + i * 1000);
    check(h.past.length === 100, 'at most 100 steps');
}

section('Versions');
/** The editor's side of it: a version list, what is on screen, and its edits. */
const session = () => {
    const s = {
        trail: newTrail('A'), ids: new Set(['A']), h: start(), g: 0,
        exists: id => s.ids.has(id),
        edit(v) { s.h = edit(s.h, v, ++s.g); },
        load(fresh) { s.h = s.trail.restore ? s.trail.restore.history : newHistory({ v: fresh, sel: false }); },
        /** An Apply: the edits become audio, so the new version opens at 0. With sameLook, markers written to the file. */
        save(id, sameLook = false) {
            const fresh = sameLook ? s.h.present.v : 0;
            s.trail = { ...s.trail, saving: { id: s.trail.now.id, history: s.h, sameLook } };
            s.ids.add(id); s.trail = arrived(s.trail, id); s.load(fresh);
        },
        undo() {
            if (s.h.past.length) { s.h = undone(s.h); return; }
            if (!previousStop(s.trail, s.exists)) return;
            s.trail = wentBack(s.trail, s.h, s.exists); s.load(0);
        },
        redo() {
            if (s.h.future.length) { s.h = redone(s.h); return; }
            if (!nextStop(s.trail, s.h.present, s.exists, isStep)) return;
            s.trail = wentForward(s.trail, s.h); s.load(0);
        },
        at: () => `${s.trail.now.id}: ${steps(s.h)}`,
    };
    return s;
};
const at = (s, want, label) => check(s.at() === want, label, `${s.at()}, want ${want}`);
{
    const s = session();
    s.edit(1); s.edit(2); s.save('B');
    at(s, 'B: [0]', 'an Apply opens the new version');
    s.undo(); at(s, 'A: 0 1 [2]', 'undo: back, with the edits as they were');
    s.undo(); at(s, 'A: 0 [1] 2', 'undo again: the last edit');
    s.redo(); s.redo(); at(s, 'B: [0]', 'redo: the edit, then the version');
    s.undo(); s.edit(3); s.redo(); at(s, 'A: 0 1 2 [3]', 'another edit first: nothing to redo');
    s.undo(); s.redo(); s.undo(); s.redo(); at(s, 'A: 0 1 2 [3]', 'undo and redo of that edit stay in this version');
}
{
    const s = session();
    s.edit(1); s.save('B'); s.edit(5); s.undo(); s.undo();
    at(s, 'A: 0 [1]', 'undone past an Apply');
    s.redo(); at(s, 'B: [0] 5', 'redo keeps the steps undone in the later version');
    s.redo(); s.save('C'); s.undo(); s.undo(); s.undo(); s.undo();
    at(s, 'A: [0] 1', 'all the way back over two versions');
    s.redo(); s.redo(); s.redo(); s.redo(); at(s, 'C: [0]', 'and all the way forward');
}
{
    const s = session();
    s.edit(1); s.edit(2); s.save('B', true);
    at(s, 'B: [2]', 'markers written to the file look the same');
    s.undo(); at(s, 'A: 0 [1] 2', 'so undo also takes back the last marker');
    s.redo(); s.redo(); at(s, 'B: [2]', 'redo: the marker, then the version');
    s.undo(); at(s, 'A: 0 [1] 2', 'and back the same way');
}
{
    const s = session();
    s.edit(1); s.save('B'); s.save('C'); s.ids.delete('B');
    s.undo(); at(s, 'A: 0 [1]', 'a deleted version is skipped');
    s.redo(); at(s, 'A: 0 [1]', 'and redo does not jump over it');
    const t = session();
    t.save('B'); t.trail = arrived(t.trail, 'A'); t.load(0); t.undo();
    at(t, 'B: [0]', 'a version picked from the list can be undone');
    t.redo(); at(t, 'A: [0]', 'and redone');
    const u = session();
    u.edit(1);
    for (const id of ['L', 'R']) { u.trail = { ...u.trail, saving: { id: 'A', history: u.h, sameLook: false } }; u.ids.add(id); u.trail = arrived(u.trail, id); }
    u.load(0); u.undo(); at(u, 'A: 0 [1]', 'two versions saved at once are one step back');
    const w = session();
    w.save('B'); w.save('C');
    w.trail = arrived({ ...w.trail, saving: { id: 'A', history: start(), sameLook: false } }, 'D'); w.ids.add('D'); w.load(0);
    w.undo(); at(w, 'A: [0]', 'saved while looking at an older version: back to that one');
    w.undo(); at(w, 'C: [0]', 'then to the one that was current');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
