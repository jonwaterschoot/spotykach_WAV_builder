import { sanitizeFileName } from './fileName';

/**
 * Paths inside the work folder's `User_Library/`. A library file sits at the
 * root or in a subfolder (`FileRecord.folder`), and is found on disk by its path
 * under `User_Library/`, compared without case.
 */

export const LIBRARY_DIR = 'User_Library';

/** Where recordings saved to the library go, unless the Record window names another folder. */
export const RECORDINGS_FOLDER = 'Recordings';

/** Browser scratch files and hidden entries: never library files. */
const isScratch = (name: string) => name.startsWith('.') || name.endsWith('.crswap') || name.endsWith('.tmp');

/**
 * A folder path as typed (`Recordings/Drums`, with `\\` or `/`), each part made
 * a valid folder name. Empty parts, `.` and `..` are dropped. Empty: the root.
 */
export function cleanFolder(raw: string): string {
    return raw.split(/[\\/]+/)
        .map(part => sanitizeFileName(part).replace(/[. ]+$/, ''))
        .filter(part => part && part !== '.' && part !== '..')
        .join('/');
}

/**
 * `folder` with each part spelled as the library already spells it, so a cut
 * typed into `recordings` joins `Recordings` rather than show as a second folder.
 */
export function matchFolderCase(folder: string, files: Iterable<{ folder?: string }>): string {
    const known = new Map<string, string>();
    for (const file of files) {
        const parts = (file.folder ?? '').split('/').filter(Boolean);
        for (let i = 1; i <= parts.length; i++) {
            const path = parts.slice(0, i).join('/');
            if (!known.has(path.toLowerCase())) known.set(path.toLowerCase(), path);
        }
    }
    let out = '';
    for (const part of folder.split('/').filter(Boolean)) {
        const next = out ? `${out}/${part}` : part;
        out = known.get(next.toLowerCase()) ?? next;
    }
    return out;
}

/** `Recordings/take.wav`, or `take.wav` at the root. */
export const libraryPath = (file: { name: string; folder?: string }) =>
    file.folder ? `${file.folder}/${file.name}` : file.name;

/** The key a file is matched by on disk: its path, lower case. */
export const libraryKey = (file: { name: string; folder?: string }) => libraryPath(file).toLowerCase();

/** The handle of `folder` under `libDir`, made on the way when `create`. Throws when a part is missing. */
export async function folderHandle(libDir: FileSystemDirectoryHandle, folder: string | undefined, create: boolean): Promise<FileSystemDirectoryHandle> {
    let dir = libDir;
    for (const part of (folder ?? '').split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(part, { create });
    return dir;
}

export interface LibraryEntry {
    /** Under `User_Library/`, without the name. Empty at the root. */
    folder: string;
    name: string;
    handle: FileSystemFileHandle;
}

/** Every file under `dir`, subfolders included, scratch and hidden entries left out. */
export async function* walkLibrary(dir: FileSystemDirectoryHandle, folder = ''): AsyncGenerator<LibraryEntry> {
    for await (const [name, entry] of dir.entries()) {
        if (isScratch(name)) continue;
        if (entry.kind === 'file') yield { folder, name, handle: entry as FileSystemFileHandle };
        else yield* walkLibrary(entry as FileSystemDirectoryHandle, folder ? `${folder}/${name}` : name);
    }
}
