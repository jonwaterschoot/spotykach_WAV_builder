#!/usr/bin/env node
/**
 * Checks for undo and redo: the steps of one value and the versions an editing
 * session goes through (src/utils/history.ts), and the steps of the tapes and the
 * pool (src/utils/projectHistory.ts). The lists of steps, and the name of each edit
 * (src/utils/toolEdits.ts).
 *
 *   node scripts/check-undo.mjs        (or: npm run check:undo)
 *
 * The edits here are `{ v, sel }`: `v` counts as a step, `sel` (a selection) does not.
 *
 * Needs Node 22.18+ / 23.6+ (type stripping). Exits 1 on any failure.
 */

import { arrived, edited, newHistory, newTrail, nextStop, previousStop, redone, stepsBack, stepsForward, undone, wentBack, wentForward } from '../src/utils/history.ts';
import { describeEdit, NONE } from '../src/utils/toolEdits.ts';
import { isUnsaved, newProjectHistory, projectEdited, projectRedone, projectSaved, projectStepped, projectUndone, withoutSteps } from '../src/utils/projectHistory.ts';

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

section('List of actions');
{
    const back = s => stepsBack({ trail: s.trail, history: s.h }, s.exists);
    const forward = s => stepsForward({ trail: s.trail, history: s.h }, s.exists, isStep, !s.h.past.length);
    const go = (s, { to }) => { s.trail = { ...to.trail, restore: to.history ? { id: to.trail.now.id, history: to.history } : null }; s.load(0); };
    const names = list => list.map(({ edit: e, version: v }) => (e ? `${e.before.v}>${e.after.v}` : `${v.saved ? 'save' : 'pick'} ${v.id}`)).join(' ');
    const copy = s => Object.assign(session(), { trail: s.trail, h: s.h, ids: s.ids, g: s.g });

    const s = session();
    s.edit(1); s.edit(2); s.save('B'); s.edit(5); s.trail = arrived(s.trail, 'A'); s.load(0);
    check(names(back(s)) === 'pick A save B 1>2 0>1', 'every step over all versions, the last one first', names(back(s)));
    s.undo(); s.undo();
    check(names(forward(s)) === 'save B pick A' && names(back(s)) === '1>2 0>1', 'redo: the next one first', `${names(forward(s))} | ${names(back(s))}`);

    // Any session: a jump of n steps ends where n single steps do, both ways.
    let seed = 7; const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    let jumps = 0; const wrong = [];
    for (let run = 0; run < 150; run++) {
        const r = session(); let id = 0;
        for (let i = 0; i < 14; i++) {
            const what = random(8);
            if (what < 3) r.edit(100 + random(50)); else if (what === 3) r.save(`v${id++}`); else if (what === 4) r.save(`v${id++}`, true);
            else if (what === 5) { const all = [...r.ids]; const pick = all[random(all.length)]; if (pick !== r.trail.now.id && !r.h.past.length) { r.trail = arrived(r.trail, pick); r.load(0); } }
            else for (let n = random(4); n >= 0; n--) r.undo();
        }
        for (const [list, single] of [[back, 'undo'], [forward, 'redo']]) {
            const one = copy(r);
            list(r).forEach((step, n) => {
                one[single]();
                const jump = copy(r); go(jump, step); jumps++;
                if (jump.at() !== one.at() || names(back(jump)) !== names(back(one)) || names(forward(jump)) !== names(forward(one))) wrong.push(`run ${run}, ${n + 1} x ${single}: ${jump.at()}, want ${one.at()}`);
            });
        }
    }
    check(!wrong.length && jumps > 500, `a jump over several steps ends where single steps do (${jumps} jumps)`, wrong[0]);
}
{
    const none = { slicePoints: NONE, tempo: null, cutRegions: NONE, cutCrossfade: 0.01, automationPoints: NONE, smooth: false, pitchRegions: NONE, normalizeRegions: NONE, normalizeFade: 0.02, eqRegions: NONE, eqFade: 0.02, noiseRegions: NONE, denoiseRegions: NONE };
    const named = (a, b, want) => { const got = describeEdit({ ...none, ...a }, { ...none, ...b }); check(got === want, want, got); };
    const r = (id, more = {}) => ({ id, start: 1.5, end: 2, selected: false, ...more });
    named({ slicePoints: [1, 2] }, { slicePoints: [1, 2, 2.5] }, 'Add cue point at 2.50 s');
    named({ slicePoints: [1, 2] }, { slicePoints: [2] }, 'Remove cue point at 1.00 s');
    named({ slicePoints: [1, 2] }, { slicePoints: [1.234, 2] }, 'Move cue point to 1.23 s');
    named({ slicePoints: [1, 2] }, { slicePoints: [3, 4, 5] }, 'Change the cue points: 3');
    named({ slicePoints: [1, 2] }, { slicePoints: NONE }, 'Clear the cue points');
    named({ tempo: 90 }, { tempo: 120.5 }, 'Set the tempo to 120.5 BPM');
    named({}, { cutRegions: [r('a')] }, 'Add cut at 1.50 s');
    named({ cutRegions: [r('a'), r('b')] }, { cutRegions: [r('a', { selected: true }), r('b', { start: 1 })] }, 'Change cut at 1.00 s');
    named({ cutRegions: [r('a')] }, { cutRegions: NONE }, 'Clear the cuts');
    named({}, { cutCrossfade: 0.025 }, 'Set the crossfade to 25 ms');
    named({ pitchRegions: [r('a', { semitones: 0 })] }, { pitchRegions: [r('a', { semitones: 3 })] }, 'Change pitch +3 at 1.50 s');
    named({}, { smooth: true }, 'Smooth curve on');
    named({}, { normalizeRegions: [r('a')] }, 'Add normalize part at 1.50 s');
    named({}, { normalizeFade: 0.25 }, 'Set the normalize fade to 250 ms');
    named({}, { eqRegions: [r('a')] }, 'Add EQ part at 1.50 s');
    named({ eqRegions: [r('a'), r('b', { start: 3 })] }, { eqRegions: [r('b', { start: 3 })] }, 'Remove EQ part at 1.50 s');
    named({ eqRegions: [r('a')] }, { eqRegions: NONE }, 'Clear the EQ parts');
    named({}, { eqFade: 0.05 }, 'Set the EQ fade to 50 ms');
    named({}, { noiseRegions: [r('a')] }, 'Add noise part at 1.50 s');
    named({ noiseRegions: [r('a'), r('b', { start: 3 })] }, { noiseRegions: [r('b', { start: 3 })] }, 'Remove noise part at 1.50 s');
    named({ noiseRegions: [r('a')] }, { noiseRegions: NONE }, 'Clear the noise parts');
    named({}, { denoiseRegions: [r('a')] }, 'Add Denoise slice at 1.50 s');
    named({ denoiseRegions: [r('a'), r('b', { start: 3 })] }, { denoiseRegions: [r('b', { start: 3 })] }, 'Remove Denoise slice at 1.50 s');
}

section('Tapes and pool');
const version = id => ({ id, timestamp: 0, description: id, blob: null, duration: 1 });
const file = (id, more = {}) => ({ id, name: id.toUpperCase(), originalName: id, versions: [version(`${id}1`)], currentVersionId: `${id}1`, isParked: true, ...more });
/** Files a and b in Blue 1 and Red 2, c in the pool. */
const project = () => {
    const tape = (color, filled) => ({ color, slots: [1, 2, 3].map(id => ({ id, fileId: filled[id] ?? null })) });
    return {
        files: { a: file('a', { isParked: false }), b: file('b', { isParked: false }), c: file('c') },
        tapes: { Blue: tape('Blue', { 1: 'a' }), Red: tape('Red', { 2: 'b' }) },
        projectNotes: '', projectConfig: { mid_ch_a: 1 },
    };
};
const put = (app, slots, files = {}) => {
    const next = { ...app, files: { ...app.files }, tapes: { ...app.tapes } };
    for (const [key, fileId] of Object.entries(slots)) {
        const [color, id] = key.split(' ');
        next.tapes[color] = { ...next.tapes[color], slots: next.tapes[color].slots.map(s => s.id === +id ? { ...s, fileId } : s) };
    }
    for (const [id, change] of Object.entries(files)) {
        if (change) next.files[id] = { ...next.files[id], ...change }; else delete next.files[id];
    }
    return next;
};
const shown = app => `${Object.values(app.tapes).map(t => t.slots.map(s => s.fileId ?? '-').join('')).join(' ')} | ${
    Object.values(app.files).map(f => `${f.id}${f.isParked ? '' : '*'}`).join(' ')}`;
const START = 'a-- -b- | a* b* c';
/** Makes one change to the starting project: its label, and that undo and redo restore both sides exactly. */
const change = (label, slots, files) => {
    const h = projectEdited(newProjectHistory(project()), put(project(), slots, files));
    const after = shown(h.app);
    const back = projectUndone(h), again = projectRedone(back);
    check(h.past.length === 1 && h.past[0].label === label && shown(back.app) === START && shown(again.app) === after && after !== START,
        label, `${h.past.map(s => s.label)}: ${START} > ${after} > ${shown(back.app)} > ${shown(again.app)}`);
};
change('Remove A from Blue 1', { 'Blue 1': null }, { a: { isParked: true } });
change('Assign C to Blue 2', { 'Blue 2': 'c' }, { c: { isParked: false } });
change('Assign C to Blue 1', { 'Blue 1': 'c' }, { c: { isParked: false }, a: { isParked: true } });
change('Move A to Red 3', { 'Blue 1': null, 'Red 3': 'a' });
change('Swap Blue 1 and Red 2', { 'Blue 1': 'b', 'Red 2': 'a' });
change('Clear 2 slots', { 'Blue 1': null, 'Red 2': null }, { a: { isParked: true }, b: { isParked: true } });
change('Assign 2 files', { 'Blue 2': 'c', 'Blue 3': 'c' });
change('Move 2 files', { 'Blue 1': null, 'Red 2': null, 'Blue 2': 'a', 'Blue 3': 'b' });
change('Delete A', { 'Blue 1': null }, { a: null });
change('Delete 2 files', { 'Blue 1': null }, { a: null, c: null });
change('Add D to Blue 2', { 'Blue 2': 'd' }, { d: file('d', { isParked: false }) });
change('Add 2 files', {}, { d: file('d'), e: file('e') });
{
    const h = projectEdited(newProjectHistory(project()), put(project(), {}, { a: { name: 'KICK' } }));
    check(h.past[0]?.label === 'Rename A to KICK' && projectUndone(h).app.files.a.name === 'A' && projectRedone(projectUndone(h)).app.files.a.name === 'KICK', 'Rename A to KICK');
}
{
    // What the app changes on its own in between: undo leaves it alone.
    let h = projectEdited(newProjectHistory(project()), put(project(), { 'Blue 1': null }, { a: { isParked: true } }));
    const hashed = [{ ...version('a1'), hash: 'x' }];
    h = { ...h, app: { ...put(h.app, {}, { a: { versions: hashed } }), projectNotes: 'typed', cardSnapshot: { slots: { Blue1: {} } }, projectConfig: { mid_ch_a: 9 } } };
    h = projectUndone(h);
    check(shown(h.app) === START && h.app.files.a.versions[0].hash === 'x', 'undo keeps a hash made since');
    check(h.app.projectNotes === 'typed' && !!h.app.cardSnapshot.slots.Blue1 && h.app.projectConfig.mid_ch_a === 9, 'and the notes, the card record and the settings');
}
{
    // The saves of one visit to the editor.
    const save = (h, id, group) => projectEdited(h, put(h.app, {}, { a: { versions: [...h.app.files.a.versions, version(id)], currentVersionId: id } }), group);
    const of = h => `${h.app.files.a.versions.map(v => v.id).join()}:${h.app.files.a.currentVersionId}`;
    const one = save(save(newProjectHistory(project()), 'a2', 'edit:1'), 'a3', 'edit:1');
    check(one.past.length === 1 && one.past[0].label === 'Edit A', 'one visit to the editor is one step');
    check(of(projectUndone(one)) === 'a1,a2,a3:a1', 'undo goes back to the version before it, the saves stay in History', of(projectUndone(one)));
    check(of(projectRedone(projectUndone(one))) === 'a1,a2,a3:a3', 'redo');
    check(save(one, 'a4', 'edit:2').past.length === 2, 'the next visit is another step');

    const backInEditor = projectEdited(one, put(one.app, {}, { a: { currentVersionId: 'a1' } }), 'edit:1');
    check(backInEditor.past.length === 0, 'undone in the editor: nothing left to undo on the tapes');

    // A project save drops the versions between the original and the current one.
    const two = save(one, 'a4', 'edit:2');
    const saved = { ...two, app: put(two.app, {}, { a: { versions: [version('a1'), version('a4')] } }) };
    check(of(projectUndone(saved)) === 'a1,a3,a4:a3', 'a version dropped by a save comes back when undo needs it', of(projectUndone(saved)));

    // A version moved to the pool as a file of its own.
    const moved = projectEdited(one, put(one.app, {}, { a: { versions: [version('a1'), version('a3')] }, d: file('d') }));
    check(moved.past.at(-1).label === 'Add D' && of(projectUndone(moved)) === 'a1,a2,a3:a3' && !projectUndone(moved).app.files.d, 'a version moved to the pool goes back in its place', of(projectUndone(moved)));
    check(of(projectRedone(projectUndone(moved))) === 'a1,a3:a3', 'and leaves again on redo');
}
{
    // An added file, edited, then the add undone and redone: with its edits.
    let h = projectEdited(newProjectHistory(project()), put(project(), { 'Blue 2': 'd' }, { d: file('d', { isParked: false }) }));
    h = { ...h, app: put(h.app, {}, { d: { versions: [version('d1'), version('d2')], currentVersionId: 'd2' } }) };
    check(projectRedone(projectUndone(h)).app.files.d.currentVersionId === 'd2', 'redo brings an added file back as it was when it left');
}
{
    const cut = (h, id) => projectEdited(h, put(h.app, {}, { [id]: file(id) }), 'cut:7');
    const h = cut(cut(newProjectHistory(project()), 'd'), 'e');
    check(h.past.length === 1 && h.past[0].label === 'Add 2 files' && shown(projectUndone(h).app) === START, 'the hits of one recording, saved in one click, are one step');
}
{
    let h = projectEdited(newProjectHistory(project()), { ...put(project(), { 'Blue 1': 'd' }, { d: file('d', { isParked: false }) }), projectConfig: { mid_ch_a: 7 } });
    check(projectUndone(h).app.projectConfig.mid_ch_a === 1 && projectRedone(projectUndone(h)).app.projectConfig.mid_ch_a === 7, "a card import's settings go along with its files");
    h = projectUndone(h);
    h = projectEdited(h, put(h.app, { 'Blue 3': 'c' }));
    check(h.future.length === 0 && h.past.length === 1, 'a change after undo clears redo');
    check(projectEdited(h, { ...h.app, projectNotes: 'x' }).past.length === 1, 'an edit that changes no slot or file is not a step');
    for (let i = 0; i < 130; i++) h = projectEdited(h, put(h.app, { 'Blue 2': i % 2 ? 'c' : null }));
    check(h.past.length <= 100, 'at most 100 steps', String(h.past.length));
}

{
    let h = newProjectHistory(project());
    for (const to of ['c', 'b', null, 'c']) h = projectEdited(h, put(h.app, { 'Blue 2': to }));
    const jump = projectStepped(h, -3);
    check(jump.past.length === 1 && jump.future.length === 3 && shown(jump.app) === shown(projectUndone(projectUndone(projectUndone(h))).app), 'three steps back at once');
    check(shown(projectStepped(jump, 2).app) === shown(projectUndone(h).app) && projectStepped(jump, 99).future.length === 0, 'and on again');
}

section('Is there something to save');
{
    const move = (h, to) => projectEdited(h, put(h.app, { 'Blue 2': to }));
    const touch = h => ({ ...h, app: { ...h.app, projectNotes: 'x' }, touched: true });
    const un = (h, want, label) => check(isUnsaved(h) === want, label);
    const h0 = newProjectHistory(project()), h1 = move(h0, 'c'), saved = projectSaved(h1);
    un(h0, false, 'opened: no'); un(h1, true, 'changed: yes');
    un(projectUndone(h1), false, 'undone: no'); un(projectRedone(projectUndone(h1)), true, 'redone: yes');
    un(saved, false, 'saved: no'); un(projectUndone(saved), true, 'undone past the save: yes'); un(projectRedone(projectUndone(saved)), false, 'redone to the save: no');
    un(move(projectUndone(saved), 'b'), true, 'another change in its place: yes'); un(projectUndone(move(projectUndone(saved), 'b')), true, 'and that undone: still yes');
    un(projectUndone(touch(h1)), true, 'a note typed in between: yes, also after undo');
    un(projectSaved(touch(h1)), false, 'saved with the note: no');
    un(withoutSteps(h1), true, 'steps cleared, not saved: yes'); un(withoutSteps(saved), false, 'steps cleared after a save: no');
    let h = projectSaved(h0);
    for (let i = 0; i < 101; i++) h = move(h, i % 2 ? 'b' : 'c');
    for (let i = 0; i < 100; i++) h = projectUndone(h);
    check(h.past.length === 0 && isUnsaved(h), 'more steps than undo keeps: all undone is not what was saved');
    const save = (g, id) => projectEdited(g, put(g.app, {}, { a: { versions: [...g.app.files.a.versions, version(id)], currentVersionId: id } }), 'edit:1');
    un(save(projectSaved(save(h0, 'a2')), 'a3'), true, 'another save in the same visit to the editor: yes');
    un(projectEdited(save(h0, 'a2'), put(save(h0, 'a2').app, {}, { a: { currentVersionId: 'a1' } }), 'edit:1'), false, 'the edit undone in the editor: no');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
