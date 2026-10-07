import { ForbiddenException } from "@nestjs/common";
import type { Request } from "express";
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
    ownerUserId: null,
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
      adminUpdate: jest.fn(),
      adminSoftDelete: jest.fn(),
    } as unknown as jest.Mocked<FilesService>;

    batcher = {
      notify: jest.fn(),
    } as unknown as jest.Mocked<NotificationBatcherService>;

    controller = new SharedFilesController(filesService, batcher);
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

    it("throws ForbiddenException when token resourceId does not match", async () => {
      const req = makeRequest(makeClaims({ resourceId: "other-file" }));
      await expect(controller.get(req, "file-uuid-1")).rejects.toThrow(
        ForbiddenException,
      );
    });

    it("throws ForbiddenException when token resourceType is folder, not file", async () => {
      const req = makeRequest(makeClaims({ resourceType: "folder" }));
      await expect(controller.get(req, "file-uuid-1")).rejects.toThrow(
        ForbiddenException,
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

    it("throws ForbiddenException when token lacks modify permission", async () => {
      const req = makeRequest(makeClaims()); // default has modify: false
      await expect(
        controller.update(req, "file-uuid-1", { filename: "renamed.pdf" }),
      ).rejects.toThrow(ForbiddenException);
    });

    it("throws ForbiddenException when resourceId does not match", async () => {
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
      ).rejects.toThrow(ForbiddenException);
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
