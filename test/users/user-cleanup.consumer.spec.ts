import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type {
  ConsumerDefinition,
  MessageConsumers,
  ReceivedMessage,
} from "@janikgeist/nexus-messaging";
import { PoisonMessageError } from "@janikgeist/nexus-messaging";
import type { PrismaService } from "../../src/prisma/prisma.service";
import {
  UserCleanupConsumer,
  toUserDeleted,
  type UserDeleted,
} from "../../src/users/user-cleanup.consumer";

describe("UserCleanupConsumer", () => {
  let prisma: DeepMockProxy<PrismaService>;
  let definition: ConsumerDefinition<UserDeleted>;
  let consumer: UserCleanupConsumer;

  beforeEach(async () => {
    prisma = mockDeep<PrismaService>();
    prisma.$transaction.mockImplementation(((fn: (tx: unknown) => unknown) =>
      fn(prisma)) as never);
    const consumers = {
      register: jest.fn(async (d: ConsumerDefinition<UserDeleted>) => {
        definition = d;
      }),
    } as unknown as MessageConsumers;
    consumer = new UserCleanupConsumer(
      consumers,
      prisma as unknown as PrismaService,
    );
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
    prisma.file.findMany.mockResolvedValue([
      { id: "f1", objectKey: "k1", storageBackend: "minio" },
    ] as never);
    prisma.folder.findMany.mockResolvedValue([{ id: "d1" }] as never);

    await expect(consumer.removeUser("sub-1", now)).resolves.toEqual({
      files: 1,
      folders: 1,
    });

    expect(prisma.file.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { ownerUserId: "sub-1", deletedAt: null },
      }),
    );
    expect(prisma.file.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["f1"] } },
      data: { deletedAt: now },
    });
    expect(prisma.folder.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["d1"] } },
      data: { deletedAt: now },
    });
    expect(prisma.deletionJob.createMany).toHaveBeenCalledWith({
      data: [
        {
          resourceType: "file",
          resourceId: "f1",
          objectKey: "k1",
          storageBackend: "minio",
          hardDeleteAfter: now,
        },
        { resourceType: "folder", resourceId: "d1", hardDeleteAfter: now },
      ],
    });
  });

  it("does nothing for a user without files", async () => {
    prisma.file.findMany.mockResolvedValue([]);
    prisma.folder.findMany.mockResolvedValue([]);

    await definition.handle({
      data: { userId: "sub-1" },
    } as ReceivedMessage<UserDeleted>);

    expect(prisma.file.updateMany).not.toHaveBeenCalled();
    expect(prisma.deletionJob.createMany).not.toHaveBeenCalled();
  });

  it("parks an event without a userId", () => {
    expect(() => toUserDeleted({})).toThrow(PoisonMessageError);
  });
});
