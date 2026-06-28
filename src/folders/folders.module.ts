import { Module } from "@nestjs/common";
import { FoldersService } from "./folders.service";
import { FolderZipService } from "./folder-zip.service";
import { FoldersController } from "./folders.controller";
import { ShareAccessModule } from "../authz/share-access.module";
import { StorageModule } from "../storage/storage.module";

@Module({
  imports: [ShareAccessModule, StorageModule],
  providers: [FoldersService, FolderZipService],
  controllers: [FoldersController],
  exports: [FoldersService, FolderZipService],
})
export class FoldersModule {}
