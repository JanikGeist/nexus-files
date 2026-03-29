import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { ForwardedIdentityGuard } from '../authz/forwarded-identity.guard';
import { CurrentIdentity } from '../authz/identity.decorator';
import type { Identity } from '../authz/identity';
import { UploadService } from './upload.service';
import { CreateUploadSessionDto } from './dto/create-upload-session.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';

@Controller('uploads')
@UseGuards(ForwardedIdentityGuard)
export class UploadsController {
  constructor(private readonly uploads: UploadService) {}

  @Post('sessions')
  createSession(@CurrentIdentity() identity: Identity, @Body() dto: CreateUploadSessionDto) {
    return this.uploads.createSession(identity.userId, dto);
  }

  @Post(':upload_id/complete')
  complete(
    @CurrentIdentity() identity: Identity,
    @Param('upload_id') uploadId: string,
    @Body() dto: CompleteUploadDto,
  ) {
    return this.uploads.complete(identity.userId, uploadId, dto);
  }
}
