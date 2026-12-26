/**
 * Shrinks a large photo in the browser before it is uploaded.
 *
 * Loaded on demand by the chat composer (see `shouldPrepareChatImage`), so it
 * adds nothing to the first page load. Every failure returns the original
 * file: the upload then behaves exactly as it did without this step.
 */

/**
 * The main model fits images within 2048 × 2048 at "high" detail and the
 * multimodal model cuts them into 768-pixel tiles, so pixels beyond this
 * longest side cost upload bytes without adding detail the model sees.
 */
export const MAX_IMAGE_SIDE = 2048;
/** High enough that printed text in a photographed sheet stays sharp. */
export const LOSSY_QUALITY = 0.85;
/** Images at or below the longest side keep their bytes up to this size. */
const KEEP_FITTING_IMAGE_BELOW_BYTES = 4 * 1024 * 1024;
/** A PNG or WebP header region larger than this is not scanned for frames. */
const HEADER_SCAN_BYTES = 1024 * 1024;

type EncodedType = "image/jpeg" | "image/webp" | "image/png";
type Encoded = { blob: Blob; type: EncodedType };

function startsWithAscii(bytes: Uint8Array, text: string, offset = 0) {
  if (bytes.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

function readUint32(bytes: Uint8Array, offset: number) {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

/**
 * True when the file may hold more than one frame (APNG or animated WebP),
 * or when its header cannot be read far enough to tell. Re-encoding through
 * a canvas keeps only the first frame.
 */
export function mayBeAnimated(header: Uint8Array, type: string): boolean {
  if (type === "image/png") {
    let offset = 8;
    while (offset + 8 <= header.length) {
      const length = readUint32(header, offset);
      if (startsWithAscii(header, "acTL", offset + 4)) return true;
      if (startsWithAscii(header, "IDAT", offset + 4)) return false;
      offset += 12 + length;
    }
    return true;
  }
  if (type === "image/webp") {
    if (!startsWithAscii(header, "RIFF") || !startsWithAscii(header, "WEBP", 8))
      return true;
    if (!startsWithAscii(header, "VP8X", 12)) return false;
    if (header.length < 21) return true;
    return (header[20] & 0x02) !== 0;
  }
  return false;
}

export function fitWithin(width: number, height: number, maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const EXTENSIONS: Record<EncodedType, string> = {
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/png": "png",
};

export function renameForType(name: string, type: EncodedType) {
  const extension = EXTENSIONS[type];
  const dot = name.lastIndexOf(".");
  const base = dot >= 0 ? name.slice(0, dot) : name;
  return `${base || "foto"}.${extension}`;
}

type Decoded = {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
};

/**
 * Decodes with orientation applied. `createImageBitmap` frees its pixels on
 * `close()`; `<img>` is the fallback for browsers that reject the option.
 */
async function decodeImage(file: File): Promise<Decoded> {
  try {
    const bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
    });
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close(),
    };
  } catch (bitmapError) {
    if (!(bitmapError instanceof TypeError)) throw bitmapError;
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    // `<img>` applies EXIF orientation, and drawImage draws it as displayed.
    await image.decode();
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function createCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D context unavailable");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  return { canvas, context };
}

function releaseCanvas(canvas: HTMLCanvasElement) {
  // Safari keeps canvas memory until the size drops to zero.
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Halves the image until it is at most twice the target, then draws the
 * target. One large step aliases thin strokes such as small text in browsers
 * whose smoothing is bilinear.
 */
function drawScaled(
  image: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  target: { width: number; height: number },
) {
  let source: CanvasImageSource = image;
  let width = sourceWidth;
  let height = sourceHeight;
  let previous: HTMLCanvasElement | null = null;
  while (width > target.width * 2) {
    width = Math.round(width / 2);
    height = Math.round(height / 2);
    const step = createCanvas(width, height);
    step.context.drawImage(source, 0, 0, width, height);
    if (previous) releaseCanvas(previous);
    previous = step.canvas;
    source = step.canvas;
  }
  const result = createCanvas(target.width, target.height);
  result.context.drawImage(source, 0, 0, target.width, target.height);
  if (previous) releaseCanvas(previous);
  return result;
}

function hasTransparency(
  context: CanvasRenderingContext2D,
  w: number,
  h: number,
) {
  const { data } = context.getImageData(0, 0, w, h);
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] !== 255) return true;
  }
  return false;
}

function encodeAs(canvas: HTMLCanvasElement, type: EncodedType) {
  return new Promise<Encoded>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        // A browser without this encoder returns PNG instead; a canvas over
        // its memory budget returns null.
        if (blob && blob.type === type) resolve({ blob, type });
        else reject(new Error(`Could not encode ${type}`));
      },
      type,
      type === "image/png" ? undefined : LOSSY_QUALITY,
    );
  });
}

/**
 * JPEG for opaque images. Transparent images become WebP, which keeps alpha
 * at a fraction of PNG's size, or PNG where the browser cannot encode WebP.
 */
async function encode(canvas: HTMLCanvasElement, transparent: boolean) {
  if (!transparent) return encodeAs(canvas, "image/jpeg");
  try {
    return await encodeAs(canvas, "image/webp");
  } catch {
    return encodeAs(canvas, "image/png");
  }
}

/**
 * Returns a smaller copy of a photo for upload, or the original file when it
 * is already small, may be animated, cannot be decoded, or would not shrink.
 * The copy has no EXIF data (and so no location), its orientation applied,
 * and a name and type that match its bytes: JPEG, or WebP (PNG as fallback)
 * when the image has transparent pixels.
 */
export async function prepareImageForUpload(file: File): Promise<File> {
  try {
    if (file.type === "image/png" || file.type === "image/webp") {
      const header = new Uint8Array(
        await file.slice(0, HEADER_SCAN_BYTES).arrayBuffer(),
      );
      if (mayBeAnimated(header, file.type)) return file;
    }

    const decoded = await decodeImage(file);
    let result: ReturnType<typeof createCanvas> | null = null;
    try {
      const { width, height } = decoded;
      if (!width || !height) return file;
      if (
        Math.max(width, height) <= MAX_IMAGE_SIDE &&
        file.size <= KEEP_FITTING_IMAGE_BELOW_BYTES
      ) {
        return file;
      }

      const target = fitWithin(width, height, MAX_IMAGE_SIDE);
      result = drawScaled(decoded.source, width, height, target);
      decoded.release();
      const encoded = await encode(
        result.canvas,
        file.type !== "image/jpeg" &&
          hasTransparency(result.context, target.width, target.height),
      );
      if (encoded.blob.size >= file.size) return file;

      return new File([encoded.blob], renameForType(file.name, encoded.type), {
        type: encoded.type,
        lastModified: file.lastModified,
      });
    } finally {
      if (result) releaseCanvas(result.canvas);
      decoded.release();
    }
  } catch {
    return file;
  }
}
