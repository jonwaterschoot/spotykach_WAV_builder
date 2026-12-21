import type { AppState, FileRecord, ProjectConfig, TapeColor } from '../types';

/**
 * Undo and redo for the tapes and the pool, as plain functions (checked by
 * scripts/check-undo.mjs).
 *
 * A step holds only the slots and files it changed. The rest of the project (notes,
 * settings, the card record, content hashes) can change in between and stays as it is.
 */

const LIMIT = 100;

type Side = 'before' | 'after';

interface SlotChange {
    color: TapeColor;
    id: number;
    before: string | null;
    after: string | null;
}

/** A side that is missing: the file was not in the project. */
type FileChange = { [side in Side]?: FileRecord };

interface Change {
    slots: SlotChange[];
    files: Record<string, FileChange>;
    /** From a card import. Undo leaves settings alone that were changed since. */
    config?: { [side in Side]?: ProjectConfig };
    /** The project's file ids before, so a deleted file comes back to its place in the pool. */
    order: string[];
}

export interface ProjectStep extends Change {
    id: number;
    /** What it did, for the button and the message: "Move KICK to Blue 3". */
    label: string;
    /** Consecutive edits of one group are one step: the saves of one visit to the editor. */
    group?: string;
}

export interface ProjectHistory {
    app: AppState;
    past: ProjectStep[];
    /** Next first. */
    future: ProjectStep[];
    /** The id of the last step made. */
    lastId: number;
    /** The step before the oldest one in `past`: 0, or the last one that LIMIT dropped. */
    base: number;
    /** The step the project was at when it was saved or opened. */
    saved: number;
    /** Changed since then without a step: notes, settings, the card record. */
    touched: boolean;
}

/** A project as it is on disk. */
export const newProjectHistory = (app: AppState): ProjectHistory =>
    ({ app, past: [], future: [], lastId: 0, base: 0, saved: 0, touched: false });

const position = (h: ProjectHistory) => h.past.at(-1)?.id ?? h.base;

/** Undo and redo can bring the project back to what was saved: then there is nothing to save. */
export const isUnsaved = (h: ProjectHistory) => h.touched || position(h) !== h.saved;

export const projectSaved = (h: ProjectHistory): ProjectHistory => ({ ...h, saved: position(h), touched: false });

/** The project as it is, without the steps. */
export const withoutSteps = (h: ProjectHistory): ProjectHistory => ({ ...newProjectHistory(h.app), touched: isUnsaved(h) });

const sameConfig = (a?: ProjectConfig, b?: ProjectConfig) => JSON.stringify(a) === JSON.stringify(b);

/** Versions in `a` that `b` does not have. */
const missingFrom = (a: FileRecord, b: FileRecord) => a.versions.filter(v => !b.versions.some(w => w.id === v.id));

/** A new version alone is not a change: the file still sounds the same. */
const isChanged = ({ before, after }: FileChange) => (before && after
    ? before.name !== after.name || !before.isParked !== !after.isParked
        || before.currentVersionId !== after.currentVersionId || missingFrom(before, after).length > 0
    : before !== after);

const isEmpty = (c: Change) => c.slots.length === 0 && Object.keys(c.files).length === 0 && !c.config;

const changedFiles = (files: [string, FileChange][]) => Object.fromEntries(files.filter(([, change]) => isChanged(change)));

function changeBetween(before: AppState, after: AppState): Change {
    const ids = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
    return {
        slots: (Object.keys(after.tapes) as TapeColor[]).flatMap(color => after.tapes[color].slots.map(slot => ({
            color, id: slot.id,
            before: before.tapes[color].slots.find(s => s.id === slot.id)?.fileId ?? null,
            after: slot.fileId ?? null,
        }))).filter(s => s.before !== s.after),
        files: changedFiles([...ids].map(id => [id, { before: before.files[id], after: after.files[id] }])),
        config: sameConfig(before.projectConfig, after.projectConfig)
            ? undefined : { before: before.projectConfig, after: after.projectConfig },
        order: Object.keys(before.files),
    };
}

/** Two changes in a row as one. What went there and back is left out. */
function merged(first: Change, next: Change): Change {
    const slots = new Map(first.slots.map(s => [`${s.color}${s.id}`, s]));
    for (const s of next.slots) slots.set(`${s.color}${s.id}`, { ...s, before: (slots.get(`${s.color}${s.id}`) ?? s).before });
    const ids = new Set([...Object.keys(first.files), ...Object.keys(next.files)]);
    const config = first.config || next.config
        ? { before: (first.config ?? next.config)!.before, after: (next.config ?? first.config)!.after } : undefined;
    return {
        slots: [...slots.values()].filter(s => s.before !== s.after),
        files: changedFiles([...ids].map(id => [id, {
            before: (first.files[id] ?? next.files[id]).before,
            after: (next.files[id] ?? first.files[id]).after,
        }])),
        config: config && !sameConfig(config.before, config.after) ? config : undefined,
        order: first.order,
    };
}

const count = (n: number) => `${n} file${n === 1 ? '' : 's'}`;

/** `files`: the project's after the change, for the names of files that only changed slots. */
function describe({ slots, files, config }: Change, projectFiles: AppState['files']): string {
    const name = (id: string | null) => (id && (files[id]?.after ?? projectFiles[id] ?? files[id]?.before)?.name) || 'a file';
    const place = (s: SlotChange) => `${s.color} ${s.id}`;
    const changes = Object.entries(files);

    const added = changes.filter(([, c]) => !c.before).map(([id]) => id);
    if (added.length === 1) {
        const slot = slots.find(s => s.after === added[0]);
        return `Add ${name(added[0])}${slot ? ` to ${place(slot)}` : ''}`;
    }
    if (added.length) return `Add ${count(added.length)}`;
    const deleted = changes.filter(([, c]) => !c.after).map(([id]) => id);
    if (deleted.length) return `Delete ${deleted.length === 1 ? name(deleted[0]) : count(deleted.length)}`;

    if (slots.length === 1) {
        const [s] = slots;
        return s.after ? `Assign ${name(s.after)} to ${place(s)}` : `Remove ${name(s.before)} from ${place(s)}`;
    }
    const [a, b] = slots;
    if (slots.length === 2 && a.before === b.after && b.before === a.after) {
        if (a.after && b.after) return `Swap ${place(a)} and ${place(b)}`;
        const to = a.after ? a : b;
        return `Move ${name(to.after)} to ${place(to)}`;
    }
    if (slots.length) {
        const filled = slots.filter(s => s.after).length;
        if (filled) return `${filled === slots.length ? 'Assign' : 'Move'} ${count(filled)}`;
        return slots.every(s => s.before === a.before) ? `Remove ${name(a.before)} from ${slots.length} slots` : `Clear ${slots.length} slots`;
    }

    const [id, change] = changes[0] ?? [];
    if (!id) return config ? 'Change the config.txt settings' : 'Change the project';
    if (changes.length > 1) return `Change ${count(changes.length)}`;
    const { before, after } = change as Required<FileChange>;
    if (before.currentVersionId !== after.currentVersionId) return `Edit ${after.name}`;
    if (before.name !== after.name) return `Rename ${before.name} to ${after.name}`;
    const lost = missingFrom(before, after).length;
    return `Delete ${lost > 1 ? `${lost} versions` : 'a version'} of ${after.name}`;
}

/** The user's change to the tapes or the pool: a step to undo. */
export function projectEdited(h: ProjectHistory, app: AppState, group?: string): ProjectHistory {
    if (app === h.app) return h;
    const change = changeBetween(h.app, app);
    if (isEmpty(change)) return { ...h, app, touched: true };
    const last = h.past.at(-1);
    const joins = group !== undefined && last?.group === group;
    const step = joins ? merged(last, change) : change;
    const past = joins ? h.past.slice(0, -1) : h.past;
    if (isEmpty(step)) return { ...h, app, past, future: [] };
    const id = h.lastId + 1;
    const all = [...past, { ...step, id, group, label: describe(step, app.files) }];
    return { ...h, app, past: all.slice(-LIMIT), future: [], lastId: id, base: all.at(-LIMIT - 1)?.id ?? h.base };
}

/**
 * `here` with what the step changed put to `to`. Versions made since stay in its
 * history, and a version that a save dropped from it comes back if it is the current one.
 */
function fileAt(here: FileRecord, change: Required<FileChange>, to: Side): FileRecord {
    const target = change[to];
    const from = change[to === 'before' ? 'after' : 'before'];
    const next = { ...here, name: target.name, isParked: target.isParked };
    const lost = missingFrom(target, from);
    const gone = to === 'after' ? missingFrom(from, target) : [];
    if (target.currentVersionId === from.currentVersionId && !lost.length && !gone.length) return next;

    const has = (list: { id: string }[], id: string) => list.some(v => v.id === id);
    // In the target's order: `versions[0]` is the original (utils/versionHistory.ts).
    const versions = [
        ...target.versions.filter(v => has(here.versions, v.id) || has(lost, v.id) || v.id === target.currentVersionId)
            .map(v => here.versions.find(w => w.id === v.id) ?? v),
        ...here.versions.filter(v => !has(target.versions, v.id) && !has(gone, v.id)),
    ];
    return { ...next, versions, currentVersionId: target.currentVersionId };
}

/** The project with the step's `to` side in it, and the step with the files that leave, as they are now. */
function applied(app: AppState, step: ProjectStep, to: Side): { app: AppState; step: ProjectStep } {
    const from = to === 'before' ? 'after' : 'before';
    let files = { ...app.files };
    const left = { ...step.files };
    for (const [id, change] of Object.entries(step.files)) {
        const target = change[to];
        const here = app.files[id];
        if (target) {
            files[id] = here ? fileAt(here, change as Required<FileChange>, to) : target;
        } else {
            delete files[id];
            if (here) left[id] = { [from]: here };
        }
    }
    if (to === 'before') {
        const ids = new Set([...step.order.filter(id => files[id]), ...Object.keys(files)]);
        files = Object.fromEntries([...ids].map(id => [id, files[id]]));
    }
    const tapes = { ...app.tapes };
    for (const { color, id, [to]: fileId } of step.slots) {
        tapes[color] = { ...tapes[color], slots: tapes[color].slots.map(s => s.id === id ? { ...s, fileId } : s) };
    }
    const projectConfig = step.config && sameConfig(app.projectConfig, step.config[from]) ? step.config[to] : app.projectConfig;
    return { app: { ...app, files, tapes, projectConfig }, step: { ...step, files: left } };
}

/** Several steps at once, for the list: back when `steps` is negative, on when it is positive. */
export function projectStepped(h: ProjectHistory, steps: number): ProjectHistory {
    for (let i = 0; i < Math.abs(steps); i++) h = steps < 0 ? projectUndone(h) : projectRedone(h);
    return h;
}

export function projectUndone(h: ProjectHistory): ProjectHistory {
    const last = h.past.at(-1);
    if (!last) return h;
    const { app, step } = applied(h.app, last, 'before');
    return { ...h, app, past: h.past.slice(0, -1), future: [step, ...h.future] };
}

export function projectRedone(h: ProjectHistory): ProjectHistory {
    const [next, ...future] = h.future;
    if (!next) return h;
    const { app, step } = applied(h.app, next, 'after');
    return { ...h, app, past: [...h.past, step], future };
}
