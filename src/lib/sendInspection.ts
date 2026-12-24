import type { InspectionPhoto, InspectionRecord } from '../types';
import type { PhotoUploads } from './photoUploads';

/** The server does not have some of the photos the submit named. */
export class PhotosMissing extends Error {
  constructor(message: string, readonly uploadIds: string[]) { super(message); }
}

/**
 * Submits an inspection: first what is left of the photos, then the inspection itself, which only
 * names them. A photo the server could not take on its own is sent inside the inspection.
 */
export async function sendInspection(
  photos: InspectionPhoto[],
  uploads: PhotoUploads,
  post: (photos: InspectionPhoto[]) => Promise<InspectionRecord>,
  progress: (text: string) => void
): Promise<InspectionRecord> {
  for (let round = 0; ; round++) {
    await uploads.finish((sent, total) => progress(`Sending photos (${sent} of ${total} done)...`));
    progress('Saving the inspection...');
    const named = photos.map(({ key, uploadId, ...photo }) => {
      const id = uploads.idOf({ key, ...photo });
      return id ? { ...photo, url: '', uploadId: id } : photo;
    });
    try {
      const saved = await post(named);
      // The phone has its own copies: no need to download them again to show the pass
      const place = (p: InspectionPhoto) => `${p.itemId}|${p.slotIndex ?? ''}`;
      const own = new Map(photos.map((p) => [place(p), p.url]));
      return { ...saved, photos: (saved.photos || []).map((p) => ({ ...p, url: own.get(place(p)) || p.url })) };
    } catch (err) {
      if (!(err instanceof PhotosMissing) || round >= 2) throw err;
      uploads.lost(err.uploadIds, round === 1);
    }
  }
}
