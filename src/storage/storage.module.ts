import { Module } from "@nestjs/common";
import { MinioAdapter } from "./adapters/minio.adapter";
import { STORAGE_ADAPTER } from "./storage.interface";

@Module({
  providers: [
    {
      provide: STORAGE_ADAPTER,
      useClass: MinioAdapter,
    },
  ],
  exports: [STORAGE_ADAPTER],
})
export class StorageModule {}
