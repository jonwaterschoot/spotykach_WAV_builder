/**
 * The button rows of the config editors (Studio's config.txt window and `#/config`): one row
 * per way to the device, card, file or USB, with its label in front.
 */
export const ROW_BUTTON = 'flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg font-bold text-[11px] uppercase tracking-wider transition-all disabled:opacity-40 disabled:cursor-not-allowed';
/** A button that isn't the row's main one. Its outline is a ring, not a border, so it's as tall as the filled ones. */
export const ROW_QUIET = 'ring-1 ring-inset ring-gray-800 bg-black/40 text-gray-300 hover:text-white hover:bg-white/5';
export const ROW_LABEL = 'w-16 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-500';
/** Lines a status under the rows up with their buttons: the label's width plus the row's gap. */
export const ROW_INDENT = 'pl-[4.5rem]';
