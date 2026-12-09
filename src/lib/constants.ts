// ── File attachments ─────────────────────────────────────────

/** Metadata for a file uploaded to the sandbox workspace */
export type FileRef = { name: string; type: string };

/** Max individual file size for native multimodal injection */
export const MAX_NATIVE_FILE_BYTES = 20 * 1024 * 1024;

/** Max total bytes for all native multimodal files combined */
export const MAX_NATIVE_TOTAL_BYTES = 50 * 1024 * 1024;

/** Extension → MIME type map for common native-multimodal file types. Covers
 *  images, PDF, audio and video so files re-attached from the workspace (where
 *  the browser-provided type is gone) still resolve to a native modality. */
const EXT_MIME: Record<string, string> = {
  // Images
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  // Documents
  ".pdf": "application/pdf",
  // Audio
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".flac": "audio/flac",
  // Video
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mpeg": "video/mpeg",
  ".mpg": "video/mpeg",
  ".avi": "video/x-msvideo",
};

/**
 * Return a reliable MIME type for a file.
 * - Uses the browser-provided type if non-empty and plausible (contains `/`)
 * - Falls back to extension-based detection for known multimodal types
 * - Returns empty string for unknown types (caller treats as non-native)
 */
export function inferMimeType(filename: string, browserType: string): string {
  if (browserType && browserType.includes("/")) return browserType;
  const dot = filename.lastIndexOf(".");
  if (dot === -1) return "";
  const ext = filename.slice(dot).toLowerCase();
  return EXT_MIME[ext] ?? "";
}

/** Default model list filter — overridable via settings UI */
export const DEFAULT_MODEL_MIN_CONTEXT = 100_000;

/** Format bytes to human-readable string */
/** A size for people. With a `locale`, in its digits and unit names ("1,5 МБ", "72 Б"). */
export function formatSize(bytes: number, locale?: string): string {
  const units = ["B", "KB", "MB", "GB"];
  const i = bytes > 0 ? Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1) : 0;
  const size = bytes / Math.pow(1024, i);
  if (!locale) return bytes === 0 ? "0 B" : `${i === 0 ? size : size.toFixed(1)} ${units[i]}`;
  const unit = ["byte", "kilobyte", "megabyte", "gigabyte"][i];
  // Bytes in the narrow form: the short one is the word "byte" in English.
  const parts = new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: i ? "short" : "narrow", maximumFractionDigits: i ? 1 : 0 }).formatToParts(size);
  return `${parts.filter((p) => p.type !== "unit" && p.type !== "literal").map((p) => p.value).join("")}\u00a0${parts.find((p) => p.type === "unit")?.value ?? units[i]}`;
}
