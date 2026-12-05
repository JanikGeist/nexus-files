import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type { OutboxService } from "@nexusofconstructs/messaging";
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
  let storage: jest.Mocked<Pick<StorageAdapter, "deleteObjects">>;
  let enqueueEvent: jest.Mock;
  let resourceOwners: { unregister: jest.Mock };
  let service: RetentionService;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    prisma.$transaction.mockImplementation(((fn: (tx: unknown) => unknown) =>
      fn(prisma)) as never);
    storage = { deleteObjects: jest.fn().mockResolvedValue([]) };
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
    prisma.deletionJob.findMany.mockResolvedValueOnce([job({})]);
    prisma.file.findFirst.mockResolvedValue({
      ownerUserId: "owner-1",
    } as never);

    await service.runHardDeletes();

    expect(storage.deleteObjects).toHaveBeenCalledWith([
      "objects/file-1",
      "thumb/objects/file-1",
    ]);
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
    prisma.deletionJob.findMany.mockResolvedValueOnce([job({})]);
    prisma.file.findFirst.mockResolvedValue(null);

    await service.runHardDeletes();

    expect(resourceOwners.unregister).not.toHaveBeenCalled();
  });

  it("publishes nothing for a file that is no longer soft-deleted or already gone", async () => {
    prisma.deletionJob.findMany.mockResolvedValueOnce([job({})]);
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
    prisma.deletionJob.findMany.mockResolvedValueOnce([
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
    prisma.deletionJob.findMany.mockResolvedValueOnce([job({})]);
    storage.deleteObjects.mockRejectedValue(new Error("minio down"));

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

  it("retries only the job whose object could not be deleted", async () => {
    prisma.deletionJob.findMany.mockResolvedValueOnce([
      job({ id: 1, resourceId: "file-1", objectKey: "objects/file-1" }),
      job({ id: 2, resourceId: "file-2", objectKey: "objects/file-2" }),
    ]);
    prisma.file.findFirst.mockResolvedValue({
      ownerUserId: "owner-1",
    } as never);
    storage.deleteObjects.mockResolvedValue(["thumb/objects/file-1"]);

    await service.runHardDeletes();

    expect(storage.deleteObjects).toHaveBeenCalledTimes(1);
    expect(prisma.deletionJob.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: {
        attempts: { increment: 1 },
        lastError: "Could not delete object thumb/objects/file-1",
        status: "pending",
      },
    });
    expect(prisma.deletionJob.update).toHaveBeenCalledWith({
      where: { id: 2 },
      data: { status: "done" },
    });
  });

  it("keeps claiming batches until no due job is left, each job once", async () => {
    const full = Array.from({ length: 500 }, (_, i) =>
      job({ id: i + 1, resourceId: `file-${i + 1}`, objectKey: `o/${i + 1}` }),
    );
    prisma.deletionJob.findMany
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce([job({ id: 501, objectKey: "o/501" })]);
    prisma.file.findFirst.mockResolvedValue(null);

    await service.runHardDeletes();

    expect(prisma.deletionJob.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.deletionJob.findMany.mock.calls[1]![0]).toMatchObject({
      where: { id: { gt: 500 } },
    });
    expect(storage.deleteObjects).toHaveBeenCalledTimes(2);
    expect(storage.deleteObjects.mock.calls[0]![0]).toHaveLength(1000);
  });

  it("purges done jobs and hard-deleted file rows past 30 days", async () => {
    prisma.deletionJob.findMany.mockResolvedValueOnce([{ id: 7 }] as never);
    prisma.deletionJob.deleteMany.mockResolvedValue({ count: 1 });
    prisma.file.findMany.mockResolvedValueOnce([{ id: "file-9" }] as never);
    prisma.file.deleteMany.mockResolvedValue({ count: 1 });

    await service.purgeDeletionRecords();
    // After the call: the cutoff is computed during it, so a clock read before
    // could be a millisecond behind it.
    const after = Date.now();

    const jobWhere = prisma.deletionJob.findMany.mock.calls[0]![0]!.where as {
      status: string;
      hardDeleteAfter: { lt: Date };
    };
    expect(jobWhere.status).toBe("done");
    const cutoff = jobWhere.hardDeleteAfter.lt.getTime();
    expect(after - cutoff).toBeGreaterThanOrEqual(30 * 24 * 3600 * 1000);
    expect(after - cutoff).toBeLessThan(30 * 24 * 3600 * 1000 + 5000);
    expect(prisma.deletionJob.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: [7] } },
    });
    expect(prisma.file.deleteMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["file-9"] },
        hardDeletedAt: { lt: new Date(cutoff) },
      },
    });
  });
});
