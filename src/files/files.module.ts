import { Module } from '@nestjs/common';
import { FilesService } from './files.service';
import { UploadService } from './upload.service';
import { FilesController } from './files.controller';
import { UploadsController } from './uploads.controller';
import { AdminController } from './admin.controller';
import { SharedFilesController } from './shared-files.controller';
import { SharedFoldersController } from '../folders/shared-folders.controller';
import { AuthzModule } from '../authz/authz.module';
import { StorageModule } from '../storage/storage.module';
import { FoldersModule } from '../folders/folders.module';

@Module({
  imports: [AuthzModule, StorageModule, FoldersModule],
  providers: [FilesService, UploadService],
  controllers: [
    FilesController,
    UploadsController,
    AdminController,
    SharedFilesController,
    SharedFoldersController,
  ],
  exports: [FilesService],
})
export class FilesModule {}
