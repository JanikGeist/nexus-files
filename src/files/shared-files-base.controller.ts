import {
  Body,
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
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { FilesService } from './files.service';
import { UpdateFileDto } from './dto/update-file.dto';
import { NotificationBatcherService } from '../notifications/notification-batcher.service';
import { streamToResponse } from '../common/stream-to-response';

export class SharedFilesControllerBase {
  protected readonly routeBase: string;

  constructor(
    protected readonly files: FilesService,
    protected readonly batcher: NotificationBatcherService,
    routeBase: string,
  ) {
    this.routeBase = routeBase;
  }

  @Get(':id')
  async get(@Req() req: Request, @Param('id') id: string) {
    this.assertFileToken(req, id);
    return this.files.adminGet(id);
  }

  @Get(':id/download-url')
  async getDownloadUrl(@Req() req: Request, @Param('id') id: string) {
    this.assertFileToken(req, id);
    await this.files.adminGet(id);
    return { downloadUrl: `/api/files/${this.routeBase}/${id}/content` };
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
    streamToResponse(result.stream, res);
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
    if (!a || !a.ownerUserId || !a.shareId || a.actorUserId === a.ownerUserId) return;
    const flag = event === 'delete' ? a.notifyOnDelete : a.notifyOnModify;
    if (!flag) return;
    this.batcher.schedule(
      event,
      filename,
      a.actorUsername ?? 'Someone',
      null,
      a.ownerUserId,
      a.shareId,
      a.notifyChannels,
      a.notifyRateLimits,
    );
  }
}
