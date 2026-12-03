import { v4 as uuidv4 } from 'uuid';
import type { FileRecord, UserLibrary } from '../../types';
import { encodeWAV } from '../../lib/audio/wavEncoder';
import {
    loadBrowsePoolFromDB, loadUserLibraryFromDB, saveBrowsePoolToDB, saveUserLibraryToDB,
} from '../../utils/persistence';
import { claimFileName } from '../../utils/fileName';
import { matchFolderCase } from '../../utils/libraryFolder';
import type { RecordedCut } from './RecordModal';

export const RECORDED_ORIGIN = 'Recorded';

/**
 * A cut as a new file with one version, `Original`. A project file is named like
 * an upload, in capitals without `.wav`; a user library file keeps the cut's
 * file name and folder, which the library folder on disk is keyed by.
 */
export function fileFromCut(cut: RecordedCut, where: 'project' | 'library', parked: boolean): FileRecord {
    const id = uuidv4();
    const versionId = uuidv4();
    return {
        id,
        name: where === 'library' ? cut.name : cut.name.replace(/\.wav$/i, '').toUpperCase(),
        originalName: cut.name,
        versions: [{
            id: versionId,
            timestamp: Date.now(),
            description: 'Original',
            blob: encodeWAV(cut.buffer),
            duration: cut.buffer.duration,
        }],
        currentVersionId: versionId,
        isParked: parked,
        origin: RECORDED_ORIGIN,
        tags: cut.tags,
        ...(where === 'library' && cut.folder ? { folder: cut.folder } : {}),
    };
}

/** The cut as a loose file: a WAV and its name, for an editor or a pool outside Studio. */
export const looseFromCut = (cut: RecordedCut) => ({
    name: cut.name,
    blob: encodeWAV(cut.buffer),
    duration: cut.buffer.duration,
    origin: RECORDED_ORIGIN,
});

/** Appended to Browse's temporary pool store, for a screen that doesn't hold the pool itself. */
export async function addCutToBrowsePoolStore(cut: RecordedCut): Promise<void> {
    const loose = looseFromCut(cut);
    const pool = await loadBrowsePoolFromDB();
    await saveBrowsePoolToDB([...pool, {
        id: uuidv4(),
        name: loose.name.replace(/\.wav$/i, ''),
        fileName: loose.name,
        duration: loose.duration,
        originalDuration: loose.duration,
        origin: RECORDED_ORIGIN,
        original: loose.blob,
        current: loose.blob,
    }]);
}

/**
 * Into the user library store, outside Studio. Studio writes `pendingDiskWrite`
 * files into `User_Library/` the next time it opens. The name is made unique
 * against the store as it is now. Returns the library and the name used.
 */
export async function saveCutToLibraryStore(cut: RecordedCut): Promise<{ library: UserLibrary; name: string }> {
    const library: UserLibrary = (await loadUserLibraryFromDB()) ?? { files: {}, metadata: {} };
    const taken = new Set(Object.values(library.files).map(f => f.name.toLowerCase()));
    const name = claimFileName(cut.name.replace(/\.wav$/i, ''), taken);
    const folder = matchFolderCase(cut.folder ?? '', Object.values(library.files));
    const file = { ...fileFromCut({ ...cut, name, folder }, 'library', true), pendingDiskWrite: true };
    const next = { ...library, files: { ...library.files, [file.id]: file } };
    await saveUserLibraryToDB(next);
    return { library: next, name };
}
