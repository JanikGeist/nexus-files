import { Module } from "@nestjs/common";
import { FilesService } from "./files.service";
import { UploadService } from "./upload.service";
import { ThumbnailService } from "./thumbnail.service";
import { FilesController } from "./files.controller";
import { UploadsController } from "./uploads.controller";
import { AdminController } from "./admin.controller";
import { SharedFilesController } from "./shared-files.controller";
import { UserSharedFilesController } from "./user-shared-files.controller";
import { SharedFoldersController } from "../folders/shared-folders.controller";
import { UserSharedFoldersController } from "../folders/user-shared-folders.controller";
import { ShareAccessModule } from "../authz/share-access.module";
import { StorageModule } from "../storage/storage.module";
import { FoldersModule } from "../folders/folders.module";

@Module({
  imports: [ShareAccessModule, StorageModule, FoldersModule],
  providers: [FilesService, UploadService, ThumbnailService],
  controllers: [
    FilesController,
    UploadsController,
    AdminController,
    SharedFilesController,
    UserSharedFilesController,
    SharedFoldersController,
    UserSharedFoldersController,
  ],
  exports: [FilesService],
})
export class FilesModule {}
