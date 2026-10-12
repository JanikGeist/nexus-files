import type { Response } from "express";

/**
 * Extension → MIME map for the media types a browser needs to recognise in
 * order to route a download to the right place. On mobile, the OS decides
 * whether a downloaded file lands in the gallery (image/video) or in a generic
 * Files/Downloads folder purely from the `Content-Type`. Web uploads from a
 * phone camera frequently arrive with an empty `file.type`, so those objects
 * get stored as `application/octet-stream` and later download as an
 * unrecognised binary — broken, and handed off to whatever app claims it.
 *
 * We only need to cover image/video (plus a few everyday types) here; anything
 * unmapped keeps the octet-stream fallback, which is the safe default for
 * genuinely opaque binaries.
 */
const EXTENSION_MIME: Record<string, string> = {
  // Images
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  tif: "image/tiff",
  tiff: "image/tiff",
  ico: "image/x-icon",
  // Video
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  "3gp": "video/3gpp",
  ogv: "video/ogg",
  // Audio
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  // Documents
  pdf: "application/pdf",
  txt: "text/plain",
};

const GENERIC_TYPES = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
]);

/**
 * Resolve the MIME type to serve for a download. Prefers a meaningful stored
 * type; falls back to the filename extension when the stored type is missing or
 * generic. This runs at download time, so it also repairs files that were
 * uploaded before the type was captured correctly — no data migration needed.
 */
export function resolveContentType(
  filename: string,
  storedType?: string | null,
): string {
  const stored = (storedType ?? "").trim();
  if (!GENERIC_TYPES.has(stored.toLowerCase())) return stored;

  const ext = filename.includes(".")
    ? filename.split(".").pop()!.toLowerCase()
    : "";
  return EXTENSION_MIME[ext] ?? "application/octet-stream";
}

/**
 * Build an RFC 6266 compliant `Content-Disposition` value. Emits an ASCII
 * `filename` fallback plus a UTF-8 `filename*` for non-ASCII names, instead of
 * jamming a percent-encoded string into the quoted `filename` (which browsers
 * take literally, saving names like `holiday%20photo.jpg`).
 */
export function buildContentDisposition(
  filename: string,
  disposition: "attachment" | "inline",
): string {
  const asciiFallback = filename
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Headers for every response that carries a stored object's bytes. The bytes
 * are user-supplied, so a browser must never sniff them into something active
 * (HTML, SVG with script) or run them as a document on our origin, even when
 * opened directly: `nosniff` pins the declared type and `sandbox` gives the
 * document an opaque origin with scripts disabled (TKT-127).
 */
export function setUntrustedContentHeaders(res: Response): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
}

/**
 * Headers for a generated thumbnail: its own type, cached privately for good
 * (a thumbnail never changes for an object key), served as untrusted content.
 */
export function setThumbnailHeaders(res: Response, contentType: string): void {
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  setUntrustedContentHeaders(res);
}

/**
 * Set the standard headers for streaming a stored object back to a client.
 * Centralises MIME resolution and `Content-Disposition` so every download
 * endpoint stays consistent.
 */
export function setDownloadHeaders(
  res: Response,
  opts: {
    filename: string;
    contentType?: string | null;
    sizeBytes?: bigint | number;
    disposition: "attachment" | "inline";
    contentRange?: string;
  },
): void {
  res.setHeader(
    "Content-Type",
    resolveContentType(opts.filename, opts.contentType),
  );
  if (opts.sizeBytes !== undefined)
    res.setHeader("Content-Length", opts.sizeBytes.toString());
  res.setHeader(
    "Content-Disposition",
    buildContentDisposition(opts.filename, opts.disposition),
  );
  if (opts.disposition === "attachment")
    res.setHeader("Accept-Ranges", "bytes");
  if (opts.contentRange) res.setHeader("Content-Range", opts.contentRange);
  setUntrustedContentHeaders(res);
}
