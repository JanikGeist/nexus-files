import { Inject, Injectable, Logger } from "@nestjs/common";
import archiver from "archiver";
import { Readable } from "stream";
import type { Response } from "express";
import { PrismaService } from "../prisma/prisma.service";
import {
  STORAGE_ADAPTER,
  type StorageAdapter,
} from "../storage/storage.interface";

export interface FolderZipOptions {
  rootFolderId: string;
  folderName: string;
  /** User mode: restrict traversal to this owner. Admin mode: omit. */
  ownerUserId?: string;
}

/**
 * A Readable that defers the (eager) MinIO GET until archiver actually starts
 * reading this entry. Archiver processes appended entries one at a time, so
 * wrapping each file this way keeps only a single storage download open at a
 * time instead of opening one HTTP connection per file up front.
 */
class LazyObjectStream extends Readable {
  private started = false;
  private inner: Readable | null = null;

  constructor(
    private readonly storage: StorageAdapter,
    private readonly objectKey: string,
  ) {
    super();
  }

  _read(): void {
    if (!this.started) {
      this.started = true;
      this.storage
        .download({ objectKey: this.objectKey })
        .then(({ stream }) => {
          this.inner = stream;
          stream.on("data", (chunk) => {
            if (!this.push(chunk)) stream.pause();
          });
          stream.on("end", () => this.push(null));
          stream.on("error", (err) => this.destroy(err));
        })
        .catch((err: unknown) => this.destroy(err as Error));
    } else if (this.inner) {
      this.inner.resume();
    }
  }

  _destroy(err: Error | null, cb: (err: Error | null) => void): void {
    if (this.inner && !this.inner.destroyed) this.inner.destroy();
    cb(err);
  }
}

@Injectable()
export class FolderZipService {
  private readonly logger = new Logger(FolderZipService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
  ) {}

  /**
   * Streams a folder and all its descendants to `res` as a zip. Subfolder
   * structure is preserved via relative entry paths. The zip size is not known
   * up front, so the response is chunked (no Content-Length).
   */
  async streamFolderAsZip(
    res: Response,
    opts: FolderZipOptions,
  ): Promise<void> {
    const { rootFolderId, folderName, ownerUserId } = opts;
    const ownerFilter = ownerUserId ? { ownerUserId } : {};

    // Breadth-first walk of descendant folders, recording each folder's path
    // relative to the root (root itself maps to '').
    const relPath = new Map<string, string>([[rootFolderId, ""]]);
    const allFolderIds: string[] = [rootFolderId];
    const queue: string[] = [rootFolderId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const children = await this.prisma.folder.findMany({
        where: { parentId: current, deletedAt: null, ...ownerFilter },
        select: { id: true, name: true },
      });
      for (const child of children) {
        relPath.set(child.id, relPath.get(current)! + child.name + "/");
        allFolderIds.push(child.id);
        queue.push(child.id);
      }
    }

    const files = await this.prisma.file.findMany({
      where: {
        folderId: { in: allFolderIds },
        deletedAt: null,
        ...ownerFilter,
      },
      select: { filename: true, objectKey: true, folderId: true },
    });

    const archive = archiver("zip", { zlib: { level: 1 } });
    const encodedName = encodeURIComponent(folderName);
    res.status(200);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${encodedName}.zip"`,
    );
    res.setHeader("Cache-Control", "no-store");

    res.on("close", () => {
      if (!archive.destroyed) archive.destroy();
    });
    archive.on("warning", (err: Error) =>
      this.logger.warn(`Zip warning (${rootFolderId}): ${String(err)}`),
    );
    archive.on("error", (err: Error) => {
      this.logger.error(`Zip error (${rootFolderId}): ${String(err)}`);
      res.destroy(err);
    });

    archive.pipe(res);

    for (const file of files) {
      const dir = file.folderId ? (relPath.get(file.folderId) ?? "") : "";
      archive.append(new LazyObjectStream(this.storage, file.objectKey), {
        name: dir + file.filename,
      });
    }

    await archive.finalize();
  }
}
