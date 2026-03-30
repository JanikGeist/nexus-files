import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { STORAGE_ADAPTER, type StorageAdapter } from '../storage/storage.interface';

const BATCH_SIZE = 50;

@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
  ) {}

  /**
   * Runs every hour. Processes pending deletion jobs whose retention window has passed.
   * For file jobs: deletes the storage object, then hard-deletes the DB record.
   * For folder jobs: hard-deletes the DB record (no storage object to remove).
   */
  @Cron(CronExpression.EVERY_HOUR)
  async runHardDeletes(): Promise<void> {
    this.logger.debug('Running retention hard-delete pass');

    const jobs = await this.prisma.deletionJob.findMany({
      where: {
        status: 'pending',
        hardDeleteAfter: { lte: new Date() },
      },
      take: BATCH_SIZE,
      orderBy: { hardDeleteAfter: 'asc' },
    });

    if (jobs.length === 0) return;

    this.logger.log(`Processing ${jobs.length} deletion job(s)`);

    for (const job of jobs) {
      try {
        if (job.resourceType === 'file') {
          await this.processFileDeletion(job.resourceId, job.objectKey, job.storageBackend);
        } else {
          await this.processFolderDeletion(job.resourceId);
        }

        await this.prisma.deletionJob.update({
          where: { id: job.id },
          data: { status: 'done' },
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
            status: job.attempts + 1 >= 5 ? 'failed' : 'pending',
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
        const name = err instanceof Error ? err.constructor.name : '';
        if (name !== 'NoSuchKey' && name !== 'NotFound') throw err;
      }
    }

    await this.prisma.file.updateMany({
      where: { id: fileId, deletedAt: { not: null } },
      data: { hardDeletedAt: new Date() },
    });
  }

  private async processFolderDeletion(folderId: string): Promise<void> {
    // Only delete if still soft-deleted (guard against accidental re-use of IDs)
    await this.prisma.folder.deleteMany({
      where: { id: folderId, deletedAt: { not: null } },
    });
  }

  /**
   * Runs every hour alongside the hard-delete pass.
   * 1. Marks pending sessions whose TTL has passed as expired (they can no longer
   *    be completed — the presigned upload URL has already expired).
   * 2. Purges terminal sessions (completed / expired / rejected) that are older
   *    than one hour. One hour is well past any need to inspect them.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async purgeUploadSessions(): Promise<void> {
    const now = new Date();
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);

    const { count: expired } = await this.prisma.uploadSession.updateMany({
      where: { status: 'pending', expiresAt: { lt: now } },
      data: { status: 'expired' },
    });

    const { count: purged } = await this.prisma.uploadSession.deleteMany({
      where: {
        status: { in: ['completed', 'expired', 'rejected'] },
        updatedAt: { lt: oneHourAgo },
      },
    });

    if (expired > 0 || purged > 0) {
      this.logger.log(`Upload session cleanup: ${expired} expired, ${purged} purged`);
    }
  }
}
