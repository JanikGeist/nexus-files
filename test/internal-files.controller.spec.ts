import { InternalFilesController } from "../src/internal/internal-files.controller";
import type { FilesService } from "../src/files/files.service";
import type { File } from "@prisma/client";
import { NotFoundException } from "@nestjs/common";
import type { Response } from "express";
import { PassThrough, Readable } from "stream";

function makeFile(overrides: Partial<File> = {}): File {
  return {
    id: "file-uuid-1",
    ownerUserId: "owner-1",
    folderId: null,
    filename: "beach.jpg",
    sizeBytes: BigInt(2048),
    contentType: "image/jpeg",
    checksumSha256: null,
    storageBackend: "minio",
    objectKey: "owner-1/some-uuid",
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    hardDeletedAt: null,
    ...overrides,
  };
}

describe("InternalFilesController", () => {
  it("reports the owner and media type a calling service needs to vet a file id", async () => {
    const files = {
      internalGet: jest.fn().mockResolvedValue(makeFile()),
    } as unknown as FilesService;

    const result = await new InternalFilesController(files).getFile(
      "file-uuid-1",
    );

    expect(result).toEqual({
      id: "file-uuid-1",
      ownerUserId: "owner-1",
      filename: "beach.jpg",
      contentType: "image/jpeg",
      // A string, not a number: size_bytes is a BigInt and does not survive
      // JSON as one.
      sizeBytes: "2048",
      downloadUrl: "/api/files/files/file-uuid-1/content",
    });
  });

  it("streams the WebP thumbnail with long-lived private caching", async () => {
    const files = {
      internalThumbnail: jest.fn().mockResolvedValue({
        stream: Readable.from([Buffer.from("webp-bytes")]),
        contentType: "image/webp",
      }),
    } as unknown as FilesService;
    const res = new PassThrough() as unknown as Response & PassThrough;
    const headers: Record<string, string> = {};
    (
      res as unknown as { setHeader: (k: string, v: string) => void }
    ).setHeader = (k, v) => {
      headers[k] = v;
    };
    const chunks: Buffer[] = [];
    res.on("data", (c: Buffer) => chunks.push(c));
    const done = new Promise((resolve) => res.on("end", resolve));

    await new InternalFilesController(files).streamThumbnail(
      "file-uuid-1",
      { width: 40 },
      res,
    );
    await done;

    expect(files.internalThumbnail).toHaveBeenCalledWith("file-uuid-1", {
      width: 40,
    });
    expect(headers["Content-Type"]).toBe("image/webp");
    expect(headers["Cache-Control"]).toBe(
      "private, max-age=31536000, immutable",
    );
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Content-Security-Policy"]).toBe(
      "default-src 'none'; sandbox",
    );
    expect(Buffer.concat(chunks).toString()).toBe("webp-bytes");
  });

  it("answers 404 when the file type has no thumbnail", async () => {
    const files = {
      internalThumbnail: jest.fn().mockResolvedValue(null),
    } as unknown as FilesService;

    await expect(
      new InternalFilesController(files).streamThumbnail(
        "file-uuid-1",
        {},
        {} as Response,
      ),
    ).rejects.toThrow(NotFoundException);
  });
});
