import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { OutboxService } from "@nexusofconstructs/messaging";
import type { DeletionJob } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { THUMB_PREFIX } from "../files/thumbnail.service";
import {
  STORAGE_ADAPTER,
  type StorageAdapter,
} from "../storage/storage.interface";
import { ResourceOwnerClientService } from "../sharing/resource-owner-client.service";

/** Deletion jobs claimed per pass; two object keys each, up to 1,000 per `DeleteObjects` call. */
const BATCH_SIZE = 500;
/** Done deletion jobs and hard-deleted file rows are kept this long. */
export const PURGE_AFTER_DAYS = 30;
/** Rows removed per `DELETE` while purging, to keep each statement short. */
const PURGE_BATCH_SIZE = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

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

  private running = false;

  /**
   * Runs every hour. Processes every pending deletion job whose retention
   * window has passed, in batches until none is left: first the batch's
   * storage objects (each file's bytes and its cached `thumb/` thumbnail) go
   * in bulk `DeleteObjects` calls, then each job's database work. File jobs
   * hard-delete the file record, folder jobs the folder record.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async runHardDeletes(): Promise<void> {
    // A pass that takes longer than an hour must not overlap the next one.
    if (this.running) return;
    this.running = true;
    try {
      await this.hardDeleteDueJobs();
    } finally {
      this.running = false;
    }
  }

  private async hardDeleteDueJobs(): Promise<void> {
    this.logger.debug("Running retention hard-delete pass");
    const now = new Date();
    let afterId = 0;
    let processed = 0;

    // Keyset by id, so a job that fails in this pass isn't picked up again
    // until the next one.
    for (;;) {
      const jobs = await this.prisma.deletionJob.findMany({
        where: {
          status: "pending",
          hardDeleteAfter: { lte: now },
          id: { gt: afterId },
        },
        take: BATCH_SIZE,
        orderBy: { id: "asc" },
      });
      if (jobs.length === 0) break;
      afterId = jobs[jobs.length - 1]!.id;
      processed += jobs.length;
      await this.processBatch(jobs);
      if (jobs.length < BATCH_SIZE) break;
    }

    if (processed > 0) {
      this.logger.log(`Processed ${processed} deletion job(s)`);
    }
  }

  private async processBatch(jobs: DeletionJob[]): Promise<void> {
    const failedKeys = await this.deleteObjectsOf(jobs);

    for (const job of jobs) {
      try {
        if (job.resourceType === "file") {
          const keys = objectKeysOf(job);
          if (keys.length > 0 && failedKeys instanceof Error) throw failedKeys;
          const failed =
            failedKeys instanceof Error
              ? undefined
              : keys.find((key) => failedKeys.has(key));
          if (failed) throw new Error(`Could not delete object ${failed}`);
          await this.processFileDeletion(job.resourceId);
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

  /**
   * Deletes the storage objects of a batch's file jobs: the keys that could
   * not be deleted, or the error when storage couldn't be reached at all.
   */
  private async deleteObjectsOf(
    jobs: DeletionJob[],
  ): Promise<Set<string> | Error> {
    const keys = jobs.flatMap(objectKeysOf);
    if (keys.length === 0) return new Set();
    try {
      return new Set(await this.storage.deleteObjects(keys));
    } catch (err: unknown) {
      return err instanceof Error ? err : new Error(String(err));
    }
  }

  /**
   * Runs daily. Removes what only remained as a record of a deletion once
   * it is older than `PURGE_AFTER_DAYS`: done deletion jobs (by their due
   * date, which is within the hour of when they ran) and the rows of
   * hard-deleted files. Failed jobs stay for a look.
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeDeletionRecords(): Promise<void> {
    const cutoff = new Date(Date.now() - PURGE_AFTER_DAYS * DAY_MS);

    let jobs = 0;
    for (;;) {
      const batch = await this.prisma.deletionJob.findMany({
        where: { status: "done", hardDeleteAfter: { lt: cutoff } },
        select: { id: true },
        take: PURGE_BATCH_SIZE,
      });
      if (batch.length === 0) break;
      const { count } = await this.prisma.deletionJob.deleteMany({
        where: { id: { in: batch.map((j) => j.id) } },
      });
      jobs += count;
      if (batch.length < PURGE_BATCH_SIZE) break;
    }

    let files = 0;
    for (;;) {
      const batch = await this.prisma.file.findMany({
        where: { hardDeletedAt: { lt: cutoff } },
        select: { id: true },
        take: PURGE_BATCH_SIZE,
      });
      if (batch.length === 0) break;
      const { count } = await this.prisma.file.deleteMany({
        where: {
          id: { in: batch.map((f) => f.id) },
          hardDeletedAt: { lt: cutoff },
        },
      });
      files += count;
      if (batch.length < PURGE_BATCH_SIZE) break;
    }

    this.logger.log(
      `Purged ${jobs} done deletion job(s) and ${files} hard-deleted file row(s) older than ${PURGE_AFTER_DAYS} days`,
    );
  }

  private async processFileDeletion(fileId: string): Promise<void> {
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

/** The storage objects a deletion job removes: the bytes and their thumbnail. */
function objectKeysOf(job: DeletionJob): string[] {
  if (job.resourceType !== "file" || !job.objectKey || !job.storageBackend) {
    return [];
  }
  return [job.objectKey, THUMB_PREFIX + job.objectKey];
}
