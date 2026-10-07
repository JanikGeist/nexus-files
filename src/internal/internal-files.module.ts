import { Module } from "@nestjs/common";
import { InternalFilesController } from "./internal-files.controller";
import { FilesModule } from "../files/files.module";

@Module({
  imports: [FilesModule],
  controllers: [InternalFilesController],
})
export class InternalFilesModule {}
