type PickedPhoto = { mimeType?: string | null; uri: string };

/** The phone's own picker already crops the photo to a square. Browsers: profile-photo.web.ts. */
export async function prepareProfilePhoto(photo: PickedPhoto): Promise<PickedPhoto> {
  return photo;
}

export function canTakePhoto() {
  return true;
}
