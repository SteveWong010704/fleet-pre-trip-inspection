import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { InspectionPhoto } from '../types';
import { uploadPhoto } from './api';
import { PhotoUploads } from './photoUploads';

/** Sends the photos of the inspection in progress while the driver goes on (see photoUploads.ts). */
export function usePhotoUploads(
  photos: InspectionPhoto[],
  setPhotos: Dispatch<SetStateAction<InspectionPhoto[]>>,
  inProgress: boolean
): PhotoUploads {
  const ref = useRef<PhotoUploads | null>(null);
  if (!ref.current) {
    ref.current = new PhotoUploads({
      send: (photo, signal) => uploadPhoto(photo.url, signal),
      onSent: (key, uploadId) => setPhotos((all) => all.map((p) => (p.key === key ? { ...p, uploadId } : p))),
    });
  }
  const uploads = ref.current;

  useEffect(() => {
    uploads.sync(inProgress ? photos : []);
  }, [photos, inProgress]);

  // The phone has a connection again, or the driver comes back from the camera
  useEffect(() => {
    const wake = () => { if (document.visibilityState === 'visible') uploads.wake(); };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, []);

  return uploads;
}
