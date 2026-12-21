import { useEffect, useRef } from 'react';
import { isTyping } from './keyboard';

/**
 * Ctrl+Z, and Ctrl+Shift+Z or Ctrl+Y (Cmd on a Mac), while `enabled`. A text field that
 * was typed in keeps the browser's own undo until the focus leaves it.
 *
 * One press is one step: the system repeats a key that is held down (about 30 times a
 * second on Windows), which would run through all steps at once.
 */
export function useUndoKeys(undo: () => void, redo: (() => void) | null, enabled = true) {
    const typedIn = useRef<EventTarget | null>(null);
    useEffect(() => {
        const onInput = (e: Event) => { if (e instanceof InputEvent && isTyping(e.target)) typedIn.current = e.target; };
        const onFocus = () => { typedIn.current = null; };
        window.addEventListener('input', onInput, true);
        window.addEventListener('focusin', onFocus, true);
        window.addEventListener('focusout', onFocus, true);
        return () => {
            window.removeEventListener('input', onInput, true);
            window.removeEventListener('focusin', onFocus, true);
            window.removeEventListener('focusout', onFocus, true);
        };
    }, []);

    useEffect(() => {
        if (!enabled) return;
        const onKey = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
            if (typedIn.current !== null && typedIn.current === e.target) return;
            const key = e.key.toLowerCase();
            const step = key === 'z' && !e.shiftKey ? undo : key === 'z' || key === 'y' ? redo : null;
            if (!step) return;
            e.preventDefault();
            if (!e.repeat) step();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [undo, redo, enabled]);
}

/**
 * A number that is the same for everything one press does, for `useUndoable`'s `edit`:
 * a whole drag, a held arrow, the digits typed into a field. Read it at the time of the edit.
 */
export function useGesture() {
    const gesture = useRef(1);
    useEffect(() => {
        const next = () => { gesture.current++; };
        const onKey = (e: KeyboardEvent) => { if (!e.repeat && !isTyping(e.target)) next(); };
        window.addEventListener('pointerdown', next, true);
        // A screen reader clicks without a press before it.
        window.addEventListener('click', next, true);
        window.addEventListener('keydown', onKey, true);
        // Not the capture phase: a field that saves its value on leaving does so first, as part of the typing.
        window.addEventListener('focusout', next);
        return () => {
            window.removeEventListener('pointerdown', next, true);
            window.removeEventListener('click', next, true);
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('focusout', next);
        };
    }, []);
    return gesture;
}
