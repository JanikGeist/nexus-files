import { Body, Controller, Delete, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { ForwardedIdentityGuard } from '../authz/forwarded-identity.guard';
import { CurrentIdentity } from '../authz/identity.decorator';
import type { Identity } from '../authz/identity';
import { FilesService } from './files.service';
import { UpdateFileDto } from './dto/update-file.dto';
import { ListFilesQueryDto } from './dto/list-files-query.dto';

@Controller('files')
@UseGuards(ForwardedIdentityGuard)
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Get()
  list(@CurrentIdentity() identity: Identity, @Query() query: ListFilesQueryDto) {
    return this.files.listByFolder(identity.userId, query);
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
