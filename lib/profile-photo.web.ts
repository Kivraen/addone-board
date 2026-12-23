type PickedPhoto = { mimeType?: string | null; uri: string };

const PHOTO_SIZE = 1024;

/** A browser hands over the whole file, so crop the middle square and shrink it for upload. */
export async function prepareProfilePhoto(photo: PickedPhoto): Promise<PickedPhoto> {
  let source: ImageBitmap;
  try {
    source = await createImageBitmap(await (await fetch(photo.uri)).blob());
  } catch {
    throw new Error("This browser can't open that picture. Try a JPEG or PNG.");
  }

  const side = Math.min(source.width, source.height);
  const size = Math.min(side, PHOTO_SIZE);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser can't prepare the picture.");
  // JPEG has no transparency; without this, clear areas would turn black.
  context.fillStyle = "#FFFFFF";
  context.fillRect(0, 0, size, size);
  context.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, size, size);
  source.close();

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("This browser can't prepare the picture.");
  return { mimeType: "image/jpeg", uri: URL.createObjectURL(blob) };
}

/** On a computer the camera option would only open the same file window as the library option. */
export function canTakePhoto() {
  return window.matchMedia("(pointer: coarse)").matches;
}
