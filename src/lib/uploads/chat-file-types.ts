const CHAT_ATTACHMENT_EXTENSIONS = [
  // Images (HEIC/HEIF are intentionally excluded because they are not supported).
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "svg",
  "bmp",
  // Documents
  "pdf",
  "doc",
  "docx",
  "txt",
  // Audio
  "mp3",
  "wav",
  "ogg",
  "aac",
  "flac",
  "m4a",
  // Video
  "mp4",
  "mpeg",
  "mpg",
  "webm",
  "mov",
  "avi",
  "flv",
  "wmv",
  "3gp",
  "3gpp",
] as const;

const CHAT_ATTACHMENT_EXTENSION_SET = new Set<string>(
  CHAT_ATTACHMENT_EXTENSIONS,
);

/**
 * Explicit extensions keep unsupported formats disabled in native file pickers.
 * Do not replace the image entries with `image/*`: that also enables HEIC/HEIF.
 */
export const CHAT_ATTACHMENT_ACCEPT = CHAT_ATTACHMENT_EXTENSIONS.map(
  (extension) => `.${extension}`,
).join(",");

export function isSupportedChatAttachment(fileName: string): boolean {
  const extension = fileName.split(".").pop()?.toLowerCase();
  return Boolean(extension && CHAT_ATTACHMENT_EXTENSION_SET.has(extension));
}

const RESIZABLE_CHAT_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/bmp",
]);
/** Smaller photos upload quickly as they are and skip the resize module. */
const RESIZE_FROM_BYTES = 1024 * 1024;
/**
 * PNG is mostly screenshots with small text, where scaling can blur a digit.
 * They stay untouched while they fit the 4.5 MB request limit with a margin.
 */
const RESIZE_PNG_FROM_BYTES = 4 * 1024 * 1024;
/** Larger inputs risk running a phone out of memory while decoding. */
export const MAX_RESIZE_INPUT_BYTES = 25 * 1024 * 1024;

/**
 * True when a picked photo is worth shrinking in the browser first. GIF and
 * SVG are excluded: a canvas would drop GIF animation and rasterize SVG.
 */
export function shouldPrepareChatImage(file: Pick<File, "size" | "type">) {
  const resizeFrom =
    file.type === "image/png" ? RESIZE_PNG_FROM_BYTES : RESIZE_FROM_BYTES;
  return (
    RESIZABLE_CHAT_IMAGE_TYPES.has(file.type) &&
    file.size > resizeFrom &&
    file.size <= MAX_RESIZE_INPUT_BYTES
  );
}
