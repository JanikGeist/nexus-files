import { EventEmitter } from "events";
import { PassThrough, Readable } from "stream";
import { deflateSync } from "zlib";
import sharp from "sharp";
import type { DeepMockProxy } from "jest-mock-extended";
import { mockDeep } from "jest-mock-extended";
import {
  FAILURE_TTL_MS,
  FFMPEG_TIMEOUT_MS,
  THUMB_SIZES,
  ThumbnailService,
  thumbnailSize,
} from "../../src/files/thumbnail.service";
import {
  ObjectNotFoundError,
  type DownloadResult,
  type StorageAdapter,
} from "../../src/storage/storage.interface";

jest.mock("child_process", () => ({ spawn: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { spawn } = require("child_process") as { spawn: jest.Mock };

function downloadOf(body: Buffer): DownloadResult {
  return {
    stream: Readable.from(body),
    contentType: "application/octet-stream",
    sizeBytes: BigInt(body.length),
    statusCode: 200,
  };
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) {
    let c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A PNG whose header claims 10000 x 10000 pixels (100 MP); no real pixels. */
function oversizedPng(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(10_000, 0);
  ihdr.writeUInt32BE(10_000, 4);
  ihdr[8] = 8; // bit depth
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(Buffer.alloc(10))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function smallPng(): Promise<Buffer> {
  return sharp({
    create: {
      width: 800,
      height: 600,
      channels: 3,
      background: { r: 200, g: 40, b: 40 },
    },
  })
    .png()
    .toBuffer();
}

describe("ThumbnailService", () => {
  let storage: DeepMockProxy<StorageAdapter>;
  let objects: Map<string, Buffer>;

  function service(): ThumbnailService {
    return new ThumbnailService(storage);
  }

  beforeEach(() => {
    objects = new Map();
    storage = mockDeep<StorageAdapter>();
    storage.download.mockImplementation(({ objectKey }) => {
      const body = objects.get(objectKey);
      return body
        ? Promise.resolve(downloadOf(body))
        : Promise.reject(new ObjectNotFoundError(objectKey));
    });
    storage.upload.mockImplementation(async ({ objectKey, stream }) => {
      objects.set(objectKey, await readAll(stream));
    });
  });

  afterEach(() => {
    delete process.env["THUMBNAIL_CONCURRENCY"];
    jest.useRealTimers();
    spawn.mockReset();
  });

  it("returns null for a type without thumbnails, touching no storage", async () => {
    await expect(
      service().getThumbnail("a.pdf", "application/pdf"),
    ).resolves.toBeNull();
    expect(storage.download).not.toHaveBeenCalled();
  });

  it("serves a cached thumbnail with a single GetObject", async () => {
    objects.set("thumb/a", Buffer.from("cached-webp"));

    const result = await service().getThumbnail("a", "image/png");

    expect(result?.contentType).toBe("image/webp");
    expect((await readAll(result!.stream)).toString()).toBe("cached-webp");
    expect(storage.download).toHaveBeenCalledTimes(1);
    expect(storage.headObject).not.toHaveBeenCalled();
  });

  it("generates and caches a WebP thumbnail on a cache miss", async () => {
    objects.set("a", await smallPng());

    const result = await service().getThumbnail("a", "image/png");

    const bytes = await readAll(result!.stream);
    const meta = await sharp(bytes).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(400);
    expect(objects.get("thumb/a")).toEqual(bytes);
  });

  it("rounds a requested size up to a fixed list, so the cache stays bounded", () => {
    expect(THUMB_SIZES).toEqual([64, 128, 256, 400]);
    const cases: [{ width?: number; height?: number } | undefined, number][] = [
      [undefined, 400],
      [{}, 400],
      [{ width: 32 }, 64],
      [{ width: 1 }, 64],
      [{ width: 64 }, 64],
      [{ width: 65 }, 128],
      [{ width: 100, height: 200 }, 256],
      [{ height: 300 }, 400],
      [{ width: 5000 }, 400],
      [{ width: -5 }, 400],
    ];
    for (const [request, expected] of cases) {
      expect(thumbnailSize(request)).toBe(expected);
    }
  });

  it("generates a sized thumbnail under its own cache key, never enlarging", async () => {
    objects.set("a", await smallPng()); // 800 x 600

    const small = await service().getThumbnail("a", "image/png", {
      width: 32,
      height: 32,
    });
    const meta = await sharp(await readAll(small!.stream)).metadata();
    expect(meta.width).toBe(64);
    expect(objects.has("thumb/64/a")).toBe(true);
    expect(objects.has("thumb/a")).toBe(false);

    // Larger than the original: the file's own size, not blown up to 1000.
    objects.set(
      "tiny",
      await sharp({
        create: { width: 50, height: 30, channels: 3, background: "#fff" },
      })
        .png()
        .toBuffer(),
    );
    const tiny = await service().getThumbnail("tiny", "image/png", {
      width: 256,
    });
    expect((await sharp(await readAll(tiny!.stream)).metadata()).width).toBe(
      50,
    );
  });

  it("keeps a failure per size", async () => {
    objects.set("huge", oversizedPng());
    const thumbnails = service();
    await expect(
      thumbnails.getThumbnail("huge", "image/png", { width: 64 }),
    ).resolves.toBeNull();
    const reads = storage.download.mock.calls.length;
    await thumbnails.getThumbnail("huge", "image/png", { width: 64 });
    // The second ask for the same size is answered from the failure cache.
    expect(storage.download.mock.calls.length).toBe(reads + 1);
  });

  it("propagates storage errors other than not-found on the cached path", async () => {
    storage.download.mockRejectedValue(new Error("minio down"));
    await expect(service().getThumbnail("a", "image/png")).rejects.toThrow(
      "minio down",
    );
  });

  it("generates a thumbnail once for concurrent requests", async () => {
    objects.set("a", await smallPng());
    const thumbnails = service();

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        thumbnails.getThumbnail("a", "image/png"),
      ),
    );

    const originalReads = storage.download.mock.calls.filter(
      ([params]) => params.objectKey === "a",
    );
    expect(originalReads).toHaveLength(1);
    expect(storage.upload).toHaveBeenCalledTimes(1);
    const bodies = await Promise.all(results.map((r) => readAll(r!.stream)));
    for (const body of bodies) expect(body).toEqual(bodies[0]);
  });

  it("runs at most THUMBNAIL_CONCURRENCY generations at once", async () => {
    process.env["THUMBNAIL_CONCURRENCY"] = "2";
    const png = await smallPng();
    let open = 0;
    let maxOpen = 0;
    storage.download.mockImplementation(({ objectKey }) => {
      if (objectKey.startsWith("thumb/")) {
        return Promise.reject(new ObjectNotFoundError(objectKey));
      }
      open++;
      maxOpen = Math.max(maxOpen, open);
      const stream = new PassThrough();
      // Deliver the original a little later so generations overlap.
      setTimeout(() => {
        stream.end(png);
      }, 10);
      stream.on("close", () => open--);
      return Promise.resolve({ ...downloadOf(png), stream });
    });
    const thumbnails = service();

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        thumbnails.getThumbnail(`file-${i}`, "image/png"),
      ),
    );

    expect(results.every((r) => r !== null)).toBe(true);
    expect(maxOpen).toBe(2);
  });

  it("refuses an image over the pixel limit cleanly", async () => {
    objects.set("huge", oversizedPng());

    await expect(
      service().getThumbnail("huge", "image/png"),
    ).resolves.toBeNull();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("does not retry a failed generation until the failure expires", async () => {
    objects.set("huge", oversizedPng());
    const svc = service();
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });

    await expect(svc.getThumbnail("huge", "image/png")).resolves.toBeNull();
    const downloads = storage.download.mock.calls.length;

    // Remembered: no storage read, no second generation.
    await expect(svc.getThumbnail("huge", "image/png")).resolves.toBeNull();
    expect(storage.download).toHaveBeenCalledTimes(downloads + 1); // cache probe only

    jest.advanceTimersByTime(FAILURE_TTL_MS + 1);
    await expect(svc.getThumbnail("huge", "image/png")).resolves.toBeNull();
    // Generated again: the cache probe plus the original download.
    expect(storage.download.mock.calls.length).toBeGreaterThan(downloads + 1);
  });

  it("refuses an invalid THUMBNAIL_CONCURRENCY", () => {
    process.env["THUMBNAIL_CONCURRENCY"] = "zero";
    expect(() => service()).toThrow(/THUMBNAIL_CONCURRENCY/);
  });

  it("kills ffmpeg after the timeout and returns no thumbnail", async () => {
    const kill = jest.fn();
    spawn.mockImplementation(() => {
      const proc = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: kill.mockImplementation(() => {
          setImmediate(() => proc.emit("close", null));
          return true;
        }),
      });
      return proc;
    });
    objects.set("clip", Buffer.from("not really a video"));
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });

    const pending = service().getThumbnail("clip", "video/mp4");
    // Let the original be staged to disk and ffmpeg be spawned.
    while (spawn.mock.calls.length === 0) {
      await new Promise((r) => setImmediate(r));
    }
    jest.advanceTimersByTime(FFMPEG_TIMEOUT_MS - 1);
    expect(kill).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(kill).toHaveBeenCalledWith("SIGKILL");

    await expect(pending).resolves.toBeNull();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(storage.upload).not.toHaveBeenCalled();
  });
});
