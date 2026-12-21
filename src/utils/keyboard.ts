/** Text entry, where letters, Space and Delete belong to the field. On a focused checkbox, slider or button, the window's keys still work. */
export const isTyping = (el: EventTarget | null) =>
    el instanceof HTMLElement && (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName)
        || (el instanceof HTMLInputElement && !/^(checkbox|radio|button|range)$/.test(el.type)));
