import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { OutboxService } from "@janikgeist/nexus-messaging";
import { PrismaService } from "../prisma/prisma.service";
import {
  STORAGE_ADAPTER,
  type StorageAdapter,
} from "../storage/storage.interface";
import { ResourceOwnerClientService } from "../sharing/resource-owner-client.service";

const BATCH_SIZE = 50;

/** Published once a file's bytes are gone for good. */
export const FILE_DELETED = "files.file.deleted";
/** Published once a folder record is gone for good. */
export const FOLDER_DELETED = "files.folder.deleted";

export interface FileDeletedData {
  fileId: string;
  ownerUserId: string;
}

export interface FolderDeletedData {
  folderId: string;
  ownerUserId: string;
}

@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
    private readonly outbox: OutboxService,
    private readonly resourceOwners: ResourceOwnerClientService,
  ) {}

  /**
   * Runs every hour. Processes pending deletion jobs whose retention window has passed.
   * For file jobs: deletes the storage object, then hard-deletes the DB record.
   * For folder jobs: hard-deletes the DB record (no storage object to remove).
   */
  @Cron(CronExpression.EVERY_HOUR)
  async runHardDeletes(): Promise<void> {
    this.logger.debug("Running retention hard-delete pass");

    const jobs = await this.prisma.deletionJob.findMany({
      where: {
        status: "pending",
        hardDeleteAfter: { lte: new Date() },
      },
      take: BATCH_SIZE,
      orderBy: { hardDeleteAfter: "asc" },
    });

    if (jobs.length === 0) return;

    this.logger.log(`Processing ${jobs.length} deletion job(s)`);

    for (const job of jobs) {
      try {
        if (job.resourceType === "file") {
          await this.processFileDeletion(
            job.resourceId,
            job.objectKey,
            job.storageBackend,
          );
        } else {
          await this.processFolderDeletion(job.resourceId);
        }

        await this.prisma.deletionJob.update({
          where: { id: job.id },
          data: { status: "done" },
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `Deletion job ${job.id} failed (attempt ${job.attempts + 1}): ${message}`,
        );
        await this.prisma.deletionJob.update({
          where: { id: job.id },
          data: {
            attempts: { increment: 1 },
            lastError: message,
            status: job.attempts + 1 >= 5 ? "failed" : "pending",
          },
        });
      }
    }
  }

  private async processFileDeletion(
    fileId: string,
    objectKey: string | null,
    storageBackend: string | null,
  ): Promise<void> {
    if (objectKey && storageBackend) {
      try {
        await this.storage.deleteObject({ objectKey });
      } catch (err: unknown) {
        // Object already gone is acceptable
        const name = err instanceof Error ? err.constructor.name : "";
        if (name !== "NoSuchKey" && name !== "NotFound") throw err;
      }
    }

    // The event is written with the hard delete, so services holding a
    // reference (shares, attachments) hear about it exactly when it happens.
    const deleted = await this.prisma.$transaction(async (tx) => {
      const file = await tx.file.findFirst({
        where: { id: fileId, deletedAt: { not: null }, hardDeletedAt: null },
        select: { ownerUserId: true },
      });
      if (!file) return false;
      await tx.file.update({
        where: { id: fileId },
        data: { hardDeletedAt: new Date() },
      });
      const data: FileDeletedData = { fileId, ownerUserId: file.ownerUserId };
      await this.outbox.enqueueEvent(FILE_DELETED, data, { tx });
      return true;
    });

    // The bytes are gone, so the ownership record should be too — otherwise
    // nexus-sharing keeps vouching for a resource that no longer exists. A file
    // restored in the meantime keeps its record, or it couldn't be shared again.
    if (deleted) await this.resourceOwners.unregister("file", fileId);
  }

  private async processFolderDeletion(folderId: string): Promise<void> {
    // Only delete if still soft-deleted (guard against accidental re-use of IDs)
    const deleted = await this.prisma.$transaction(async (tx) => {
      const folder = await tx.folder.findFirst({
        where: { id: folderId, deletedAt: { not: null } },
        select: { ownerUserId: true },
      });
      if (!folder) return false;
      await tx.folder.delete({ where: { id: folderId } });
      const data: FolderDeletedData = {
        folderId,
        ownerUserId: folder.ownerUserId,
      };
      await this.outbox.enqueueEvent(FOLDER_DELETED, data, { tx });
      return true;
    });

    if (deleted) await this.resourceOwners.unregister("folder", folderId);
  }
}
