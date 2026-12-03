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
      // The recursive ancestor query finds folder-1 above folder-3.
      prisma.$queryRaw.mockResolvedValue([{ hit: 1 }]);

      await expect(
        service.assertNoCycle("folder-1", "folder-3"),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(prisma.folder.findFirst).not.toHaveBeenCalled();
    });

    it("does not throw when no cycle exists", async () => {
      prisma.$queryRaw.mockResolvedValue([]);

      await expect(
        service.assertNoCycle("folder-1", "folder-2"),
      ).resolves.toBeUndefined();
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });
  });

  describe("isDescendantOf", () => {
    it("is true for the folder itself without a query", async () => {
      await expect(service.isDescendantOf("a", "a")).resolves.toBe(true);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it("asks one recursive query, bounded to 20 levels", async () => {
      prisma.$queryRaw.mockResolvedValue([{ hit: 1 }]);
      await expect(service.isDescendantOf("child", "root")).resolves.toBe(true);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      const [sql, ...values] = prisma.$queryRaw.mock.calls[0]! as [
        TemplateStringsArray,
        ...unknown[],
      ];
      expect(sql.join("?")).toContain("WITH RECURSIVE");
      expect(values).toEqual(["child", 20, "root", "root"]);
    });
  });

  describe("recursive delete", () => {
    beforeEach(() => {
      prisma.$transaction.mockImplementation(((fn: (tx: unknown) => unknown) =>
        fn(prisma)) as never);
      prisma.folder.findFirst.mockResolvedValue(makeFolder());
    });

    it("collects the tree in one query, then writes it in a few statements", async () => {
      const tree = Array.from({ length: 10 }, (_, i) => ({ id: `d${i}` }));
      // The collect query, then the lock on the still-live folders.
      prisma.$queryRaw.mockResolvedValueOnce(tree).mockResolvedValueOnce(tree);
      prisma.file.findMany.mockResolvedValue([
        { id: "f1", objectKey: "k1", storageBackend: "minio" },
      ] as never);

      await service.softDelete("user-1", "folder-1", true);

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
      expect(prisma.folder.findMany).not.toHaveBeenCalled();
      expect(prisma.file.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.file.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.folder.updateMany).toHaveBeenCalledWith({
        where: { id: { in: Array.from({ length: 10 }, (_, i) => `d${i}`) } },
        data: { deletedAt: expect.any(Date) },
      });
      expect(prisma.deletionJob.createMany).toHaveBeenCalledTimes(2);
    });

    it("writes a large tree in chunks of at most 1,000 rows", async () => {
      const tree = Array.from({ length: 2_001 }, (_, i) => ({ id: `d${i}` }));
      prisma.$queryRaw
        .mockResolvedValueOnce(tree)
        .mockResolvedValueOnce(tree.slice(0, 1_000))
        .mockResolvedValueOnce(tree.slice(1_000, 2_000))
        .mockResolvedValueOnce(tree.slice(2_000));
      prisma.file.findMany.mockResolvedValue([]);
      prisma.folder.findMany.mockResolvedValue([{ id: "folder-1" }] as never);

      await service.bulkDelete("user-1", ["folder-1"]);

      expect(
        prisma.folder.updateMany.mock.calls.map(
          ([arg]) => (arg.where!.id as { in: string[] }).in.length,
        ),
      ).toEqual([1_000, 1_000, 1]);
      expect(prisma.file.updateMany).not.toHaveBeenCalled();
    });

    it("deletes several roots with one tree query", async () => {
      prisma.folder.findMany.mockResolvedValue([
        { id: "a" },
        { id: "b" },
      ] as never);
      prisma.$queryRaw
        .mockResolvedValueOnce([{ id: "a" }, { id: "b" }])
        .mockResolvedValueOnce([{ id: "a" }, { id: "b" }]);
      prisma.file.findMany.mockResolvedValue([]);

      await service.bulkDelete("user-1", ["a", "b"]);

      // One collect for both roots, one lock for the single chunk.
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it("skips folders a concurrent delete already trashed", async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ id: "a" }, { id: "b" }])
        .mockResolvedValueOnce([]);

      await service.softDelete("user-1", "folder-1", true);

      expect(prisma.file.findMany).not.toHaveBeenCalled();
      expect(prisma.folder.updateMany).not.toHaveBeenCalled();
      expect(prisma.deletionJob.createMany).not.toHaveBeenCalled();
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
