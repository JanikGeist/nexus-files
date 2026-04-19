import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ShareAccessGuard } from '../authz/share-access.guard';
import { FoldersService } from './folders.service';
import { FilesService } from '../files/files.service';
import { UploadService } from '../files/upload.service';
import { NotificationClientService } from '../notifications/notification-client.service';
import { UpdateFolderDto } from './dto/update-folder.dto';
import { UpdateFileDto } from '../files/dto/update-file.dto';
import { ListChildrenQueryDto } from './dto/list-children-query.dto';

/**
 * Handles access to folders (and their files) via nexus-sharing access JWTs.
 * The token must be scoped to a folder resource (resourceType=folder).
 * All operations on the root folder require an exact resourceId match.
 * Operations on subfolders verify that the requested folder is a descendant
 * of the token's root folder via a parent-chain walk (up to 20 levels).
 */
@Controller('shared/folders')
@UseGuards(ShareAccessGuard)
export class SharedFoldersController {
  constructor(
    private readonly folders: FoldersService,
    private readonly files: FilesService,
    private readonly uploads: UploadService,
    private readonly notifications: NotificationClientService,
  ) {}

  // ── Folder endpoints ──────────────────────────────────────────────────────

  @Get(':id')
  async get(@Req() req: Request, @Param('id') id: string) {
    await this.assertFolderAccess(req, id);
    return this.folders.adminGet(id);
  }

  @Get(':id/children')
  async listChildren(
    @Req() req: Request,
    @Param('id') id: string,
    @Query() query: ListChildrenQueryDto,
  ) {
    await this.assertFolderAccess(req, id);
    return this.folders.adminListChildren(id, query.cursor, query.limit ?? 50);
  }

  @Patch(':id')
  async update(@Req() req: Request, @Param('id') id: string, @Body() dto: UpdateFolderDto) {
    await this.assertFolderAccess(req, id);
    this.assertPermission(req, 'modify', 'Renaming and moving require modify permission');
    if (dto.parentId !== undefined) {
      if (dto.parentId === null) {
        throw new ForbiddenException('Cannot move folder outside the shared folder tree');
      }
      await this.assertFolderAccess(req, dto.parentId);
    }
    const result = await this.folders.adminUpdate(id, dto);
    this.maybeNotify(req, 'modify', result.name);
    return result;
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async softDelete(@Req() req: Request, @Param('id') id: string) {
    await this.assertFolderAccess(req, id);
    this.assertPermission(req, 'delete', 'Deleting requires delete permission');
    const folder = await this.folders.adminGet(id);
    await this.folders.adminSoftDelete(id, false);
    this.maybeNotify(req, 'delete', folder.name);
  }

  // ── File endpoints (folder-scoped token) ─────────────────────────────────

  /**
   * Lists files inside the given folder.
   * The folder must be the token's root or a descendant of it.
   */
  @Get(':id/files')
  async listFiles(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limitStr?: string,
  ) {
    await this.assertFolderAccess(req, id);
    const limit = limitStr ? Math.min(parseInt(limitStr, 10), 200) : 50;
    return this.files.adminListByFolderId(id, cursor, limit);
  }

  /**
   * Returns metadata for a specific file inside the shared folder tree.
   */
  @Get(':id/files/:fileId')
  async getFile(@Req() req: Request, @Param('id') id: string, @Param('fileId') fileId: string) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file.folderId, req);
    return file;
  }

  /**
   * Returns a URL to download a specific file inside the shared folder tree.
   * The returned URL itself is the content streaming endpoint and requires the
   * same X-Share-Access-Token header.
   */
  @Get(':id/files/:fileId/download-url')
  async getFileDownloadUrl(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('fileId') fileId: string,
  ) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file.folderId, req);
    return { downloadUrl: `/api/files/shared/folders/${id}/files/${fileId}/content` };
  }

  /**
   * Streams the content of a file inside the shared folder tree.
   */
  @Get(':id/files/:fileId/content')
  async streamFileContent(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('fileId') fileId: string,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file.folderId, req);
    const result = await this.files.adminStreamDownload(fileId, range);
    const encodedFilename = encodeURIComponent(result.filename);
    res.status(result.statusCode);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Length', result.sizeBytes.toString());
    res.setHeader('Content-Disposition', `attachment; filename="${encodedFilename}"`);
    res.setHeader('Accept-Ranges', 'bytes');
    if (result.contentRange) res.setHeader('Content-Range', result.contentRange);
    result.stream.pipe(res);
  }

  /**
   * Uploads a file into the given folder via a share-access token.
   * Requires write permission. The uploaded file is owned by the folder owner.
   * sizeBytes can be provided as a query param (preferred) or Content-Length header,
   * since browsers treat Content-Length as a forbidden header in fetch requests.
   */
  @Post(':id/files')
  async uploadFile(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('filename') filename: string,
    @Query('sizeBytes') sizeBytesQuery: string | undefined,
    @Headers('content-type') contentType: string,
    @Headers('content-length') contentLengthHeader: string,
  ) {
    await this.assertFolderAccess(req, id);
    this.assertPermission(req, 'write', 'Uploading requires write permission');

    if (!filename || filename.trim().length === 0) {
      throw new BadRequestException('Query param "filename" is required.');
    }
    const rawSize = sizeBytesQuery ?? contentLengthHeader;
    const sizeBytes = parseInt(rawSize ?? '', 10);
    if (!rawSize || isNaN(sizeBytes) || sizeBytes <= 0) {
      throw new BadRequestException(
        'Query param "sizeBytes" or header "Content-Length" must be a positive integer.',
      );
    }
    if (!contentType) {
      throw new BadRequestException('Header "Content-Type" is required.');
    }
    const mimeType = (contentType.split(';')[0] ?? contentType).trim();

    const folder = await this.folders.adminGet(id);
    const result = await this.uploads.upload(
      folder.ownerUserId,
      { filename: filename.trim(), contentType: mimeType, sizeBytes, folderId: id },
      req,
    );
    const a = req.shareAccess!;
    if (a.ownerUserId && a.actorUserId !== a.ownerUserId && a.notifyOnUpload) {
      const actor = a.actorUsername ?? 'Someone';
      const body = `${actor} uploaded "${result.filename}" to your shared folder "${folder.name}".`;
      this.notifications
        .send({ recipientUserId: a.ownerUserId, title: 'File uploaded', body, channels: a.notifyChannels, contextKey: a.shareId ?? undefined, channelRateLimits: a.notifyRateLimits })
        .catch(() => undefined);
    }
    return result;
  }

  /**
   * Renames a file inside the shared folder tree.
   * Requires modify permission.
   */
  @Patch(':id/files/:fileId')
  async updateFile(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('fileId') fileId: string,
    @Body() dto: UpdateFileDto,
  ) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file.folderId, req);
    this.assertPermission(req, 'modify', 'Renaming and moving require modify permission');
    if (dto.folderId !== undefined) {
      if (dto.folderId === null) {
        throw new ForbiddenException('Cannot move file outside the shared folder tree');
      }
      await this.assertFolderAccess(req, dto.folderId);
    }
    const result = await this.files.adminUpdate(fileId, dto);
    this.maybeNotify(req, 'modify', result.filename);
    return result;
  }

  /**
   * Deletes a file inside the shared folder tree.
   * Requires delete permission.
   */
  @Delete(':id/files/:fileId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteFile(@Req() req: Request, @Param('id') id: string, @Param('fileId') fileId: string) {
    await this.assertFolderAccess(req, id);
    const file = await this.files.adminGet(fileId);
    await this.assertFileInFolder(file.folderId, req);
    this.assertPermission(req, 'delete', 'Deleting requires delete permission');
    await this.files.adminSoftDelete(fileId);
    this.maybeNotify(req, 'delete', file.filename);
  }

  // ── Guards ────────────────────────────────────────────────────────────────

  /**
   * Verifies that the request token is a folder-scoped token and that the
   * requested folder is either the token's root folder or a descendant of it.
   */
  private async assertFolderAccess(req: Request, requestedId: string): Promise<void> {
    const access = req.shareAccess;
    if (!access) throw new ForbiddenException('No share access claims');
    if (access.resourceType !== 'folder') {
      throw new ForbiddenException('Token is not scoped to a folder resource');
    }
    if (access.resourceId === requestedId) return;
    const isDescendant = await this.folders.isDescendantOf(requestedId, access.resourceId);
    if (!isDescendant) {
      throw new ForbiddenException('Folder is not within the shared folder tree');
    }
  }

  /**
   * Verifies that a file's folder is within the shared folder tree.
   * Used to prevent accessing files that happen to share the same ID
   * but belong to a different folder tree.
   */
  private async assertFileInFolder(fileFolderId: string | null, req: Request): Promise<void> {
    const access = req.shareAccess!;
    if (fileFolderId === null) {
      throw new ForbiddenException('File is not inside the shared folder');
    }
    if (fileFolderId === access.resourceId) return;
    const isDescendant = await this.folders.isDescendantOf(fileFolderId, access.resourceId);
    if (!isDescendant) {
      throw new ForbiddenException('File is not inside the shared folder');
    }
  }

  private assertPermission(
    req: Request,
    permission: keyof NonNullable<Request['shareAccess']>['permissions'],
    message: string,
  ): void {
    const access = req.shareAccess;
    if (!access || !access.permissions[permission]) {
      throw new ForbiddenException(message);
    }
  }

  private maybeNotify(req: Request, event: 'delete' | 'modify', entityName: string): void {
    const a = req.shareAccess;
    if (!a || !a.ownerUserId || a.actorUserId === a.ownerUserId) return;
    const shouldSend = event === 'delete' ? a.notifyOnDelete : a.notifyOnModify;
    if (!shouldSend) return;
    const actor = a.actorUsername ?? 'Someone';
    const title = event === 'delete' ? 'Item deleted' : 'Item renamed or moved';
    const body = event === 'delete'
      ? `${actor} deleted "${entityName}" from your shared folder.`
      : `${actor} renamed or moved "${entityName}" in your shared folder.`;
    this.notifications
      .send({ recipientUserId: a.ownerUserId, title, body, channels: a.notifyChannels, contextKey: a.shareId ?? undefined, channelRateLimits: a.notifyRateLimits })
      .catch(() => undefined);
  }
}
