import { v4 as uuidv4 } from 'uuid';
import type { FileRecord } from '../../types';
import { encodeWAV } from '../../lib/audio/wavEncoder';
import type { RecordedCut } from './RecordModal';

export const RECORDED_ORIGIN = 'Recorded';

/**
 * A cut as a new file with one version, `Original`. A project file is named like
 * an upload, in capitals without `.wav`; a user library file keeps the cut's
 * file name, which the library folder is keyed by.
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
    };
}
