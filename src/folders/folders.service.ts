import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Folder } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import type { CreateFolderDto } from "./dto/create-folder.dto";
import type { UpdateFolderDto } from "./dto/update-folder.dto";
import { ResourceOwnerClientService } from "../sharing/resource-owner-client.service";

const RETENTION_DAYS = parseInt(process.env["RETENTION_DAYS"] ?? "30", 10);

export interface FolderPage {
  items: Folder[];
  nextCursor: string | null;
}

@Injectable()
export class FoldersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly resourceOwners: ResourceOwnerClientService,
  ) {}

  async create(ownerUserId: string, dto: CreateFolderDto): Promise<Folder> {
    if (dto.parentId) {
      await this.getOwnedFolder(ownerUserId, dto.parentId);
    }

    await this.assertNameAvailable(ownerUserId, dto.parentId ?? null, dto.name);

    const folder = await this.prisma.folder.create({
      data: {
        ownerUserId,
        parentId: dto.parentId ?? null,
        name: dto.name.trim(),
      },
    });

    // Without this nexus-sharing has no owner of record for the folder and
    // refuses to share it. Best-effort by design — the client logs and returns
    // rather than failing the create.
    await this.resourceOwners.register("folder", folder.id, ownerUserId);

    return folder;
  }

  async get(ownerUserId: string, id: string): Promise<Folder> {
    return this.getOwnedFolder(ownerUserId, id);
  }

  async listChildren(
    ownerUserId: string,
    parentId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<FolderPage> {
    await this.getOwnedFolder(ownerUserId, parentId);

    const items = await this.prisma.folder.findMany({
      where: {
        ownerUserId,
        parentId,
        deletedAt: null,
      },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { name: "asc" },
    });

    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const lastItem = page[page.length - 1];
    const nextCursor = hasMore && lastItem ? lastItem.id : null;

    return { items: page, nextCursor };
  }

  async listRootFolders(
    ownerUserId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<FolderPage> {
    const items = await this.prisma.folder.findMany({
      where: { ownerUserId, parentId: null, deletedAt: null },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { name: "asc" },
    });

    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const lastItem = page[page.length - 1];
    const nextCursor = hasMore && lastItem ? lastItem.id : null;

    return { items: page, nextCursor };
  }

  async update(
    ownerUserId: string,
    id: string,
    dto: UpdateFolderDto,
  ): Promise<Folder> {
    const folder = await this.getOwnedFolder(ownerUserId, id);
    const data: Prisma.FolderUncheckedUpdateInput = {};

    const targetParentId =
      dto.parentId !== undefined ? dto.parentId : folder.parentId;
    const targetName = dto.name !== undefined ? dto.name.trim() : folder.name;

    const isMoving =
      dto.parentId !== undefined && dto.parentId !== folder.parentId;
    const isRenaming =
      dto.name !== undefined &&
      targetName.toLowerCase() !== folder.name.toLowerCase();

    if (isMoving) {
      const newParentId = dto.parentId as string | null;
      if (newParentId !== null) {
        await this.getOwnedFolder(ownerUserId, newParentId);
        await this.assertNoCycle(id, newParentId);
      }
      data.parentId = newParentId;
    }

    if (isMoving || isRenaming) {
      await this.assertNameAvailable(ownerUserId, targetParentId, targetName);
    }

    if (dto.name !== undefined) data.name = targetName;

    return this.prisma.folder.update({ where: { id }, data });
  }

  async softDelete(
    ownerUserId: string,
    id: string,
    recursive: boolean,
  ): Promise<void> {
    const folder = await this.getOwnedFolder(ownerUserId, id);

    if (!recursive) {
      const childCount = await this.prisma.folder.count({
        where: { parentId: id, deletedAt: null },
      });
      const fileCount = await this.prisma.file.count({
        where: { folderId: id, deletedAt: null },
      });
      if (childCount > 0 || fileCount > 0) {
        throw new ConflictException(
          "Folder is not empty. Use recursive=true to delete with contents.",
        );
      }
    }

    const hardDeleteAfter = new Date(
      Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
    const now = new Date();

    if (recursive) {
      await this.prisma.$transaction((tx) =>
        this.softDeleteRecursive(tx, id, now, hardDeleteAfter),
      );
    } else {
      await this.prisma.$transaction([
        this.prisma.folder.update({
          where: { id: folder.id },
          data: { deletedAt: now },
        }),
        this.prisma.deletionJob.create({
          data: {
            resourceType: "folder",
            resourceId: folder.id,
            hardDeleteAfter,
          },
        }),
      ]);
    }
  }

  // --- Bulk operations ---

  async bulkDelete(ownerUserId: string, ids: string[]): Promise<void> {
    const found = await this.prisma.folder.findMany({
      where: { id: { in: ids }, ownerUserId, deletedAt: null },
      select: { id: true },
    });
    if (found.length !== ids.length) {
      throw new NotFoundException("One or more folders not found");
    }

    const now = new Date();
    const hardDeleteAfter = new Date(
      Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );

    await this.prisma.$transaction(async (tx) => {
      for (const id of ids) {
        await this.softDeleteRecursive(tx, id, now, hardDeleteAfter);
      }
    });
  }

  async bulkMove(
    ownerUserId: string,
    ids: string[],
    parentId: string | null,
  ): Promise<void> {
    const found = await this.prisma.folder.findMany({
      where: { id: { in: ids }, ownerUserId, deletedAt: null },
      select: { id: true },
    });
    if (found.length !== ids.length) {
      throw new NotFoundException("One or more folders not found");
    }

    if (parentId !== null) {
      await this.getOwnedFolder(ownerUserId, parentId);
      for (const id of ids) {
        await this.assertNoCycle(id, parentId);
      }
    }

    await this.prisma.folder.updateMany({
      where: { id: { in: ids } },
      data: { parentId },
    });
  }

  // --- Admin operations (cross-user, no ownership check) ---

  async adminGet(id: string): Promise<Folder> {
    const folder = await this.prisma.folder.findFirst({
      where: { id, deletedAt: null },
    });
    if (!folder) throw new NotFoundException("Folder not found");
    return folder;
  }

  /**
   * Returns true if `folderId` equals `ancestorId` or is a descendant of it.
   * Walks up the parent chain up to 20 levels to guard against cycles.
   */
  async isDescendantOf(folderId: string, ancestorId: string): Promise<boolean> {
    if (folderId === ancestorId) return true;
    let currentId: string | null = folderId;
    for (let depth = 0; depth < 20; depth++) {
      const row: { parentId: string | null } | null =
        await this.prisma.folder.findFirst({
          where: { id: currentId!, deletedAt: null },
          select: { parentId: true },
        });
      if (!row) return false;
      if (row.parentId === ancestorId) return true;
      if (row.parentId === null) return false;
      currentId = row.parentId;
    }
    return false;
  }

  async adminListRootFolders(
    ownerUserId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<FolderPage> {
    const items = await this.prisma.folder.findMany({
      where: { ownerUserId, parentId: null, deletedAt: null },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { name: "asc" },
    });

    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const lastItem = page[page.length - 1];
    const nextCursor = hasMore && lastItem ? lastItem.id : null;

    return { items: page, nextCursor };
  }

  async adminListChildren(
    parentId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<FolderPage> {
    await this.adminGet(parentId);

    const items = await this.prisma.folder.findMany({
      where: { parentId, deletedAt: null },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { name: "asc" },
    });

    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const lastItem = page[page.length - 1];
    const nextCursor = hasMore && lastItem ? lastItem.id : null;

    return { items: page, nextCursor };
  }

  async adminCreate(
    ownerUserId: string,
    dto: CreateFolderDto,
  ): Promise<Folder> {
    if (dto.parentId) {
      const parent = await this.prisma.folder.findFirst({
        where: { id: dto.parentId, ownerUserId, deletedAt: null },
      });
      if (!parent) throw new NotFoundException("Parent folder not found");
    }
    await this.assertNameAvailable(ownerUserId, dto.parentId ?? null, dto.name);
    const folder = await this.prisma.folder.create({
      data: {
        ownerUserId,
        parentId: dto.parentId ?? null,
        name: dto.name.trim(),
      },
    });
    await this.resourceOwners.register("folder", folder.id, ownerUserId);
    return folder;
  }

  async adminUpdate(id: string, dto: UpdateFolderDto): Promise<Folder> {
    const folder = await this.adminGet(id);
    const data: Prisma.FolderUncheckedUpdateInput = {};

    const targetParentId =
      dto.parentId !== undefined ? dto.parentId : folder.parentId;
    const targetName = dto.name !== undefined ? dto.name.trim() : folder.name;

    const isMoving =
      dto.parentId !== undefined && dto.parentId !== folder.parentId;
    const isRenaming =
      dto.name !== undefined &&
      targetName.toLowerCase() !== folder.name.toLowerCase();

    if (isMoving) {
      const newParentId = dto.parentId as string | null;
      if (newParentId !== null) {
        await this.adminGet(newParentId);
        await this.assertNoCycle(id, newParentId);
      }
      data.parentId = newParentId;
    }

    if (isMoving || isRenaming) {
      await this.assertNameAvailable(
        folder.ownerUserId,
        targetParentId,
        targetName,
      );
    }

    if (dto.name !== undefined) data.name = targetName;

    return this.prisma.folder.update({ where: { id }, data });
  }

  async adminSoftDelete(id: string, recursive: boolean): Promise<void> {
    const folder = await this.adminGet(id);

    if (!recursive) {
      const childCount = await this.prisma.folder.count({
        where: { parentId: id, deletedAt: null },
      });
      const fileCount = await this.prisma.file.count({
        where: { folderId: id, deletedAt: null },
      });
      if (childCount > 0 || fileCount > 0) {
        throw new ConflictException(
          "Folder is not empty. Use recursive=true to delete with contents.",
        );
      }
    }

    const hardDeleteAfter = new Date(
      Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
    const now = new Date();

    if (recursive) {
      await this.prisma.$transaction((tx) =>
        this.softDeleteRecursive(tx, folder.id, now, hardDeleteAfter),
      );
    } else {
      await this.prisma.$transaction([
        this.prisma.folder.update({
          where: { id: folder.id },
          data: { deletedAt: now },
        }),
        this.prisma.deletionJob.create({
          data: {
            resourceType: "folder",
            resourceId: folder.id,
            hardDeleteAfter,
          },
        }),
      ]);
    }
  }

  // --- Internal helpers ---

  private async getOwnedFolder(
    ownerUserId: string,
    id: string,
  ): Promise<Folder> {
    const folder = await this.prisma.folder.findFirst({
      where: { id, deletedAt: null },
    });
    if (!folder) throw new NotFoundException("Folder not found");
    if (folder.ownerUserId !== ownerUserId)
      throw new ForbiddenException("Access denied");
    return folder;
  }

  private async assertNameAvailable(
    ownerUserId: string,
    parentId: string | null,
    name: string,
  ): Promise<void> {
    // MySQL uses utf8mb4_unicode_ci collation (case-insensitive), so a plain
    // equals comparison is sufficient without the 'insensitive' mode.
    const existing = await this.prisma.folder.findFirst({
      where: {
        ownerUserId,
        parentId: parentId ?? null,
        name: name.trim(),
        deletedAt: null,
      },
    });
    if (existing) {
      throw new ConflictException(
        `A folder named "${name}" already exists in this location.`,
      );
    }
  }

  /**
   * Recursively soft-deletes a folder and all its descendants and files.
   * Must be called inside a $transaction — all mutations go through the
   * provided transaction client so a crash leaves no partial state.
   * Uses a breadth-first traversal to avoid deep recursion stack issues.
   */
  private async softDeleteRecursive(
    tx: Prisma.TransactionClient,
    rootId: string,
    now: Date,
    hardDeleteAfter: Date,
  ): Promise<void> {
    const queue: string[] = [rootId];
    const allFolderIds: string[] = [];

    while (queue.length > 0) {
      const current = queue.shift()!;
      allFolderIds.push(current);

      const children = await tx.folder.findMany({
        where: { parentId: current, deletedAt: null },
        select: { id: true },
      });
      queue.push(...children.map((c) => c.id));
    }

    // Soft-delete all files in these folders and enqueue deletion jobs
    const files = await tx.file.findMany({
      where: { folderId: { in: allFolderIds }, deletedAt: null },
      select: { id: true, objectKey: true, storageBackend: true },
    });

    if (files.length > 0) {
      await tx.file.updateMany({
        where: { id: { in: files.map((f) => f.id) } },
        data: { deletedAt: now },
      });
      await tx.deletionJob.createMany({
        data: files.map((f) => ({
          resourceType: "file",
          resourceId: f.id,
          objectKey: f.objectKey,
          storageBackend: f.storageBackend,
          hardDeleteAfter,
        })),
      });
    }

    await tx.folder.updateMany({
      where: { id: { in: allFolderIds } },
      data: { deletedAt: now },
    });

    await tx.deletionJob.createMany({
      data: allFolderIds.map((id) => ({
        resourceType: "folder",
        resourceId: id,
        hardDeleteAfter,
      })),
    });
  }

  /**
   * Validates that moving folderId under newParentId would not create a cycle.
   * Throws BadRequestException if a cycle is detected.
   */
  async assertNoCycle(folderId: string, newParentId: string): Promise<void> {
    if (folderId === newParentId) {
      throw new BadRequestException("A folder cannot be its own parent.");
    }

    let current: string | null = newParentId;
    const visited = new Set<string>();

    while (current !== null) {
      if (visited.has(current)) break;
      if (current === folderId) {
        throw new BadRequestException(
          "Moving this folder would create a cycle.",
        );
      }
      visited.add(current);

      const row: { parentId: string | null } | null =
        await this.prisma.folder.findFirst({
          where: { id: current, deletedAt: null },
          select: { parentId: true },
        });
      current = row?.parentId ?? null;
    }
  }
}
