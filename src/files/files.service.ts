import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { File } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import {
  STORAGE_ADAPTER,
  type StorageAdapter,
  type DownloadResult,
} from "../storage/storage.interface";
import type { UpdateFileDto } from "./dto/update-file.dto";
import type { ListFilesQueryDto } from "./dto/list-files-query.dto";
import {
  ThumbnailService,
  type ThumbnailRequest,
  type ThumbnailResult,
} from "./thumbnail.service";
import { buildFileTypeWhere } from "./file-type-filter";

const RETENTION_DAYS = parseInt(process.env["RETENTION_DAYS"] ?? "30", 10);

export interface FilePage {
  items: File[];
  nextCursor: string | null;
}

export interface DownloadStream extends DownloadResult {
  filename: string;
}

@Injectable()
export class FilesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
    private readonly thumbnails: ThumbnailService,
  ) {}

  async streamThumbnail(
    ownerUserId: string,
    id: string,
    size?: ThumbnailRequest,
  ): Promise<ThumbnailResult | null> {
    const file = await this.getOwnedFile(ownerUserId, id);
    return this.thumbnails.getThumbnail(file.objectKey, file.contentType, size);
  }

  async adminStreamThumbnail(
    id: string,
    size?: ThumbnailRequest,
  ): Promise<ThumbnailResult | null> {
    const file = await this.adminGet(id);
    return this.thumbnails.getThumbnail(file.objectKey, file.contentType, size);
  }

  async get(ownerUserId: string, id: string): Promise<File> {
    return this.getOwnedFile(ownerUserId, id);
  }

  getDownloadUrl(
    ownerUserId: string,
    id: string,
  ): Promise<{ downloadUrl: string }> {
    return this.getOwnedFile(ownerUserId, id).then(() => ({
      downloadUrl: `/api/files/files/${id}/content`,
    }));
  }

  async streamDownload(
    ownerUserId: string,
    id: string,
    range?: string,
  ): Promise<DownloadStream> {
    const file = await this.getOwnedFile(ownerUserId, id);
    const result = await this.storage.download({
      objectKey: file.objectKey,
      range,
    });
    return { ...result, filename: file.filename };
  }

  async update(
    ownerUserId: string,
    id: string,
    dto: UpdateFileDto,
  ): Promise<File> {
    const file = await this.getOwnedFile(ownerUserId, id);

    if (dto.folderId !== undefined && dto.folderId !== null) {
      await this.assertFolderOwnership(ownerUserId, dto.folderId);
    }

    return this.prisma.file.update({
      where: { id: file.id },
      data: {
        ...(dto.filename !== undefined
          ? { filename: dto.filename.trim() }
          : {}),
        ...(dto.folderId !== undefined
          ? { folderId: dto.folderId ?? null }
          : {}),
      },
    });
  }

  async softDelete(ownerUserId: string, id: string): Promise<void> {
    const file = await this.getOwnedFile(ownerUserId, id);
    await this.scheduleDeletion(file);
  }

  async listByFolder(
    ownerUserId: string,
    query: ListFilesQueryDto,
  ): Promise<FilePage> {
    const items = await this.prisma.file.findMany({
      where: {
        ownerUserId,
        folderId: query.folderId ?? null,
        deletedAt: null,
        ...buildFileTypeWhere(query.type),
      },
      take: (query.limit ?? 50) + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      orderBy: { filename: "asc" },
    });

    const limit = query.limit ?? 50;
    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const lastItem = page[page.length - 1];
    const nextCursor = hasMore && lastItem ? lastItem.id : null;

    return { items: page, nextCursor };
  }

  // --- Bulk operations ---

  async bulkDelete(ownerUserId: string, ids: string[]): Promise<void> {
    const files = await this.prisma.file.findMany({
      where: { id: { in: ids }, ownerUserId, deletedAt: null },
      select: { id: true, objectKey: true, storageBackend: true },
    });
    if (files.length !== ids.length) {
      throw new NotFoundException("One or more files not found");
    }

    const now = new Date();
    const hardDeleteAfter = new Date(
      Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );

    await this.prisma.$transaction([
      this.prisma.file.updateMany({
        where: { id: { in: ids } },
        data: { deletedAt: now },
      }),
      this.prisma.deletionJob.createMany({
        data: files.map((f) => ({
          resourceType: "file",
          resourceId: f.id,
          objectKey: f.objectKey,
          storageBackend: f.storageBackend,
          hardDeleteAfter,
        })),
      }),
    ]);
  }

  async bulkMove(
    ownerUserId: string,
    ids: string[],
    folderId: string | null,
  ): Promise<void> {
    const files = await this.prisma.file.findMany({
      where: { id: { in: ids }, ownerUserId, deletedAt: null },
      select: { id: true },
    });
    if (files.length !== ids.length) {
      throw new NotFoundException("One or more files not found");
    }

    if (folderId !== null) {
      await this.assertFolderOwnership(ownerUserId, folderId);
    }

    await this.prisma.file.updateMany({
      where: { id: { in: ids } },
      data: { folderId },
    });
  }

  // --- Admin operations ---

  async adminGet(id: string): Promise<File> {
    const file = await this.prisma.file.findFirst({
      where: { id, deletedAt: null },
    });
    if (!file) throw new NotFoundException("File not found");
    return file;
  }

  adminGetDownloadUrl(id: string): Promise<{ downloadUrl: string }> {
    return this.adminGet(id).then(() => ({
      downloadUrl: `/api/files/admin/files/${id}/content`,
    }));
  }

  async adminStreamDownload(
    id: string,
    range?: string,
  ): Promise<DownloadStream> {
    const file = await this.adminGet(id);
    const result = await this.storage.download({
      objectKey: file.objectKey,
      range,
    });
    return { ...result, filename: file.filename };
  }

  async adminUpdate(id: string, dto: UpdateFileDto): Promise<File> {
    const file = await this.adminGet(id);
    return this.prisma.file.update({
      where: { id: file.id },
      data: {
        ...(dto.filename !== undefined
          ? { filename: dto.filename.trim() }
          : {}),
        ...(dto.folderId !== undefined
          ? { folderId: dto.folderId ?? null }
          : {}),
      },
    });
  }

  async adminSoftDelete(id: string): Promise<void> {
    const file = await this.adminGet(id);
    await this.scheduleDeletion(file);
  }

  async adminListByFolderId(
    folderId: string | null,
    cursor: string | undefined,
    limit: number,
    fileType?: string,
  ): Promise<FilePage> {
    const items = await this.prisma.file.findMany({
      where: {
        folderId: folderId ?? null,
        deletedAt: null,
        ...buildFileTypeWhere(fileType),
      },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { filename: "asc" },
    });
    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const lastItem = page[page.length - 1];
    const nextCursor = hasMore && lastItem ? lastItem.id : null;
    return { items: page, nextCursor };
  }

  async adminListByUser(
    ownerUserId: string,
    query: ListFilesQueryDto,
  ): Promise<FilePage> {
    const items = await this.prisma.file.findMany({
      where: {
        ownerUserId,
        folderId: query.folderId ?? null,
        deletedAt: null,
        ...buildFileTypeWhere(query.type),
      },
      take: (query.limit ?? 50) + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      orderBy: { filename: "asc" },
    });

    const limit = query.limit ?? 50;
    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const lastItem = page[page.length - 1];
    const nextCursor = hasMore && lastItem ? lastItem.id : null;

    return { items: page, nextCursor };
  }

  async internalGet(id: string): Promise<File> {
    const file = await this.prisma.file.findFirst({
      where: { id, deletedAt: null },
    });
    if (!file) throw new NotFoundException("File not found");
    return file;
  }

  /** Thumbnail for any live file, for service-to-service callers (no owner check). */
  async internalThumbnail(
    id: string,
    size?: ThumbnailRequest,
  ): Promise<ThumbnailResult | null> {
    const file = await this.internalGet(id);
    return this.thumbnails.getThumbnail(file.objectKey, file.contentType, size);
  }

  async internalStream(
    id: string,
  ): Promise<DownloadResult & { filename: string }> {
    const file = await this.internalGet(id);
    const result = await this.storage.download({ objectKey: file.objectKey });
    return { ...result, filename: file.filename };
  }

  // --- Internal helpers ---

  /** Someone else's file is a 404, so file ids can't be probed. */
  async getOwnedFile(ownerUserId: string, id: string): Promise<File> {
    const file = await this.prisma.file.findFirst({
      where: { id, ownerUserId, deletedAt: null },
    });
    if (!file) throw new NotFoundException("File not found");
    return file;
  }

  private async assertFolderOwnership(
    ownerUserId: string,
    folderId: string,
  ): Promise<void> {
    const folder = await this.prisma.folder.findFirst({
      where: { id: folderId, ownerUserId, deletedAt: null },
    });
    if (!folder) throw new NotFoundException("Folder not found");
  }

  private async scheduleDeletion(file: File): Promise<void> {
    const hardDeleteAfter = new Date(
      Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
    await this.prisma.$transaction([
      this.prisma.file.update({
        where: { id: file.id },
        data: { deletedAt: new Date() },
      }),
      this.prisma.deletionJob.create({
        data: {
          resourceType: "file",
          resourceId: file.id,
          objectKey: file.objectKey,
          storageBackend: file.storageBackend,
          hardDeleteAfter,
        },
      }),
    ]);
  }
}
