import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import {
  EVENTS_EXCHANGE,
  MessageConsumers,
  PoisonMessageError,
} from "@nexusofconstructs/messaging";
import type { Prisma } from "@prisma/client";
import { chunks } from "../common/chunks";

/** Published by nexus-user after an admin deleted a user. */
export const USER_DELETED = "user.user.deleted";

export interface UserDeleted {
  /** The deleted user's Keycloak sub. */
  userId: string;
}

/**
 * Moves a deleted user's files and folders to the trash and schedules their
 * hard delete for the next retention pass. There is nobody left to restore
 * them, so the usual retention window does not apply; the retention pass then
 * removes the bytes and announces files.file.deleted / files.folder.deleted,
 * which clears shares and references elsewhere.
 */
@Injectable()
export class UserCleanupConsumer implements OnModuleInit {
  private readonly logger = new Logger(UserCleanupConsumer.name);

  constructor(private readonly consumers: MessageConsumers) {}

  async onModuleInit(): Promise<void> {
    await this.consumers.register<UserDeleted, Prisma.TransactionClient>({
      purpose: "user-cleanup",
      bindings: [{ exchange: EVENTS_EXCHANGE, routingKey: USER_DELETED }],
      validate: toUserDeleted,
      handle: async ({ data, tx }) => {
        const removed = await this.removeUser(tx, data.userId);
        this.logger.log(
          `user ${data.userId} deleted: scheduled ${removed.files} file(s), ${removed.folders} folder(s) for hard delete`,
        );
      },
    });
  }

  /**
   * Runs in the message's transaction, so the rows and the processed-message
   * record go together. Only rows not already in the trash are touched.
   */
  async removeUser(
    tx: Prisma.TransactionClient,
    userId: string,
    now: Date = new Date(),
  ): Promise<{ files: number; folders: number }> {
    const files = await tx.file.findMany({
      where: { ownerUserId: userId, deletedAt: null },
      select: { id: true, objectKey: true, storageBackend: true },
    });
    const folders = await tx.folder.findMany({
      where: { ownerUserId: userId, deletedAt: null },
      select: { id: true },
    });
    if (files.length === 0 && folders.length === 0)
      return { files: 0, folders: 0 };

    // Bounded statements however much the user had: IN lists and INSERTs
    // of at most WRITE_CHUNK_SIZE rows.
    for (const part of chunks(files)) {
      await tx.file.updateMany({
        where: { id: { in: part.map((f) => f.id) } },
        data: { deletedAt: now },
      });
      await tx.deletionJob.createMany({
        data: part.map((f) => ({
          resourceType: "file",
          resourceId: f.id,
          objectKey: f.objectKey,
          storageBackend: f.storageBackend,
          hardDeleteAfter: now,
        })),
      });
    }
    for (const part of chunks(folders)) {
      await tx.folder.updateMany({
        where: { id: { in: part.map((f) => f.id) } },
        data: { deletedAt: now },
      });
      await tx.deletionJob.createMany({
        data: part.map((f) => ({
          resourceType: "folder",
          resourceId: f.id,
          hardDeleteAfter: now,
        })),
      });
    }
    return { files: files.length, folders: folders.length };
  }
}

export function toUserDeleted(data: unknown): UserDeleted {
  const userId = (data as { userId?: unknown } | null)?.userId;
  if (typeof userId !== "string" || userId === "") {
    throw new PoisonMessageError("user.user.deleted without a userId");
  }
  return { userId };
}
