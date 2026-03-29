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
import { AdminGuard } from '../authz/admin.guard';
import { FoldersService } from '../folders/folders.service';
import { FilesService } from './files.service';
import { CreateFolderDto } from '../folders/dto/create-folder.dto';
import { UpdateFolderDto } from '../folders/dto/update-folder.dto';
import { ListChildrenQueryDto } from '../folders/dto/list-children-query.dto';
import { UpdateFileDto } from './dto/update-file.dto';
import { ListFilesQueryDto } from './dto/list-files-query.dto';

@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly folders: FoldersService,
    private readonly files: FilesService,
  ) {}

  // --- Folder admin routes ---

  @Get('users/:user_id/folders/root')
  listRootFolders(@Param('user_id') userId: string, @Query() query: ListChildrenQueryDto) {
    return this.folders.adminListRootFolders(userId, query.cursor, query.limit ?? 50);
  }

  @Get('users/:user_id/folders/:id/children')
  listFolderChildren(@Param('id') id: string, @Query() query: ListChildrenQueryDto) {
    return this.folders.adminListChildren(id, query.cursor, query.limit ?? 50);
  }

  @Post('users/:user_id/folders')
  createFolder(@Param('user_id') userId: string, @Body() dto: CreateFolderDto) {
    return this.folders.adminCreate(userId, dto);
  }

  @Patch('folders/:id')
  renameFolder(@Param('id') id: string, @Body() dto: UpdateFolderDto) {
    return this.folders.adminRename(id, dto);
  }

  @Delete('folders/:id')
  deleteFolder(@Param('id') id: string, @Query('recursive') recursive?: string) {
    return this.folders.adminSoftDelete(id, recursive === 'true');
  }

  // --- File admin routes ---

  @Get('users/:user_id/files')
  listUserFiles(@Param('user_id') userId: string, @Query() query: ListFilesQueryDto) {
    return this.files.adminListByUser(userId, query);
  }

  @Get('files/:id')
  getFile(@Param('id') id: string) {
    return this.files.adminGet(id);
  }

  @Get('files/:id/download-url')
  getFileDownloadUrl(@Param('id') id: string) {
    return this.files.adminGetDownloadUrl(id);
  }

  @Patch('files/:id')
  updateFile(@Param('id') id: string, @Body() dto: UpdateFileDto) {
    return this.files.adminUpdate(id, dto);
  }

  @Delete('files/:id')
  deleteFile(@Param('id') id: string) {
    return this.files.adminSoftDelete(id);
  }
}
