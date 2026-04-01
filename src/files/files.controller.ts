import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ForwardedIdentityGuard } from '../authz/forwarded-identity.guard';
import { CurrentIdentity } from '../authz/identity.decorator';
import type { Identity } from '../authz/identity';
import { FilesService } from './files.service';
import { UpdateFileDto } from './dto/update-file.dto';
import { ListFilesQueryDto } from './dto/list-files-query.dto';
import { BulkFileIdsDto } from './dto/bulk-file-ids.dto';
import { BulkMoveFilesDto } from './dto/bulk-move-files.dto';

@Controller('files')
@UseGuards(ForwardedIdentityGuard)
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Get()
  list(@CurrentIdentity() identity: Identity, @Query() query: ListFilesQueryDto) {
    return this.files.listByFolder(identity.userId, query);
  }

  // Bulk routes must come before /:id to avoid "bulk" being matched as a param
  @Delete('bulk')
  @HttpCode(HttpStatus.NO_CONTENT)
  bulkDelete(@CurrentIdentity() identity: Identity, @Body() dto: BulkFileIdsDto) {
    return this.files.bulkDelete(identity.userId, dto.ids);
  }

  @Patch('bulk/move')
  @HttpCode(HttpStatus.NO_CONTENT)
  bulkMove(@CurrentIdentity() identity: Identity, @Body() dto: BulkMoveFilesDto) {
    return this.files.bulkMove(identity.userId, dto.ids, dto.folderId ?? null);
  }

  @Get(':id')
  get(@CurrentIdentity() identity: Identity, @Param('id') id: string) {
    return this.files.get(identity.userId, id);
  }

  @Get(':id/download-url')
  downloadUrl(@CurrentIdentity() identity: Identity, @Param('id') id: string) {
    return this.files.getDownloadUrl(identity.userId, id);
  }

  @Patch(':id')
  update(
    @CurrentIdentity() identity: Identity,
    @Param('id') id: string,
    @Body() dto: UpdateFileDto,
  ) {
    return this.files.update(identity.userId, id, dto);
  }

  @Delete(':id')
  softDelete(@CurrentIdentity() identity: Identity, @Param('id') id: string) {
    return this.files.softDelete(identity.userId, id);
  }
}
