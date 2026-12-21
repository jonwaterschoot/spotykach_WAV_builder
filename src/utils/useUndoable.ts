import { useCallback, useState } from 'react';
import { edited, newHistory, redone, undone, type History } from './history';

interface UndoableOptions<T> {
    /** Edits without a `gesture` this close together (a drag, a scrub) are one step. Milliseconds. */
    mergeMs?: number;
    /** False for a change that is not worth undoing, such as a selection. Keep it stable: a function outside the component. */
    isStep?: (before: T, after: T) => boolean;
}

/**
 * A value with undo and redo: the sequencer's pattern, the editor's unsaved edits.
 * In memory only.
 *
 * - `edit` is the user's change and goes in the history. Edits with the same `gesture` (see useGesture) are one step.
 * - `set` changes the value without a step (a clock's tempo, letting go of a removed slice).
 * - `rewrite` changes the value in every step too, for what the user did not do: with `set`, undoing the
 *   step before would take it back along with that step.
 * - `reset` starts a new history (a project opened, a fresh start), `restore` continues an earlier one.
 */
export function useUndoable<T>(init: () => T, { mergeMs = 400, isStep }: UndoableOptions<T> = {}) {
    const [history, setHistory] = useState<History<T>>(() => newHistory(init()));

    const edit = useCallback((update: (value: T) => T, gesture?: number) => {
        const now = performance.now();
        setHistory(h => edited(h, update(h.present), { now, gesture, mergeMs, isStep }));
    }, [mergeMs, isStep]);

    const set = useCallback((update: T | ((value: T) => T)) => setHistory(h => {
        const next = typeof update === 'function' ? (update as (value: T) => T)(h.present) : update;
        return next === h.present ? h : { ...h, present: next, last: null };
    }), []);

    const rewrite = useCallback((update: (value: T, present: T) => T) => setHistory(h => {
        const next = update(h.present, h.present);
        if (next === h.present) return h;
        const each = (value: T) => update(value, h.present);
        return { ...h, past: h.past.map(each), present: next, future: h.future.map(each) };
    }), []);

    const reset = useCallback((update: T | ((value: T) => T)) => setHistory(h =>
        newHistory(typeof update === 'function' ? (update as (value: T) => T)(h.present) : update)), []);

    const undo = useCallback(() => setHistory(undone), []);
    const redo = useCallback(() => setHistory(redone), []);

    return {
        value: history.present, history, edit, set, rewrite, reset, restore: setHistory, undo, redo,
        canUndo: history.past.length > 0, canRedo: history.future.length > 0,
    };
}
