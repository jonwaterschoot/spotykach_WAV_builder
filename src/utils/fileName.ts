/**
 * File names for the user library and the pools. Library files on disk are found
 * by their path under `User_Library/`, so two files with one name in one folder
 * overwrite each other there. The app keeps names unique across the whole library.
 */

/** Replaces the characters no file system allows. Spaces stay. */
export const sanitizeFileName = (name: string): string =>
    // Control characters are matched on purpose: no file system takes them.
    // eslint-disable-next-line no-control-regex
    name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();

/**
 * `base.wav`, or `base-2.wav`, `base-3.wav`… when that name is taken. `taken`
 * holds lower-case names, and the name returned is added to it.
 */
export function claimFileName(base: string, taken: Set<string>, ext = '.wav'): string {
    let fileName = `${base}${ext}`;
    for (let n = 2; taken.has(fileName.toLowerCase()); n++) fileName = `${base}-${n}${ext}`;
    taken.add(fileName.toLowerCase());
    return fileName;
}
