import {
  BadRequestException,
  Controller,
  Headers,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ForwardedIdentityGuard } from '../authz/forwarded-identity.guard';
import { CurrentIdentity } from '../authz/identity.decorator';
import type { Identity } from '../authz/identity';
import { UploadService } from './upload.service';

@Controller('uploads')
@UseGuards(ForwardedIdentityGuard)
export class UploadsController {
  constructor(private readonly uploads: UploadService) {}

  @Post()
  upload(
    @CurrentIdentity() identity: Identity,
    @Query('filename') filename: string,
    @Query('folderId') folderId: string | undefined,
    @Headers('content-type') contentType: string,
    @Headers('content-length') contentLengthHeader: string,
    @Req() req: Request,
  ) {
    if (!filename || filename.trim().length === 0) {
      throw new BadRequestException('Query param "filename" is required.');
    }

    const sizeBytes = parseInt(contentLengthHeader, 10);
    if (!contentLengthHeader || isNaN(sizeBytes) || sizeBytes <= 0) {
      throw new BadRequestException('Header "Content-Length" must be a positive integer.');
    }

    if (!contentType) {
      throw new BadRequestException('Header "Content-Type" is required.');
    }

    // Strip any charset/boundary suffix for MIME validation (e.g. "text/plain; charset=utf-8")
    const mimeType = (contentType.split(';')[0] ?? contentType).trim();

    return this.uploads.upload(
      identity.userId,
      { filename, contentType: mimeType, sizeBytes, folderId },
      req,
    );
  }
}
