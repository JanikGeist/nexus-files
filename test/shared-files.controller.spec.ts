import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Request, Response } from "express";
import type { ShareAccessClaims } from "../src/authz/share-access.guard";
import { SharedFilesController } from "../src/files/shared-files.controller";
import type { FilesService } from "../src/files/files.service";
import type { NotificationBatcherService } from "../src/notifications/notification-batcher.service";
import type { File } from "@prisma/client";

function makeFile(overrides: Partial<File> = {}): File {
  return {
    id: "file-uuid-1",
    ownerUserId: "owner-1",
    folderId: null,
    filename: "test.pdf",
    sizeBytes: BigInt(1024),
    contentType: "application/pdf",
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

function makeRequest(shareAccess: ShareAccessClaims): Request {
  return { shareAccess, headers: {} } as unknown as Request;
}

function makeClaims(
  overrides: Partial<ShareAccessClaims> = {},
): ShareAccessClaims {
  return {
    resourceId: "file-uuid-1",
    resourceType: "file",
    permissions: { read: true, write: false, delete: false, modify: false },
    actorUserId: null,
    actorUsername: null,
    // The owner of record nexus-sharing put in the token; owns makeFile().
    ownerUserId: "owner-1",
    shareId: null,
    notifyOnUpload: false,
    notifyOnDelete: false,
    notifyOnModify: false,
    notifyChannels: [],
    notifyRateLimits: {},
    ...overrides,
  };
}

describe("SharedFilesController", () => {
  let controller: SharedFilesController;
  let filesService: jest.Mocked<FilesService>;
  let batcher: jest.Mocked<NotificationBatcherService>;

  beforeEach(() => {
    filesService = {
      adminGet: jest.fn(),
      adminStreamDownload: jest.fn(),
      adminStreamThumbnail: jest.fn(),
      adminUpdate: jest.fn(),
      adminSoftDelete: jest.fn(),
    } as unknown as jest.Mocked<FilesService>;

    batcher = {
      notify: jest.fn(),
    } as unknown as jest.Mocked<NotificationBatcherService>;

    filesService.adminGet.mockResolvedValue(makeFile());
    controller = new SharedFilesController(filesService, batcher);
  });

  describe("owner of record (TKT-116)", () => {
    const ALL = { read: true, write: true, delete: true, modify: true };
    // Every route a file token reaches. Each must refuse before touching the
    // unscoped admin methods.
    const routes: [string, (req: Request) => Promise<unknown>][] = [
      ["get", (req) => controller.get(req, "file-uuid-1")],
      [
        "getDownloadUrl",
        (req) => controller.getDownloadUrl(req, "file-uuid-1"),
      ],
      [
        "streamContent",
        (req) =>
          controller.streamContent(
            req,
            "file-uuid-1",
            undefined,
            {} as Response,
          ),
      ],
      [
        "streamThumbnail",
        (req) =>
          controller.streamThumbnail(
            req,
            "file-uuid-1",
            { width: 32 },
            {} as Response,
          ),
      ],
      [
        "update",
        (req) => controller.update(req, "file-uuid-1", { filename: "x.pdf" }),
      ],
      ["softDelete", (req) => controller.softDelete(req, "file-uuid-1")],
    ];

    it.each(routes)(
      "%s: 404s a token whose owner no longer owns the file",
      async (_, call) => {
        filesService.adminGet.mockResolvedValue(
          makeFile({ ownerUserId: "someone-else" }),
        );

        await expect(
          call(makeRequest(makeClaims({ permissions: ALL }))),
        ).rejects.toThrow(NotFoundException);
        expect(filesService.adminStreamDownload).not.toHaveBeenCalled();
        expect(filesService.adminStreamThumbnail).not.toHaveBeenCalled();
        expect(filesService.adminUpdate).not.toHaveBeenCalled();
        expect(filesService.adminSoftDelete).not.toHaveBeenCalled();
      },
    );

    it.each(routes)("%s: 404s a token that names no owner", async (_, call) => {
      await expect(
        call(makeRequest(makeClaims({ ownerUserId: null, permissions: ALL }))),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // --- streamThumbnail ---

  describe("streamThumbnail", () => {
    it("streams the requested size with the thumbnail headers", async () => {
      const { Readable, Writable } = await import("stream");
      filesService.adminStreamThumbnail.mockResolvedValue({
        stream: Readable.from([Buffer.from("webp")]),
        contentType: "image/webp",
      });
      const headers: Record<string, string> = {};
      const chunks: Buffer[] = [];
      const res = new Writable({
        write(chunk: Buffer, _enc, cb) {
          chunks.push(chunk);
          cb();
        },
      }) as unknown as Response;
      (
        res as unknown as { setHeader: (k: string, v: string) => void }
      ).setHeader = (k, v) => {
        headers[k] = v;
      };
      const done = new Promise((resolve) => res.on("finish", resolve));

      await controller.streamThumbnail(
        makeRequest(makeClaims()),
        "file-uuid-1",
        { width: 32, height: 32 },
        res,
      );
      await done;

      expect(filesService.adminStreamThumbnail).toHaveBeenCalledWith(
        "file-uuid-1",
        { width: 32, height: 32 },
      );
      expect(headers["Content-Type"]).toBe("image/webp");
      expect(Buffer.concat(chunks).toString()).toBe("webp");
    });

    it("404s a file type without thumbnails", async () => {
      filesService.adminStreamThumbnail.mockResolvedValue(null);
      await expect(
        controller.streamThumbnail(
          makeRequest(makeClaims()),
          "file-uuid-1",
          {},
          {} as Response,
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // --- get ---

  describe("get", () => {
    it("returns file metadata when token resourceId matches", async () => {
      const file = makeFile();
      filesService.adminGet.mockResolvedValue(file);

      const req = makeRequest(makeClaims());
      const result = await controller.get(req, "file-uuid-1");
      expect(result).toEqual(file);
      expect(filesService.adminGet).toHaveBeenCalledWith("file-uuid-1");
    });

    it("throws NotFoundException when token resourceId does not match", async () => {
      const req = makeRequest(makeClaims({ resourceId: "other-file" }));
      await expect(controller.get(req, "file-uuid-1")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("throws NotFoundException when token resourceType is folder, not file", async () => {
      const req = makeRequest(makeClaims({ resourceType: "folder" }));
      await expect(controller.get(req, "file-uuid-1")).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // --- update ---

  describe("update", () => {
    it("updates file when token has modify permission", async () => {
      const file = makeFile({ filename: "renamed.pdf" });
      filesService.adminUpdate.mockResolvedValue(file);

      const req = makeRequest(
        makeClaims({
          permissions: {
            read: true,
            write: false,
            delete: false,
            modify: true,
          },
        }),
      );
      const result = await controller.update(req, "file-uuid-1", {
        filename: "renamed.pdf",
      });
      expect(result).toEqual(file);
    });

    it.each([
      ["a folder", "folder-of-someone-else"],
      ["the root", null],
    ])(
      "refuses moving the file into %s, even with modify permission",
      async (_, folderId) => {
        const req = makeRequest(
          makeClaims({
            permissions: {
              read: true,
              write: true,
              delete: true,
              modify: true,
            },
          }),
        );

        await expect(
          controller.update(req, "file-uuid-1", { folderId }),
        ).rejects.toThrow(ForbiddenException);
        expect(filesService.adminUpdate).not.toHaveBeenCalled();
      },
    );

    it("throws ForbiddenException when token lacks modify permission", async () => {
      const req = makeRequest(makeClaims()); // default has modify: false
      await expect(
        controller.update(req, "file-uuid-1", { filename: "renamed.pdf" }),
      ).rejects.toThrow(ForbiddenException);
    });

    it("throws NotFoundException when resourceId does not match", async () => {
      const req = makeRequest(
        makeClaims({
          resourceId: "other-file",
          permissions: {
            read: true,
            write: false,
            delete: false,
            modify: true,
          },
        }),
      );
      await expect(
        controller.update(req, "file-uuid-1", { filename: "renamed.pdf" }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // --- softDelete ---

  describe("softDelete", () => {
    it("deletes file when token has delete permission", async () => {
      filesService.adminGet.mockResolvedValue(makeFile());
      filesService.adminSoftDelete.mockResolvedValue(undefined);

      const req = makeRequest(
        makeClaims({
          permissions: {
            read: true,
            write: false,
            delete: true,
            modify: false,
          },
        }),
      );
      await expect(
        controller.softDelete(req, "file-uuid-1"),
      ).resolves.toBeUndefined();
      expect(filesService.adminSoftDelete).toHaveBeenCalledWith("file-uuid-1");
    });

    it("throws ForbiddenException when token lacks delete permission", async () => {
      const req = makeRequest(makeClaims()); // default has delete: false
      await expect(controller.softDelete(req, "file-uuid-1")).rejects.toThrow(
        ForbiddenException,
      );
    });
  });
});
