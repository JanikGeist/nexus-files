import { Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import archiver, { type Archiver } from "archiver";
import { Readable } from "stream";
import type { Response } from "express";
import { PrismaService } from "../prisma/prisma.service";
import {
  buildContentDisposition,
  setUntrustedContentHeaders,
} from "../common/download-headers";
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
    setUntrustedContentHeaders(res);

    // The client going away mid-zip: stop fetching, and release the one
    // storage stream that is open so its socket goes back to the SDK pool.
    const gone = new AbortController();
    let current: Readable | null = null;
    res.on("close", () => {
      if (res.writableFinished) return;
      gone.abort();
      current?.destroy();
      archive.abort();
    });
    archive.on("warning", (err: Error) =>
      this.logger.warn(`Zip warning (${rootFolderId}): ${String(err)}`),
    );
    // Errors are handled where each entry is awaited; this listener only
    // keeps one that surfaces between entries from being unhandled.
    archive.on("error", () => undefined);

    archive.pipe(res);

    try {
      // An explicit entry per subfolder, so empty ones survive: a zip
      // otherwise only knows the folders its files sit in.
      for (const dir of relPath.values()) {
        if (dir) await appendEntry(archive, Buffer.alloc(0), dir, gone.signal);
      }

      // One file at a time: archiver pipes every appended stream at once, so
      // appending them all up front would open one storage GET per file.
      const used = new Set<string>();
      for (const file of files) {
        if (gone.signal.aborted) return;
        const dir = file.folderId ? (relPath.get(file.folderId) ?? "") : "";
        const { stream } = await this.storage.download({
          objectKey: file.objectKey,
        });
        current = stream;
        if (gone.signal.aborted) {
          stream.destroy();
          return;
        }
        await appendEntry(
          archive,
          stream,
          uniqueEntryName(used, dir, zipSegment(file.filename)),
          gone.signal,
        );
        current = null;
      }

      await archive.finalize();
    } catch (err: unknown) {
      if (gone.signal.aborted) return;
      // Headers are long sent, so there is no error response left to give:
      // cutting the connection is what makes the client see a failed download
      // rather than a truncated zip that looks complete.
      this.logger.error(`Zip of folder ${rootFolderId} failed: ${String(err)}`);
      current?.destroy();
      archive.abort();
      // Without the error: destroy(err) would make the response emit "error",
      // which archiver's pipe re-throws when nothing listens. It is logged above.
      res.destroy();
    }
  }
}

/**
 * Appends one entry and waits until archiver has written it. A storage stream
 * that fails is not seen by archiver, which reads it through its own pipe, so
 * its error is caught here; otherwise it would be an uncaught exception.
 */
function appendEntry(
  archive: Archiver,
  source: Readable | Buffer,
  name: string,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (err?: unknown) => {
      archive.off("entry", onEntry);
      archive.off("error", done);
      signal.removeEventListener("abort", onAbort);
      if (source instanceof Readable) source.off("error", done);
      if (err) reject(err);
      else resolve();
    };
    const onEntry = () => done();
    const onAbort = () => done(new Error("Client went away"));
    archive.on("entry", onEntry);
    archive.on("error", done);
    signal.addEventListener("abort", onAbort);
    if (source instanceof Readable) source.on("error", done);
    archive.append(source, { name });
  });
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
