import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Folder } from "@prisma/client";
import { chunks } from "../common/chunks";
import { PrismaService } from "../prisma/prisma.service";
import type { CreateFolderDto } from "./dto/create-folder.dto";
import type { UpdateFolderDto } from "./dto/update-folder.dto";
import { ResourceOwnerClientService } from "../sharing/resource-owner-client.service";

const RETENTION_DAYS = parseInt(process.env["RETENTION_DAYS"] ?? "30", 10);

/** How far up a shared-folder check looks for the shared root. */
const SHARED_TREE_MAX_DEPTH = 20;
/**
 * How far up the cycle check looks before a move. Below MySQL's
 * cte_max_recursion_depth (1000); a deeper tree isn't expected.
 */
const CYCLE_CHECK_MAX_DEPTH = 500;
/** A large tree's delete writes many chunks in one transaction. */
const TREE_DELETE_TIMEOUT_MS = 30_000;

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
      await this.softDeleteTrees([id], now, hardDeleteAfter);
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

    await this.softDeleteTrees(ids, now, hardDeleteAfter);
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
   * Follows the parent chain of live folders up to 20 levels (a guard against
   * cycles), in one recursive query.
   */
  async isDescendantOf(folderId: string, ancestorId: string): Promise<boolean> {
    if (folderId === ancestorId) return true;
    return this.hasAncestor(folderId, ancestorId, SHARED_TREE_MAX_DEPTH);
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
      await this.softDeleteTrees([folder.id], now, hardDeleteAfter);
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
    // Someone else's folder is a 404, so folder ids can't be probed.
    const folder = await this.prisma.folder.findFirst({
      where: { id, ownerUserId, deletedAt: null },
    });
    if (!folder) throw new NotFoundException("Folder not found");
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
   * Soft-deletes these folders with all their live descendants and files and
   * schedules their hard delete. The tree is collected with one recursive
   * query before the transaction; the writes then go in statements of at
   * most WRITE_CHUNK_SIZE rows, all in one transaction so a crash leaves no
   * partial state. Inside it only folders that are still live are locked and
   * written, so two deletes of the same tree don't schedule it twice.
   */
  private async softDeleteTrees(
    rootIds: string[],
    now: Date,
    hardDeleteAfter: Date,
  ): Promise<void> {
    const folderIds = await this.subtreeIds(rootIds);
    if (folderIds.length === 0) return;

    await this.prisma.$transaction(
      async (tx) => {
        for (const candidates of chunks(folderIds)) {
          // Lock the folders that are still live: a concurrent delete of the
          // same tree waits here and then finds them gone, so each folder
          // and file is scheduled once.
          const part = (
            await tx.$queryRaw<{ id: string }[]>`
              SELECT id FROM folders
              WHERE id IN (${Prisma.join(candidates)}) AND deleted_at IS NULL
              FOR UPDATE`
          ).map((r) => r.id);
          if (part.length === 0) continue;

          const files = await tx.file.findMany({
            where: { folderId: { in: part }, deletedAt: null },
            select: { id: true, objectKey: true, storageBackend: true },
          });
          for (const filePart of chunks(files)) {
            await tx.file.updateMany({
              where: { id: { in: filePart.map((f) => f.id) } },
              data: { deletedAt: now },
            });
            await tx.deletionJob.createMany({
              data: filePart.map((f) => ({
                resourceType: "file",
                resourceId: f.id,
                objectKey: f.objectKey,
                storageBackend: f.storageBackend,
                hardDeleteAfter,
              })),
            });
          }

          await tx.folder.updateMany({
            where: { id: { in: part } },
            data: { deletedAt: now },
          });
          await tx.deletionJob.createMany({
            data: part.map((id) => ({
              resourceType: "folder",
              resourceId: id,
              hardDeleteAfter,
            })),
          });
        }
      },
      { timeout: TREE_DELETE_TIMEOUT_MS },
    );
  }

  /**
   * The ids of these live folders and every live folder below them, in one
   * recursive query. UNION (not UNION ALL) drops repeats, so overlapping
   * roots and a corrupted cycle end the recursion.
   */
  private async subtreeIds(rootIds: string[]): Promise<string[]> {
    if (rootIds.length === 0) return [];
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE tree (id) AS (
        SELECT id FROM folders
        WHERE id IN (${Prisma.join(rootIds)}) AND deleted_at IS NULL
        UNION
        SELECT f.id FROM folders f
        JOIN tree t ON f.parent_id = t.id
        WHERE f.deleted_at IS NULL
      )
      SELECT id FROM tree`;
    return rows.map((r) => r.id);
  }

  /**
   * Whether `ancestorId` is the parent, grandparent, … of the live folder
   * `folderId`, looking at most `maxDepth` levels up through live folders.
   * One recursive query instead of one query per level.
   */
  private async hasAncestor(
    folderId: string,
    ancestorId: string,
    maxDepth: number,
  ): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ hit: number }[]>`
      WITH RECURSIVE chain (id, parent_id, depth) AS (
        SELECT id, parent_id, 1 FROM folders
        WHERE id = ${folderId} AND deleted_at IS NULL
        UNION ALL
        SELECT f.id, f.parent_id, c.depth + 1 FROM folders f
        JOIN chain c ON f.id = c.parent_id
        WHERE f.deleted_at IS NULL
          AND c.depth < ${maxDepth}
          AND c.parent_id <> ${ancestorId}
      )
      SELECT 1 AS hit FROM chain WHERE parent_id = ${ancestorId} LIMIT 1`;
    return rows.length > 0;
  }

  /**
   * Validates that moving folderId under newParentId would not create a cycle.
   * Throws BadRequestException if a cycle is detected.
   */
  async assertNoCycle(folderId: string, newParentId: string): Promise<void> {
    if (folderId === newParentId) {
      throw new BadRequestException("A folder cannot be its own parent.");
    }
    if (await this.hasAncestor(newParentId, folderId, CYCLE_CHECK_MAX_DEPTH)) {
      throw new BadRequestException("Moving this folder would create a cycle.");
    }
  }
}
