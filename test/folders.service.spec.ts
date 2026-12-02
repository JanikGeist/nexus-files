import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import type { DeepMockProxy } from "jest-mock-extended";
import { mockDeep } from "jest-mock-extended";
import { FoldersService } from "../src/folders/folders.service";
import type { PrismaService } from "../src/prisma/prisma.service";
import type { Folder } from "@prisma/client";
import type { ResourceOwnerClientService } from "../src/sharing/resource-owner-client.service";

function makeFolder(overrides: Partial<Folder> = {}): Folder {
  return {
    id: "folder-1",
    ownerUserId: "user-1",
    parentId: null,
    name: "My Folder",
    pathCache: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    ...overrides,
  };
}

describe("FoldersService", () => {
  let service: FoldersService;
  let prisma: DeepMockProxy<PrismaService>;
  let resourceOwners: DeepMockProxy<ResourceOwnerClientService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    resourceOwners = mockDeep<ResourceOwnerClientService>();
    service = new FoldersService(
      prisma as unknown as PrismaService,
      resourceOwners as unknown as ResourceOwnerClientService,
    );
  });

  describe("owner of record", () => {
    it("registers a created folder with nexus-sharing", async () => {
      prisma.folder.findFirst.mockResolvedValue(null);
      prisma.folder.create.mockResolvedValue(makeFolder({ id: "folder-9" }));

      await service.create("user-1", { name: "New" });

      expect(resourceOwners.register).toHaveBeenCalledWith(
        "folder",
        "folder-9",
        "user-1",
      );
    });

    it("registers a folder an admin creates for a user under that user", async () => {
      prisma.folder.findFirst.mockResolvedValue(null);
      prisma.folder.create.mockResolvedValue(
        makeFolder({ id: "folder-9", ownerUserId: "user-2" }),
      );

      await service.adminCreate("user-2", { name: "New" });

      expect(resourceOwners.register).toHaveBeenCalledWith(
        "folder",
        "folder-9",
        "user-2",
      );
    });
  });

  describe("get", () => {
    it("returns folder when owned by user", async () => {
      const folder = makeFolder();
      prisma.folder.findFirst.mockResolvedValue(folder);
      await expect(service.get("user-1", "folder-1")).resolves.toEqual(folder);
    });

    it("throws NotFoundException when folder does not exist", async () => {
      prisma.folder.findFirst.mockResolvedValue(null);
      await expect(service.get("user-1", "missing")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("looks the folder up as the caller's, so someone else's is a 404", async () => {
      prisma.folder.findFirst.mockResolvedValue(null);
      await expect(service.get("user-1", "folder-1")).rejects.toThrow(
        NotFoundException,
      );
      expect(prisma.folder.findFirst).toHaveBeenCalledWith({
        where: { id: "folder-1", ownerUserId: "user-1", deletedAt: null },
      });
    });
  });

  describe("assertNoCycle", () => {
    it("throws BadRequestException when folderId === newParentId", async () => {
      await expect(
        service.assertNoCycle("folder-1", "folder-1"),
      ).rejects.toThrow(BadRequestException);
    });

    it("throws BadRequestException when newParentId is a descendant", async () => {
      // folder-1 → folder-2 → folder-3 (trying to move folder-1 under folder-3)
      prisma.folder.findFirst
        .mockResolvedValueOnce({ parentId: "folder-2" } as Folder) // folder-3's parent
        .mockResolvedValueOnce({ parentId: "folder-1" } as Folder) // folder-2's parent (= target)
        .mockResolvedValueOnce({ parentId: null } as Folder);

      await expect(
        service.assertNoCycle("folder-1", "folder-3"),
      ).rejects.toThrow(BadRequestException);
    });

    it("does not throw when no cycle exists", async () => {
      // folder-2's parent is folder-root (unrelated to folder-1)
      prisma.folder.findFirst
        .mockResolvedValueOnce({ parentId: "folder-root" } as Folder)
        .mockResolvedValueOnce({ parentId: null } as Folder);

      await expect(
        service.assertNoCycle("folder-1", "folder-2"),
      ).resolves.toBeUndefined();
    });
  });

  describe("softDelete", () => {
    it("throws ConflictException when non-recursive delete on non-empty folder", async () => {
      prisma.folder.findFirst.mockResolvedValue(makeFolder());
      prisma.folder.count.mockResolvedValue(1);
      prisma.file.count.mockResolvedValue(0);

      await expect(
        service.softDelete("user-1", "folder-1", false),
      ).rejects.toThrow(ConflictException);
    });
  });
});
