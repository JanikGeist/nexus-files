import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Request, Response } from "express";
import type { ShareAccessClaims } from "../src/authz/share-access.guard";
import { SharedFoldersController } from "../src/folders/shared-folders.controller";
import type { FoldersService } from "../src/folders/folders.service";
import type { FilesService } from "../src/files/files.service";
import type { NotificationBatcherService } from "../src/notifications/notification-batcher.service";
import type { Folder, File } from "@prisma/client";

function makeFolder(overrides: Partial<Folder> = {}): Folder {
  return {
    id: "folder-uuid-1",
    ownerUserId: "owner-1",
    parentId: null,
    name: "Shared Folder",
    pathCache: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    ...overrides,
  };
}

function makeFile(overrides: Partial<File> = {}): File {
  return {
    id: "file-uuid-1",
    ownerUserId: "owner-1",
    folderId: "folder-uuid-1",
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
    resourceId: "folder-uuid-1",
    resourceType: "folder",
    permissions: { read: true, write: false, delete: false, modify: false },
    actorUserId: null,
    actorUsername: null,
    // The owner of record nexus-sharing put in the token; owns makeFolder().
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

describe("SharedFoldersController", () => {
  let controller: SharedFoldersController;
  let foldersService: jest.Mocked<FoldersService>;
  let filesService: jest.Mocked<FilesService>;
  let batcher: jest.Mocked<NotificationBatcherService>;

  beforeEach(() => {
    foldersService = {
      adminGet: jest.fn(),
      adminListChildren: jest.fn(),
      adminUpdate: jest.fn(),
      adminSoftDelete: jest.fn(),
      isDescendantOf: jest.fn(),
    } as unknown as jest.Mocked<FoldersService>;

    filesService = {
      adminGet: jest.fn(),
      adminListByFolderId: jest.fn(),
      adminStreamDownload: jest.fn(),
    } as unknown as jest.Mocked<FilesService>;

    const uploadsService = { upload: jest.fn() } as unknown as jest.Mocked<
      import("../src/files/upload.service").UploadService
    >;
    batcher = {
      notify: jest.fn(),
    } as unknown as jest.Mocked<NotificationBatcherService>;
    // The shared folder itself, owned by the token's owner of record.
    foldersService.adminGet.mockResolvedValue(makeFolder());
    controller = new SharedFoldersController(
      foldersService,
      filesService,
      uploadsService,
      batcher,
    );
  });

  describe("owner of record (TKT-116)", () => {
    const ALL = { read: true, write: true, delete: true, modify: true };
    const F = "folder-uuid-1";
    const FILE = "file-uuid-1";
    const res = {} as Response;
    // Every route a folder token reaches that works on a file in the tree.
    const fileRoutes: [string, (req: Request) => Promise<unknown>][] = [
      ["getFile", (req) => controller.getFile(req, F, FILE)],
      [
        "getFileDownloadUrl",
        (req) => controller.getFileDownloadUrl(req, F, FILE),
      ],
      [
        "streamFileContent",
        (req) => controller.streamFileContent(req, F, FILE, undefined, res),
      ],
      [
        "streamFileThumbnail",
        (req) => controller.streamFileThumbnail(req, F, FILE, {}, res),
      ],
      [
        "updateFile",
        (req) => controller.updateFile(req, F, FILE, { filename: "x.pdf" }),
      ],
      ["deleteFile", (req) => controller.deleteFile(req, F, FILE)],
    ];
    // ...and every route at all, all of which first check the shared folder.
    const allRoutes: [string, (req: Request) => Promise<unknown>][] = [
      ["get", (req) => controller.get(req, F)],
      ["listChildren", (req) => controller.listChildren(req, F, {})],
      ["update", (req) => controller.update(req, F, { name: "x" })],
      ["softDelete", (req) => controller.softDelete(req, F)],
      ["listFiles", (req) => controller.listFiles(req, F)],
      [
        "uploadFile",
        (req) =>
          controller.uploadFile(req, F, "x.pdf", "10", "application/pdf", "10"),
      ],
      ...fileRoutes,
    ];

    it.each(allRoutes)(
      "%s: 404s a token whose owner no longer owns the shared folder",
      async (_, call) => {
        foldersService.adminGet.mockResolvedValue(
          makeFolder({ ownerUserId: "someone-else" }),
        );
        filesService.adminGet.mockResolvedValue(makeFile());

        await expect(
          call(makeRequest(makeClaims({ permissions: ALL }))),
        ).rejects.toThrow(NotFoundException);
      },
    );

    it.each(fileRoutes)(
      "%s: 404s a file inside the tree that belongs to someone else",
      async (_, call) => {
        filesService.adminGet.mockResolvedValue(
          makeFile({ folderId: F, ownerUserId: "someone-else" }),
        );

        await expect(
          call(makeRequest(makeClaims({ permissions: ALL }))),
        ).rejects.toThrow(NotFoundException);
        expect(filesService.adminStreamDownload).not.toHaveBeenCalled();
      },
    );
  });

  // --- get ---

  describe("get", () => {
    it("returns folder when token resourceId matches exactly", async () => {
      const folder = makeFolder();
      foldersService.adminGet.mockResolvedValue(folder);

      const req = makeRequest(makeClaims());
      const result = await controller.get(req, "folder-uuid-1");
      expect(result).toEqual(folder);
    });

    it("throws NotFoundException when token resourceId does not match and is not a descendant", async () => {
      foldersService.isDescendantOf.mockResolvedValue(false);
      const req = makeRequest(makeClaims({ resourceId: "other-folder" }));
      await expect(controller.get(req, "folder-uuid-1")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("allows access when requested folder is a descendant of token root", async () => {
      const subfolder = makeFolder({
        id: "sub-folder-1",
        parentId: "folder-uuid-1",
      });
      foldersService.isDescendantOf.mockResolvedValue(true);
      foldersService.adminGet.mockResolvedValue(subfolder);

      const req = makeRequest(makeClaims());
      const result = await controller.get(req, "sub-folder-1");
      expect(result).toEqual(subfolder);
      expect(foldersService.isDescendantOf).toHaveBeenCalledWith(
        "sub-folder-1",
        "folder-uuid-1",
      );
    });

    it("throws NotFoundException when token resourceType is file, not folder", async () => {
      const req = makeRequest(makeClaims({ resourceType: "file" }));
      await expect(controller.get(req, "folder-uuid-1")).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // --- listChildren ---

  describe("listChildren", () => {
    it("returns children when token matches and has read permission", async () => {
      foldersService.adminListChildren.mockResolvedValue({
        items: [],
        nextCursor: null,
      });

      const req = makeRequest(makeClaims());
      const result = await controller.listChildren(req, "folder-uuid-1", {});
      expect(foldersService.adminListChildren).toHaveBeenCalledWith(
        "folder-uuid-1",
        undefined,
        50,
      );
      expect(result).toEqual({ items: [], nextCursor: null });
    });

    it("throws NotFoundException when resourceId does not match and is not a descendant", async () => {
      foldersService.isDescendantOf.mockResolvedValue(false);
      const req = makeRequest(makeClaims({ resourceId: "other-folder" }));
      await expect(
        controller.listChildren(req, "folder-uuid-1", {}),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // --- update ---

  describe("update", () => {
    it("updates folder when token has modify permission", async () => {
      const folder = makeFolder({ name: "Renamed" });
      foldersService.adminUpdate.mockResolvedValue(folder);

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
      const result = await controller.update(req, "folder-uuid-1", {
        name: "Renamed",
      });
      expect(result).toEqual(folder);
    });

    it("throws ForbiddenException when token lacks modify permission", async () => {
      const req = makeRequest(makeClaims()); // default modify: false
      await expect(
        controller.update(req, "folder-uuid-1", { name: "Renamed" }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // --- softDelete ---

  describe("softDelete", () => {
    it("deletes folder when token has delete permission", async () => {
      foldersService.adminGet.mockResolvedValue(makeFolder());
      foldersService.adminSoftDelete.mockResolvedValue(undefined);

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
        controller.softDelete(req, "folder-uuid-1"),
      ).resolves.toBeUndefined();
      expect(foldersService.adminSoftDelete).toHaveBeenCalledWith(
        "folder-uuid-1",
        false,
      );
    });

    it("throws ForbiddenException when token lacks delete permission", async () => {
      const req = makeRequest(makeClaims()); // default delete: false
      await expect(controller.softDelete(req, "folder-uuid-1")).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  // --- listFiles ---

  describe("listFiles", () => {
    it("returns files when token matches folder", async () => {
      const file = makeFile();
      filesService.adminListByFolderId.mockResolvedValue({
        items: [file],
        nextCursor: null,
      });

      const req = makeRequest(makeClaims());
      const result = await controller.listFiles(req, "folder-uuid-1");
      expect(filesService.adminListByFolderId).toHaveBeenCalledWith(
        "folder-uuid-1",
        undefined,
        50,
        undefined,
      );
      expect(result).toEqual({ items: [file], nextCursor: null });
    });

    it("throws NotFoundException when folder is not in shared tree", async () => {
      foldersService.isDescendantOf.mockResolvedValue(false);
      const req = makeRequest(makeClaims({ resourceId: "other-folder" }));
      await expect(controller.listFiles(req, "folder-uuid-1")).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // --- getFile ---

  describe("getFile", () => {
    it("returns file metadata when file is in the shared folder", async () => {
      const file = makeFile({ folderId: "folder-uuid-1" });
      filesService.adminGet.mockResolvedValue(file);

      const req = makeRequest(makeClaims());
      const result = await controller.getFile(
        req,
        "folder-uuid-1",
        "file-uuid-1",
      );
      expect(result).toEqual(file);
    });

    it("throws NotFoundException when file is in a different folder", async () => {
      const file = makeFile({ folderId: "some-other-folder" });
      filesService.adminGet.mockResolvedValue(file);
      foldersService.isDescendantOf.mockResolvedValue(false);

      const req = makeRequest(makeClaims());
      await expect(
        controller.getFile(req, "folder-uuid-1", "file-uuid-1"),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
