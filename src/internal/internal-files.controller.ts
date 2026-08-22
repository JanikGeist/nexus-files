import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { DelegationGuard } from '../authz/delegation.guard';
import { FilesService } from '../files/files.service';
import { streamToResponse } from '../common/stream-to-response';

@Controller('internal/files')
@UseGuards(DelegationGuard)
export class InternalFilesController {
  constructor(private readonly files: FilesService) {}

  /**
   * Metadata a calling service needs before it accepts a file id from a user.
   *
   * ownerUserId answers "is this really theirs"; contentType lets the caller
   * apply its own narrower rule than this service's (nexus-vacations only
   * accepts images on a comment) without having to fetch the bytes to find
   * out what they are.
   */
  @Get(':id')
  async getFile(@Param('id') id: string): Promise<{
    id: string;
    ownerUserId: string;
    filename: string;
    contentType: string;
    sizeBytes: string;
    downloadUrl: string;
  }> {
    const file = await this.files.internalGet(id);
    return {
      id: file.id,
      ownerUserId: file.ownerUserId,
      filename: file.filename,
      contentType: file.contentType,
      // Prisma maps size_bytes to BigInt; stringify it here rather than
      // leaning on the global BigInt.toJSON patch, so the type says what the
      // caller actually receives.
      sizeBytes: file.sizeBytes.toString(),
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
