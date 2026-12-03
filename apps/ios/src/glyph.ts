const SCALE = 3;
const PICTURE_PX = 30;
const MAX_CACHED_PICTURES = 256;

const settledPictures = new Map<string, string>();
const pendingPictures = new Map<string, Promise<string>>();

function pictureKey(url: string, size: number): string {
  return `${size}:${url}`;
}

export function getCachedImagePng(url: string, size = PICTURE_PX): string | undefined {
  return settledPictures.get(pictureKey(url, size));
}

/** A declared picture (an image URL, such as a local blob avatar) as a square PNG, cropped to fill. */
export function rasterizeImage(url: string, size = PICTURE_PX): Promise<string> {
  const key = pictureKey(url, size);
  const settled = settledPictures.get(key);
  if (settled !== undefined) {
    return Promise.resolve(settled);
  }
  const existing = pendingPictures.get(key);
  if (existing) {
    return existing;
  }
  const task = decodeAndCropImage(url, size).then((png) => {
    pendingPictures.delete(key);
    if (png) {
      if (settledPictures.size >= MAX_CACHED_PICTURES) {
        settledPictures.clear();
      }
      settledPictures.set(key, png);
    }
    return png;
  });
  pendingPictures.set(key, task);
  return task;
}

async function decodeAndCropImage(url: string, size: number): Promise<string> {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    return "";
  }
  const px = size * SCALE;
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = px;
  canvas.height = px;
  canvas
    .getContext("2d")
    ?.drawImage(
      image,
      (image.naturalWidth - side) / 2,
      (image.naturalHeight - side) / 2,
      side,
      side,
      0,
      0,
      px,
      px,
    );
  return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
}
