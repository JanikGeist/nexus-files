import { Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import archiver from "archiver";
import { Readable } from "stream";
import type { Response } from "express";
import { PrismaService } from "../prisma/prisma.service";
import { buildContentDisposition } from "../common/download-headers";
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
   * The caller's own folder as a zip. Someone else's folder, or one in the
   * trash, is a 404 — looked up with the owner in the query rather than
   * FoldersService.get, which answers 403 and so confirms the id exists.
   */
  async streamOwnedFolder(
    res: Response,
    ownerUserId: string,
    folderId: string,
  ): Promise<void> {
    const folder = await this.prisma.folder.findFirst({
      where: { id: folderId, ownerUserId, deletedAt: null },
      select: { name: true },
    });
    if (!folder) throw new NotFoundException("Folder not found");
    await this.streamFolderAsZip(res, {
      rootFolderId: folderId,
      folderName: folder.name,
      ownerUserId,
    });
  }

  /** Admin: any user's folder, still limited to that folder's owner's content. */
  async streamAnyFolder(res: Response, folderId: string): Promise<void> {
    const folder = await this.prisma.folder.findFirst({
      where: { id: folderId, deletedAt: null },
      select: { name: true, ownerUserId: true },
    });
    if (!folder) throw new NotFoundException("Folder not found");
    await this.streamFolderAsZip(res, {
      rootFolderId: folderId,
      folderName: folder.name,
      ownerUserId: folder.ownerUserId,
    });
  }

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
        relPath.set(
          child.id,
          relPath.get(current)! + zipSegment(child.name) + "/",
        );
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
    res.status(200);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      buildContentDisposition(`${folderName}.zip`, "attachment"),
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

    // An explicit entry per subfolder, so empty ones survive: a zip otherwise
    // only knows the folders its files sit in.
    for (const dir of relPath.values()) {
      if (dir) archive.append(Buffer.alloc(0), { name: dir });
    }

    const used = new Set<string>();
    for (const file of files) {
      const dir = file.folderId ? (relPath.get(file.folderId) ?? "") : "";
      archive.append(new LazyObjectStream(this.storage, file.objectKey), {
        name: uniqueEntryName(used, dir, zipSegment(file.filename)),
      });
    }

    await archive.finalize();
  }
}

/**
 * One path segment of a zip entry. File and folder names are free text, so a
 * name like "../x" or "a/b" would otherwise write outside the extraction
 * directory in some unzip tools, or invent folders that don't exist.
 */
export function zipSegment(name: string): string {
  const flat = name.replace(/[/\\]/g, "_").trim();
  return flat === "" || flat === "." || flat === ".." ? "_" : flat;
}

/**
 * Two files may share a name in one folder (the trash, a rename), and some
 * unzip tools silently overwrite duplicates. Later ones get " (2)", " (3)"...
 * before the extension.
 */
function uniqueEntryName(used: Set<string>, dir: string, name: string): string {
  let candidate = dir + name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] =
    dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 2; used.has(candidate.toLowerCase()); n += 1) {
    candidate = `${dir}${stem} (${n})${ext}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}
