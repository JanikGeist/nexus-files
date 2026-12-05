import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type {
  ConsumerDefinition,
  MessageConsumers,
  ReceivedMessage,
} from "@nexusofconstructs/messaging";
import { PoisonMessageError } from "@nexusofconstructs/messaging";
import type { Prisma } from "@prisma/client";
import {
  UserCleanupConsumer,
  toUserDeleted,
  type UserDeleted,
} from "../../src/users/user-cleanup.consumer";

describe("UserCleanupConsumer", () => {
  let tx: DeepMockProxy<Prisma.TransactionClient>;
  let definition: ConsumerDefinition<UserDeleted, Prisma.TransactionClient>;
  let consumer: UserCleanupConsumer;

  beforeEach(async () => {
    tx = mockDeep<Prisma.TransactionClient>();
    const consumers = {
      register: jest.fn(
        async (
          d: ConsumerDefinition<UserDeleted, Prisma.TransactionClient>,
        ) => {
          definition = d;
        },
      ),
    } as unknown as MessageConsumers;
    consumer = new UserCleanupConsumer(consumers);
    await consumer.onModuleInit();
  });

  it("consumes user.user.deleted on files.user-cleanup", () => {
    expect(definition.purpose).toBe("user-cleanup");
    expect(definition.bindings).toEqual([
      { exchange: "nexus.events", routingKey: "user.user.deleted" },
    ]);
  });

  it("trashes the user’s files and folders and schedules their hard delete now", async () => {
    const now = new Date("2026-10-01T10:00:00Z");
    tx.file.findMany.mockResolvedValue([
      { id: "f1", objectKey: "k1", storageBackend: "minio" },
    ] as never);
    tx.folder.findMany.mockResolvedValue([{ id: "d1" }] as never);

    await expect(consumer.removeUser(tx, "sub-1", now)).resolves.toEqual({
      files: 1,
      folders: 1,
    });

    expect(tx.file.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { ownerUserId: "sub-1", deletedAt: null },
      }),
    );
    expect(tx.file.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["f1"] } },
      data: { deletedAt: now },
    });
    expect(tx.folder.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["d1"] } },
      data: { deletedAt: now },
    });
    expect(tx.deletionJob.createMany).toHaveBeenCalledWith({
      data: [
        {
          resourceType: "file",
          resourceId: "f1",
          objectKey: "k1",
          storageBackend: "minio",
          hardDeleteAfter: now,
        },
      ],
    });
    expect(tx.deletionJob.createMany).toHaveBeenCalledWith({
      data: [
        { resourceType: "folder", resourceId: "d1", hardDeleteAfter: now },
      ],
    });
  });

  it("writes in chunks of at most 1,000 rows", async () => {
    tx.file.findMany.mockResolvedValue(
      Array.from({ length: 2_500 }, (_, i) => ({
        id: `f${i}`,
        objectKey: `k${i}`,
        storageBackend: "minio",
      })) as never,
    );
    tx.folder.findMany.mockResolvedValue(
      Array.from({ length: 1_001 }, (_, i) => ({ id: `d${i}` })) as never,
    );

    await expect(consumer.removeUser(tx, "sub-1")).resolves.toEqual({
      files: 2_500,
      folders: 1_001,
    });

    const sizes = (calls: { where?: unknown; data?: unknown }[][]) =>
      calls.map(([arg]) =>
        Array.isArray(arg!.data)
          ? arg!.data.length
          : (arg!.where as { id: { in: string[] } }).id.in.length,
      );
    expect(sizes(tx.file.updateMany.mock.calls as never)).toEqual([
      1_000, 1_000, 500,
    ]);
    expect(sizes(tx.folder.updateMany.mock.calls as never)).toEqual([1_000, 1]);
    expect(sizes(tx.deletionJob.createMany.mock.calls as never)).toEqual([
      1_000, 1_000, 500, 1_000, 1,
    ]);
  });

  it("does nothing for a user without files", async () => {
    tx.file.findMany.mockResolvedValue([]);
    tx.folder.findMany.mockResolvedValue([]);

    await definition.handle({
      data: { userId: "sub-1" },
      tx: tx as Prisma.TransactionClient,
    } as ReceivedMessage<UserDeleted, Prisma.TransactionClient>);

    expect(tx.file.updateMany).not.toHaveBeenCalled();
    expect(tx.deletionJob.createMany).not.toHaveBeenCalled();
  });

  it("parks an event without a userId", () => {
    expect(() => toUserDeleted({})).toThrow(PoisonMessageError);
  });
});
