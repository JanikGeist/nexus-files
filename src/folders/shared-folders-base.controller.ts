import {
  BadRequestException,
  Body,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { ThumbnailQueryDto } from "../files/dto/thumbnail-query.dto";
import { ApiQuery } from "@nestjs/swagger";
import type { Request, Response } from "express";
import type { File } from "@prisma/client";
import { FoldersService } from "./folders.service";
import { FilesService } from "../files/files.service";
import { UploadService } from "../files/upload.service";
import { streamToResponse } from "../common/stream-to-response";
import {
  setDownloadHeaders,
  setThumbnailHeaders,
} from "../common/download-headers";
import { NotificationBatcherService } from "../notifications/notification-batcher.service";
import { UpdateFolderDto } from "./dto/update-folder.dto";
import { UpdateFileDto } from "../files/dto/update-file.dto";
import { ListChildrenQueryDto } from "./dto/list-children-query.dto";

export class SharedFoldersControllerBase {
  protected readonly routeBase: string;

  constructor(
    protected readonly folders: FoldersService,
    protected readonly files: FilesService,
    protected readonly uploads: UploadService,
    protected readonly batcher: NotificationBatcherService,
    routeBase: string,
  ) {
    this.routeBase = routeBase;
  }

  // ── Folder endpoints ──────────────────────────────────────────────────────

  @Get(":id")
  async get(@Req() req: Request, @Param("id") id: string) {
    await this.assertFolderAccess(req, id);
    return this.folders.adminGet(id);
  }

  @Get(":id/children")
  async listChildren(
    @Req() req: Request,
    @Param("id") id: string,
    @Query() query: ListChildrenQueryDto,
  ) {
    await this.assertFolderAccess(req, id);
    return this.folders.adminListChildren(id, query.cursor, query.limit ?? 50);
  }

  @Patch(":id")
  async update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: UpdateFolderDto,
  ) {
    await this.assertFolderAccess(req, id);
    this.assertPermission(
      req,
      "modify",
      "Renaming and moving require modify permission",
    );
    if (dto.parentId !== undefined) {
      if (dto.parentId === null) {
        throw new ForbiddenException(
          "Cannot move folder outside the shared folder tree",
        );
      }
      await this.assertFolderAccess(req, dto.parentId);
    }
    const result = await this.folders.adminUpdate(id, dto);
    void this.maybeNotify(req, "modify", result.name);
    return result;
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async softDelete(@Req() req: Request, @Param("id") id: string) {
    await this.assertFolderAccess(req, id);
    this.assertPermission(req, "delete", "Deleting requires delete permission");
    const folder = await this.folders.adminGet(id);
    await this.folders.adminSoftDelete(id, false);
    void this.maybeNotify(req, "delete", folder.name);
  }

  // ── File endpoints (folder-scoped token) ─────────────────────────────────

  @Get(":id/files")
  async listFiles(
    @Req() req: Request,
    @Param("id") id: string,
    @Query("cursor") cursor?: string,
    @Query("limit") limitStr?: string,
    @Query("type") type?: string,
  ) {
    await this.assertFolderAccess(req, id);
    const limit = limitStr ? Math.min(parseInt(limitStr, 10), 200) : 50;
    return this.files.adminListByFolderId(id, cursor, limit, type);
  }

  @Get(":id/files/:fileId")
  async getFile(
    @Req() req: Request,
    @Param("id") id: string,
    @Param("fileId") fileId: string,
  ) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file, req, id);
    return file;
  }

  @Get(":id/files/:fileId/download-url")
  async getFileDownloadUrl(
    @Req() req: Request,
    @Param("id") id: string,
    @Param("fileId") fileId: string,
  ) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file, req, id);
    return {
      downloadUrl: `/api/files/${this.routeBase}/${id}/files/${fileId}/content`,
    };
  }

  @Get(":id/files/:fileId/content")
  async streamFileContent(
    @Req() req: Request,
    @Param("id") id: string,
    @Param("fileId") fileId: string,
    @Headers("range") range: string | undefined,
    @Res() res: Response,
  ) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file, req, id);
    const result = await this.files.adminStreamDownload(fileId, range);
    res.status(result.statusCode);
    setDownloadHeaders(res, {
      filename: result.filename,
      contentType: result.contentType,
      sizeBytes: result.sizeBytes,
      disposition: "attachment",
      contentRange: result.contentRange,
    });
    streamToResponse(result.stream, res);
  }

  @Get(":id/files/:fileId/thumbnail")
  async streamFileThumbnail(
    @Req() req: Request,
    @Param("id") id: string,
    @Param("fileId") fileId: string,
    @Query() size: ThumbnailQueryDto,
    @Res() res: Response,
  ) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file, req, id);
    const result = await this.files.adminStreamThumbnail(fileId, size);
    if (!result)
      throw new NotFoundException("No thumbnail available for this file type");
    setThumbnailHeaders(res, result.contentType);
    streamToResponse(result.stream, res);
  }

  @Post(":id/files")
  @ApiQuery({ name: "filename", type: String })
  async uploadFile(
    @Req() req: Request,
    @Param("id") id: string,
    @Query("filename") filename: string | undefined,
    @Query("sizeBytes") sizeBytesQuery: string | undefined,
    @Headers("content-type") contentType: string,
    @Headers("content-length") contentLengthHeader: string,
  ) {
    await this.assertFolderAccess(req, id);
    this.assertPermission(req, "write", "Uploading requires write permission");

    // A repeated parameter arrives as an array. Typed as plain `string`, the
    // validation pipe would join it ("a.txt,b.txt") before this check.
    if (typeof filename !== "string" || filename.trim().length === 0) {
      throw new BadRequestException('Query param "filename" is required.');
    }
    const rawSize = sizeBytesQuery ?? contentLengthHeader;
    const sizeBytes = parseInt(rawSize ?? "", 10);
    if (!rawSize || isNaN(sizeBytes) || sizeBytes <= 0) {
      throw new BadRequestException(
        'Query param "sizeBytes" or header "Content-Length" must be a positive integer.',
      );
    }
    if (!contentType) {
      throw new BadRequestException('Header "Content-Type" is required.');
    }
    const mimeType = (contentType.split(";")[0] ?? contentType).trim();

    const folder = await this.folders.adminGet(id);
    const result = await this.uploads.upload(
      folder.ownerUserId,
      {
        filename: filename.trim(),
        contentType: mimeType,
        sizeBytes,
        folderId: id,
      },
      req,
    );
    const a = req.shareAccess!;
    if (
      a.ownerUserId &&
      a.actorUserId !== a.ownerUserId &&
      a.shareId &&
      a.notifyOnUpload
    ) {
      this.batcher.schedule(
        "upload",
        result.filename,
        a.actorUsername ?? "Someone",
        folder.name,
        a.ownerUserId,
        a.shareId,
        a.notifyChannels,
        a.notifyRateLimits,
      );
    }
    return result;
  }

  @Patch(":id/files/:fileId")
  async updateFile(
    @Req() req: Request,
    @Param("id") id: string,
    @Param("fileId") fileId: string,
    @Body() dto: UpdateFileDto,
  ) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file, req, id);
    this.assertPermission(
      req,
      "modify",
      "Renaming and moving require modify permission",
    );
    if (dto.folderId !== undefined) {
      if (dto.folderId === null) {
        throw new ForbiddenException(
          "Cannot move file outside the shared folder tree",
        );
      }
      await this.assertFolderAccess(req, dto.folderId);
    }
    const result = await this.files.adminUpdate(fileId, dto);
    void this.maybeNotify(req, "modify", result.filename);
    return result;
  }

  @Delete(":id/files/:fileId")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteFile(
    @Req() req: Request,
    @Param("id") id: string,
    @Param("fileId") fileId: string,
  ) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file, req, id);
    this.assertPermission(req, "delete", "Deleting requires delete permission");
    await this.files.adminSoftDelete(fileId);
    void this.maybeNotify(req, "delete", file.filename);
  }

  // ── Guards ────────────────────────────────────────────────────────────────

  /**
   * That the requested folder is the shared one or inside it, and that the
   * shared folder still belongs to the token's owner of record, else a 404.
   *
   * The admin reads behind these routes are unscoped, so this is what ties the
   * token to whose folder it is: nexus-sharing puts the registry's owner in the
   * token, not whatever a share row claims. Every mismatch looks like a folder
   * that does not exist, so ids can't be probed with a token.
   */
  private async assertFolderAccess(
    req: Request,
    requestedId: string,
  ): Promise<void> {
    const access = req.shareAccess;
    if (!access || access.resourceType !== "folder" || !access.ownerUserId) {
      throw new NotFoundException("Folder not found");
    }
    const root = await this.folders.adminGet(access.resourceId);
    if (root.ownerUserId !== access.ownerUserId) {
      throw new NotFoundException("Folder not found");
    }
    if (access.resourceId === requestedId) return;
    const isDescendant = await this.folders.isDescendantOf(
      requestedId,
      access.resourceId,
    );
    if (!isDescendant) throw new NotFoundException("Folder not found");
  }

  /**
   * Same rule for a file: inside the shared tree and the same owner.
   * `checkedFolderId` is a folder assertFolderAccess already placed in the
   * tree, so a file directly in it needs no second ancestor query.
   */
  private async assertFileInFolder(
    file: File,
    req: Request,
    checkedFolderId: string,
  ): Promise<void> {
    const access = req.shareAccess!;
    const inTree =
      file.folderId !== null &&
      (file.folderId === access.resourceId ||
        file.folderId === checkedFolderId ||
        (await this.folders.isDescendantOf(file.folderId, access.resourceId)));
    if (!inTree || file.ownerUserId !== access.ownerUserId) {
      throw new NotFoundException("File not found");
    }
  }

  private assertPermission(
    req: Request,
    permission: keyof NonNullable<Request["shareAccess"]>["permissions"],
    message: string,
  ): void {
    const access = req.shareAccess;
    if (!access || !access.permissions[permission]) {
      throw new ForbiddenException(message);
    }
  }

  private async maybeNotify(
    req: Request,
    event: "delete" | "modify",
    entityName: string,
  ): Promise<void> {
    const a = req.shareAccess;
    if (!a || !a.ownerUserId || !a.shareId || a.actorUserId === a.ownerUserId)
      return;
    const flag = event === "delete" ? a.notifyOnDelete : a.notifyOnModify;
    if (!flag) return;
    let contextName: string | null = null;
    try {
      const root = await this.folders.adminGet(a.resourceId);
      contextName = root.name;
    } catch {
      /* non-critical — notification still sends without context name */
    }
    this.batcher.schedule(
      event,
      entityName,
      a.actorUsername ?? "Someone",
      contextName,
      a.ownerUserId,
      a.shareId,
      a.notifyChannels,
      a.notifyRateLimits,
    );
  }
}
