import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type { OutboxService } from "@janikgeist/nexus-messaging";
import type { DeletionJob } from "@prisma/client";
import { ResourceOwnerClientService } from "../../src/sharing/resource-owner-client.service";
import { RetentionService } from "../../src/retention/retention.service";
import type { PrismaService } from "../../src/prisma/prisma.service";
import type { StorageAdapter } from "../../src/storage/storage.interface";

function job(overrides: Partial<DeletionJob>): DeletionJob {
  return {
    id: 1,
    resourceType: "file",
    resourceId: "file-1",
    objectKey: "objects/file-1",
    storageBackend: "minio",
    status: "pending",
    attempts: 0,
    lastError: null,
    hardDeleteAfter: new Date("2026-01-01"),
    ...overrides,
  } as DeletionJob;
}

describe("RetentionService", () => {
  let prisma: DeepMockProxy<PrismaService>;
  let storage: jest.Mocked<Pick<StorageAdapter, "deleteObject">>;
  let enqueueEvent: jest.Mock;
  let resourceOwners: { unregister: jest.Mock };
  let service: RetentionService;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    prisma.$transaction.mockImplementation(((fn: (tx: unknown) => unknown) =>
      fn(prisma)) as never);
    storage = { deleteObject: jest.fn().mockResolvedValue(undefined) };
    enqueueEvent = jest.fn().mockResolvedValue({});
    resourceOwners = { unregister: jest.fn().mockResolvedValue(undefined) };
    service = new RetentionService(
      prisma as unknown as PrismaService,
      storage as unknown as StorageAdapter,
      { enqueueEvent } as unknown as OutboxService,
      resourceOwners as unknown as ResourceOwnerClientService,
    );
  });

  it("hard-deletes a file and publishes files.file.deleted in the same transaction", async () => {
    prisma.deletionJob.findMany.mockResolvedValue([job({})]);
    prisma.file.findFirst.mockResolvedValue({
      ownerUserId: "owner-1",
    } as never);

    await service.runHardDeletes();

    expect(storage.deleteObject).toHaveBeenCalledWith({
      objectKey: "objects/file-1",
    });
    expect(prisma.file.update).toHaveBeenCalledWith({
      where: { id: "file-1" },
      data: { hardDeletedAt: expect.any(Date) },
    });
    expect(enqueueEvent).toHaveBeenCalledWith(
      "files.file.deleted",
      { fileId: "file-1", ownerUserId: "owner-1" },
      { tx: prisma },
    );
    expect(prisma.deletionJob.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { status: "done" },
    });
    expect(resourceOwners.unregister).toHaveBeenCalledWith("file", "file-1");
  });

  it("keeps the owner record of a file restored before its hard delete ran", async () => {
    prisma.deletionJob.findMany.mockResolvedValue([job({})]);
    prisma.file.findFirst.mockResolvedValue(null);

    await service.runHardDeletes();

    expect(resourceOwners.unregister).not.toHaveBeenCalled();
  });

  it("publishes nothing for a file that is no longer soft-deleted or already gone", async () => {
    prisma.deletionJob.findMany.mockResolvedValue([job({})]);
    prisma.file.findFirst.mockResolvedValue(null);

    await service.runHardDeletes();

    expect(prisma.file.update).not.toHaveBeenCalled();
    expect(enqueueEvent).not.toHaveBeenCalled();
    expect(prisma.deletionJob.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { status: "done" },
    });
  });

  it("deletes a folder and publishes files.folder.deleted", async () => {
    prisma.deletionJob.findMany.mockResolvedValue([
      job({ resourceType: "folder", resourceId: "folder-1", objectKey: null }),
    ]);
    prisma.folder.findFirst.mockResolvedValue({
      ownerUserId: "owner-1",
    } as never);

    await service.runHardDeletes();

    expect(prisma.folder.delete).toHaveBeenCalledWith({
      where: { id: "folder-1" },
    });
    expect(enqueueEvent).toHaveBeenCalledWith(
      "files.folder.deleted",
      { folderId: "folder-1", ownerUserId: "owner-1" },
      { tx: prisma },
    );
    expect(resourceOwners.unregister).toHaveBeenCalledWith(
      "folder",
      "folder-1",
    );
  });

  it("retries the job without publishing when the storage delete fails", async () => {
    prisma.deletionJob.findMany.mockResolvedValue([job({})]);
    storage.deleteObject.mockRejectedValue(new Error("minio down"));

    await service.runHardDeletes();

    expect(enqueueEvent).not.toHaveBeenCalled();
    expect(prisma.deletionJob.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: {
        attempts: { increment: 1 },
        lastError: "minio down",
        status: "pending",
      },
    });
  });
});
