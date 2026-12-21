/**
 * Undo and redo, as plain functions (checked by scripts/check-undo.mjs).
 *
 * `History` is one value with its steps. `Trail` is the row of versions an editing
 * session went through, each with its own History, so undo carries on past a save.
 */

const LIMIT = 100;

export interface History<T> {
    past: T[];
    present: T;
    future: T[];
    /** What the last edit was part of: its gesture, or the time it went in. Null: the next edit is a step of its own. */
    last: { gesture?: number; at: number } | null;
}

export const newHistory = <T>(value: T): History<T> => ({ past: [], present: value, future: [], last: null });

interface EditOptions<T> {
    now: number;
    /** Edits of one gesture (a drag, a click) are one step. Without it, edits within `mergeMs` of each other are. */
    gesture?: number;
    mergeMs: number;
    /** False for a change that is not worth undoing, such as a selection: it replaces the present. */
    isStep?: (before: T, after: T) => boolean;
}

export function edited<T>(h: History<T>, next: T, { now, gesture, mergeMs, isStep }: EditOptions<T>): History<T> {
    if (next === h.present) return h;
    if (isStep && !isStep(h.present, next)) return { ...h, present: next };
    const merge = h.last !== null && (gesture === undefined ? now - h.last.at < mergeMs : h.last.gesture === gesture);
    // Dragged away and back: nothing left to undo.
    if (merge && isStep && h.past.length && !isStep(h.past[h.past.length - 1], next)) {
        return { past: h.past.slice(0, -1), present: next, future: [], last: null };
    }
    return { past: merge ? h.past : [...h.past, h.present].slice(-LIMIT), present: next, future: [], last: { gesture, at: now } };
}

export const undone = <T>(h: History<T>): History<T> => (h.past.length
    ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], last: null }
    : h);

export const redone = <T>(h: History<T>): History<T> => (h.future.length
    ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), last: null }
    : h);

/** A version, and how it became the current one. */
interface Current<T> {
    id: string;
    /** The edits it was saved from. Undefined: not saved here, but picked from the list or there from the start. */
    from?: T;
    /** Its save changed nothing on screen (markers written to the file), so undoing it also undoes the edit before. */
    sameLook?: boolean;
}

/** A version undo or redo can go to, with the edits as they were on leaving it. */
interface Stop<T> extends Current<T> {
    history?: History<T>;
}

export interface Trail<T> {
    now: Current<T>;
    /** Oldest first. */
    past: Stop<T>[];
    /** Next first. */
    future: Stop<T>[];
    /** Set by a save, for when its version arrives: the version it was made from, and the edits. */
    saving: { id: string; history: History<T>; sameLook: boolean } | null;
    /** The edits to put back once this version is loaded. */
    restore: { id: string; history: History<T> } | null;
}

export const newTrail = <T>(id: string): Trail<T> => ({ now: { id }, past: [], future: [], saving: null, restore: null });

/** Another version became the current one, not by undo or redo: a save, a pick from the list, a deleted version. */
export function arrived<T>(t: Trail<T>, id: string): Trail<T> {
    const { saving } = t;
    const done = { future: [], saving: null, restore: null };
    if (!saving) return { ...done, now: { id }, past: [...t.past, t.now] };
    const now = { id, from: saving.history.present, sameLook: saving.sameLook };
    const from = saving.id === t.now.id ? t.now : { id: saving.id };
    const last = t.past[t.past.length - 1];
    // Two saves from the same screen (a split into two channels) are one step back.
    if (last?.id === saving.id) return { ...done, now, past: t.past };
    return { ...done, now, past: [...t.past, ...(from === t.now ? [] : [t.now]), { ...from, history: saving.history }] };
}

/** The version undo goes back to, past the ones that are gone. */
export const previousStop = <T>(t: Trail<T>, exists: (id: string) => boolean): Stop<T> | undefined =>
    t.past.filter(s => s.id !== t.now.id && exists(s.id)).at(-1);

/** Back to `previousStop`, leaving the current version with `history`. */
export function wentBack<T>(t: Trail<T>, history: History<T>, exists: (id: string) => boolean): Trail<T> {
    const target = previousStop(t, exists);
    if (!target) return t;
    const { history: left, ...now } = target;
    return {
        now,
        past: t.past.slice(0, t.past.lastIndexOf(target)),
        future: [{ ...t.now, history }, ...t.future],
        saving: null,
        restore: left ? { id: target.id, history: t.now.sameLook ? undone(left) : left } : null,
    };
}

/**
 * The version redo goes on to: the one made from the current version, as long as the
 * edits are again what it was saved from. After any other edit there is nothing to redo.
 */
export function nextStop<T>(t: Trail<T>, present: T, exists: (id: string) => boolean, isStep: (before: T, after: T) => boolean): Stop<T> | undefined {
    const next = t.future[0];
    if (!next || !exists(next.id)) return undefined;
    return next.from === undefined || !isStep(next.from, present) ? next : undefined;
}

/** On to `nextStop`, leaving the current version with `history`. */
export function wentForward<T>(t: Trail<T>, history: History<T>): Trail<T> {
    const [target, ...future] = t.future;
    if (!target) return t;
    const { history: left, ...now } = target;
    return {
        now,
        past: [...t.past, { ...t.now, history }],
        future,
        saving: null,
        restore: left ? { id: target.id, history: left } : null,
    };
}
