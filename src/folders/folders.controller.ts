import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ForwardedIdentityGuard } from '../authz/forwarded-identity.guard';
import { CurrentIdentity } from '../authz/identity.decorator';
import type { Identity } from '../authz/identity';
import { FoldersService } from './folders.service';
import { CreateFolderDto } from './dto/create-folder.dto';
import { UpdateFolderDto } from './dto/update-folder.dto';
import { ListChildrenQueryDto } from './dto/list-children-query.dto';

@Controller('folders')
@UseGuards(ForwardedIdentityGuard)
export class FoldersController {
  constructor(private readonly folders: FoldersService) {}

  @Post()
  create(@CurrentIdentity() identity: Identity, @Body() dto: CreateFolderDto) {
    return this.folders.create(identity.userId, dto);
  }

  @Get('root')
  listRoot(@CurrentIdentity() identity: Identity, @Query() query: ListChildrenQueryDto) {
    return this.folders.listRootFolders(identity.userId, query.cursor, query.limit ?? 50);
  }

  @Get(':id')
  get(@CurrentIdentity() identity: Identity, @Param('id') id: string) {
    return this.folders.get(identity.userId, id);
  }

  @Get(':id/children')
  listChildren(
    @CurrentIdentity() identity: Identity,
    @Param('id') id: string,
    @Query() query: ListChildrenQueryDto,
  ) {
    return this.folders.listChildren(identity.userId, id, query.cursor, query.limit ?? 50);
  }

  @Patch(':id')
  rename(
    @CurrentIdentity() identity: Identity,
    @Param('id') id: string,
    @Body() dto: UpdateFolderDto,
  ) {
    return this.folders.rename(identity.userId, id, dto);
  }

  @Delete(':id')
  softDelete(
    @CurrentIdentity() identity: Identity,
    @Param('id') id: string,
    @Query('recursive') recursive?: string,
  ) {
    return this.folders.softDelete(identity.userId, id, recursive === 'true');
  }
}
