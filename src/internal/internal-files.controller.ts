import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { DelegationGuard } from '../authz/delegation.guard';
import { FilesService } from '../files/files.service';
import { streamToResponse } from '../common/stream-to-response';

@Controller('internal/files')
@UseGuards(DelegationGuard)
export class InternalFilesController {
  constructor(private readonly files: FilesService) {}

  @Get(':id')
  async getFile(
    @Param('id') id: string,
  ): Promise<{ id: string; ownerUserId: string; downloadUrl: string }> {
    const file = await this.files.internalGet(id);
    return {
      id: file.id,
      ownerUserId: file.ownerUserId,
      downloadUrl: `/api/files/files/${file.id}/content`,
    };
  }

  @Get(':id/stream')
  async streamFile(@Param('id') id: string, @Res() res: Response): Promise<void> {
    const { stream, contentType, sizeBytes, filename } = await this.files.internalStream(id);
    const encodedFilename = encodeURIComponent(filename);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', sizeBytes.toString());
    res.setHeader('Content-Disposition', `inline; filename="${encodedFilename}"`);
    streamToResponse(stream, res);
  }
}
