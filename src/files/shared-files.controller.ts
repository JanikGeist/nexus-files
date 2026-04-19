import {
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
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ShareAccessGuard } from '../authz/share-access.guard';
import { FilesService } from './files.service';
import { UpdateFileDto } from './dto/update-file.dto';
import { NotificationClientService } from '../notifications/notification-client.service';

/**
 * Handles access to files via nexus-sharing access JWTs (X-Share-Access-Token header).
 * Routes live under /shared/files/* and are exempt from Traefik JWT validation
 * via the files-public-access router rule — authentication is performed locally.
 *
 * Each endpoint verifies that the token's resourceId matches the requested file id
 * and that the required permission flag is set.
 */
@Controller('shared/files')
@UseGuards(ShareAccessGuard)
export class SharedFilesController {
  constructor(
    private readonly files: FilesService,
    private readonly notifications: NotificationClientService,
  ) {}

  @Get(':id')
  async get(@Req() req: Request, @Param('id') id: string) {
    this.assertFileToken(req, id);
    return this.files.adminGet(id);
  }

  @Get(':id/download-url')
  async getDownloadUrl(@Req() req: Request, @Param('id') id: string) {
    this.assertFileToken(req, id);
    await this.files.adminGet(id);
    return { downloadUrl: `/api/files/shared/files/${id}/content` };
  }

  @Get(':id/content')
  async streamContent(
    @Req() req: Request,
    @Param('id') id: string,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ) {
    this.assertFileToken(req, id);
    const result = await this.files.adminStreamDownload(id, range);
    const encodedFilename = encodeURIComponent(result.filename);
    res.status(result.statusCode);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Length', result.sizeBytes.toString());
    res.setHeader('Content-Disposition', `attachment; filename="${encodedFilename}"`);
    res.setHeader('Accept-Ranges', 'bytes');
    if (result.contentRange) res.setHeader('Content-Range', result.contentRange);
    result.stream.pipe(res);
  }

  @Patch(':id')
  async update(@Req() req: Request, @Param('id') id: string, @Body() dto: UpdateFileDto) {
    this.assertFileToken(req, id);
    this.assertPermission(req, 'modify', 'Renaming and moving require modify permission');
    const result = await this.files.adminUpdate(id, dto);
    this.maybeNotify(req, 'modify', result.filename);
    return result;
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async softDelete(@Req() req: Request, @Param('id') id: string) {
    this.assertFileToken(req, id);
    this.assertPermission(req, 'delete', 'Deleting requires delete permission');
    const file = await this.files.adminGet(id);
    await this.files.adminSoftDelete(id);
    this.maybeNotify(req, 'delete', file.filename);
  }

  private assertFileToken(req: Request, requestedId: string): void {
    const access = req.shareAccess;
    if (!access) throw new ForbiddenException('No share access claims');
    if (access.resourceType !== 'file') {
      throw new ForbiddenException('Token is not scoped to a file resource');
    }
    if (access.resourceId !== requestedId) {
      throw new ForbiddenException('Token resourceId does not match requested file');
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

  private maybeNotify(req: Request, event: 'delete' | 'modify', filename: string): void {
    const a = req.shareAccess;
    if (!a || !a.ownerUserId || a.actorUserId === a.ownerUserId) return;
    const shouldSend = event === 'delete' ? a.notifyOnDelete : a.notifyOnModify;
    if (!shouldSend) return;
    const actor = a.actorUsername ?? 'Someone';
    const title = event === 'delete' ? 'File deleted' : 'File renamed or moved';
    const body = event === 'delete'
      ? `${actor} deleted your shared file "${filename}".`
      : `${actor} renamed or moved your shared file "${filename}".`;
    this.notifications
      .send({ recipientUserId: a.ownerUserId, title, body, channels: a.notifyChannels, contextKey: a.shareId ?? undefined, channelRateLimits: a.notifyRateLimits })
      .catch(() => undefined);
  }
}
