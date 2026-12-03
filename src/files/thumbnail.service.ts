import { Inject, Injectable, Logger } from "@nestjs/common";
import { spawn } from "child_process";
import { randomUUID } from "crypto";
import { createWriteStream } from "fs";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { pipeline } from "stream/promises";
import { Readable } from "stream";
import sharp from "sharp";
import { Semaphore } from "../common/semaphore";
import {
  ObjectNotFoundError,
  STORAGE_ADAPTER,
  type StorageAdapter,
} from "../storage/storage.interface";

/** Thumbnails are cached under `thumb/<object key>`. */
export const THUMB_PREFIX = "thumb/";
const THUMB_MAX_DIM = 400;
/**
 * The sizes a thumbnail is made in: a requested size is rounded up to the next
 * one, so a file has at most this many cached thumbnails (and a client can't
 * make the cache grow by asking for odd sizes). 400 is the original size and
 * keeps its original cache key; a thumbnail is never enlarged past the file.
 */
export const THUMB_SIZES = [64, 128, 256, THUMB_MAX_DIM] as const;
export interface ThumbnailRequest {
  width?: number;
  height?: number;
}

/**
 * The size bucket for `?width&height`: the larger of the two, rounded up to a
 * size in `THUMB_SIZES` (anything below 64 gets 64, above 400 gets 400); neither
 * given means the full 400.
 */
export function thumbnailSize(request?: ThumbnailRequest): number {
  const asked = Math.max(request?.width ?? 0, request?.height ?? 0);
  if (!(asked > 0)) return THUMB_MAX_DIM;
  return THUMB_SIZES.find((size) => size >= asked) ?? THUMB_MAX_DIM;
}
const THUMB_CONTENT_TYPE = "image/webp";

/** Generations running at once, process-wide (`THUMBNAIL_CONCURRENCY`). */
const DEFAULT_CONCURRENCY = 2;
/**
 * Images with more pixels than this are refused before they are decoded: a
 * decoded 50 MP RGBA image is already ~200 MB.
 */
export const THUMB_MAX_INPUT_PIXELS = 50_000_000;
/** An ffmpeg frame extraction is killed after this long. */
export const FFMPEG_TIMEOUT_MS = 20_000;
/**
 * A failed generation is remembered this long, so a file that always fails
 * (corrupt, hostile, too large) can't keep the generation slots busy by being
 * requested in a loop; the UI shows its icon meanwhile.
 */
export const FAILURE_TTL_MS = 5 * 60_000;
/** Most failures remembered at once; the oldest is dropped first. */
export const MAX_REMEMBERED_FAILURES = 1000;

export interface ThumbnailResult {
  stream: Readable;
  contentType: string;
}

/**
 * Lazily produces small WebP thumbnails for image and video objects. The first
 * request for a file generates the thumbnail (resizing the original image, or
 * extracting a poster frame from a video via ffmpeg) and caches it in storage
 * under a `thumb/` prefix; subsequent requests stream the cached object. Grid
 * views fetch these (~10–30 KB) instead of the full-resolution originals.
 *
 * Generation is bounded, because a cold gallery (or a public share link) can
 * ask for hundreds of thumbnails of large originals at once: at most
 * `THUMBNAIL_CONCURRENCY` run at a time, concurrent requests for the same
 * thumbnail share one generation, sharp decodes on one thread without a cache
 * and refuses images over `THUMB_MAX_INPUT_PIXELS`, and ffmpeg is killed after
 * `FFMPEG_TIMEOUT_MS`.
 */
@Injectable()
export class ThumbnailService {
  private readonly logger = new Logger(ThumbnailService.name);
  private readonly limiter: Semaphore;
  /** Generations in progress, by thumbnail object key. */
  private readonly inFlight = new Map<string, Promise<Buffer | null>>();
  /** Thumbnail key -> time (ms) until which a failed generation isn't retried. */
  private readonly failures = new Map<string, number>();

  constructor(
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
  ) {
    this.limiter = new Semaphore(readConcurrency());
    // Process-wide sharp settings: one libvips thread per image (the
    // semaphore bounds the images), and no operation cache holding decoded
    // originals after they were used.
    sharp.concurrency(1);
    sharp.cache(false);
  }

  /**
   * Returns a thumbnail stream for the given object, or `null` if the content
   * type has no thumbnail (caller should fall back to an icon). Failed
   * generation (corrupt file, unsupported codec, oversized image, ffmpeg
   * timeout) also resolves to `null` rather than throwing.
   */
  async getThumbnail(
    objectKey: string,
    contentType: string,
    request?: ThumbnailRequest,
  ): Promise<ThumbnailResult | null> {
    const size = thumbnailSize(request);
    const isImage = contentType.startsWith("image/");
    const isVideo = contentType.startsWith("video/");
    if (!isImage && !isVideo) return null;

    const thumbKey =
      size === THUMB_MAX_DIM
        ? THUMB_PREFIX + objectKey
        : `${THUMB_PREFIX}${size}/${objectKey}`;

    // Join a generation already running for this thumbnail instead of
    // reading the cache, which it hasn't written yet.
    const running = this.inFlight.get(thumbKey);
    if (running) return toResult(await running);

    const cached = await this.readCached(thumbKey);
    if (cached) return { stream: cached, contentType: THUMB_CONTENT_TYPE };

    if (this.recentlyFailed(thumbKey)) return null;

    return toResult(
      await this.generateOnce(objectKey, thumbKey, isVideo, size),
    );
  }

  private recentlyFailed(thumbKey: string): boolean {
    const until = this.failures.get(thumbKey);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    this.failures.delete(thumbKey);
    return false;
  }

  private rememberFailure(thumbKey: string): void {
    this.failures.delete(thumbKey);
    this.failures.set(thumbKey, Date.now() + FAILURE_TTL_MS);
    if (this.failures.size > MAX_REMEMBERED_FAILURES) {
      const oldest = this.failures.keys().next().value;
      if (oldest !== undefined) this.failures.delete(oldest);
    }
  }

  /** The cached thumbnail's stream, or `null` if it isn't cached yet. */
  private async readCached(thumbKey: string): Promise<Readable | null> {
    try {
      const dl = await this.storage.download({ objectKey: thumbKey });
      return dl.stream;
    } catch (err: unknown) {
      if (err instanceof ObjectNotFoundError) return null;
      throw err;
    }
  }

  /**
   * Generates and caches the thumbnail once, however many requests ask for it
   * meanwhile; every caller gets the same bytes. The entry is removed only
   * after the thumbnail is cached, so later requests find it in storage.
   */
  private generateOnce(
    objectKey: string,
    thumbKey: string,
    isVideo: boolean,
    size: number,
  ): Promise<Buffer | null> {
    const running = this.inFlight.get(thumbKey);
    if (running) return running;

    const generation = this.limiter
      .run(() => this.generateAndCache(objectKey, thumbKey, isVideo, size))
      .finally(() => this.inFlight.delete(thumbKey));
    this.inFlight.set(thumbKey, generation);
    return generation;
  }

  private async generateAndCache(
    objectKey: string,
    thumbKey: string,
    isVideo: boolean,
    size: number,
  ): Promise<Buffer | null> {
    let buffer: Buffer;
    try {
      buffer = isVideo
        ? await this.generateVideo(objectKey, size)
        : await this.generateImage(objectKey, size);
    } catch (err: unknown) {
      // Best-effort: a failed extraction (corrupt file, unsupported codec,
      // too many pixels, ffmpeg timeout) falls back to an icon in the UI
      // rather than erroring the request.
      this.logger.warn(
        `Failed to generate thumbnail for ${objectKey}: ${String(err)}`,
      );
      this.rememberFailure(thumbKey);
      return null;
    }

    // Cache for next time. Best-effort: if the write fails we still serve the
    // freshly generated bytes to the current callers.
    await this.storage
      .upload({
        objectKey: thumbKey,
        stream: Readable.from(buffer),
        contentType: THUMB_CONTENT_TYPE,
        sizeBytes: buffer.length,
      })
      .catch((err: unknown) => {
        this.logger.warn(
          `Failed to cache thumbnail ${thumbKey}: ${String(err)}`,
        );
      });

    return buffer;
  }

  private async generateImage(
    objectKey: string,
    size: number,
  ): Promise<Buffer> {
    const original = await this.storage.download({ objectKey });
    const transformer = sharp({
      failOn: "none",
      limitInputPixels: THUMB_MAX_INPUT_PIXELS,
    })
      .rotate() // honour EXIF orientation before resizing
      .resize(size, size, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 75 });

    // pipe() does not forward source errors to the destination — wire them
    // through so a failed download rejects toBuffer() instead of hanging.
    original.stream.on("error", (err) => transformer.destroy(err));
    original.stream.pipe(transformer);

    try {
      return await transformer.toBuffer();
    } finally {
      // sharp may stop reading early (e.g. pixel limit exceeded): release the
      // storage connection instead of leaving the download half-read.
      original.stream.destroy();
    }
  }

  /**
   * Extracts a poster frame from a video. ffmpeg needs a seekable input for
   * formats whose index lives at the end of the file (e.g. mp4 with a trailing
   * moov atom), so the object is staged to a temp file rather than piped via
   * stdin. The extracted PNG frame is normalised to a WebP through the same
   * sharp pipeline as images.
   */
  private async generateVideo(
    objectKey: string,
    size: number,
  ): Promise<Buffer> {
    const dir = await mkdtemp(join(tmpdir(), "nexus-thumb-"));
    const inputPath = join(dir, `${randomUUID()}.bin`);
    try {
      const original = await this.storage.download({ objectKey });
      await pipeline(original.stream, createWriteStream(inputPath));

      // Try a frame ~1s in (skips black intros); fall back to the first frame
      // for clips shorter than a second.
      let frame = await this.extractFrame(inputPath, 1);
      if (frame.length === 0) frame = await this.extractFrame(inputPath, 0);
      if (frame.length === 0) throw new Error("ffmpeg produced no frame");

      return await sharp(frame, {
        failOn: "none",
        limitInputPixels: THUMB_MAX_INPUT_PIXELS,
      })
        .resize(size, size, {
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 75 })
        .toBuffer();
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Runs ffmpeg for one frame. A process still running after
   * `FFMPEG_TIMEOUT_MS` (a pathological or hostile file) is killed and the
   * extraction fails.
   */
  private extractFrame(
    inputPath: string,
    seekSeconds: number,
  ): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const proc = spawn("ffmpeg", [
        "-loglevel",
        "error",
        "-ss",
        String(seekSeconds),
        "-i",
        inputPath,
        "-frames:v",
        "1",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "pipe:1",
      ]);

      const chunks: Buffer[] = [];
      let stderr = "";
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        proc.kill("SIGKILL");
      }, FFMPEG_TIMEOUT_MS);

      proc.stdout.on("data", (c: Buffer) => chunks.push(c));
      proc.stderr.on("data", (c: Buffer) => {
        stderr += c.toString();
      });
      proc.on("error", (err) => {
        // e.g. ffmpeg binary not found
        clearTimeout(timer);
        reject(err);
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut)
          reject(new Error(`ffmpeg killed after ${FFMPEG_TIMEOUT_MS} ms`));
        else if (code === 0) resolve(Buffer.concat(chunks));
        else
          reject(
            new Error(`ffmpeg exited with code ${code}: ${stderr.trim()}`),
          );
      });
    });
  }
}

function toResult(buffer: Buffer | null): ThumbnailResult | null {
  return buffer
    ? { stream: Readable.from(buffer), contentType: THUMB_CONTENT_TYPE }
    : null;
}

function readConcurrency(): number {
  const raw = process.env["THUMBNAIL_CONCURRENCY"];
  if (!raw) return DEFAULT_CONCURRENCY;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `THUMBNAIL_CONCURRENCY must be a positive integer, got "${raw}"`,
    );
  }
  return value;
}
