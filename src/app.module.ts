import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { PrismaModule } from "./prisma/prisma.module";
import { PrismaService } from "./prisma/prisma.service";
import { AuthzModule } from "@nexusofconstructs/authz";
import {
  MessagingModule,
  prismaIdempotencyStore,
  prismaOutboxStore,
} from "@nexusofconstructs/messaging";
import type { Prisma } from "@prisma/client";
import { StorageModule } from "./storage/storage.module";
import { FoldersModule } from "./folders/folders.module";
import { FilesModule } from "./files/files.module";
import { RetentionModule } from "./retention/retention.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { SharingModule } from "./sharing/sharing.module";
import { InternalFilesModule } from "./internal/internal-files.module";
import { HealthController } from "./health/health.controller";
import { UserCleanupConsumer } from "./users/user-cleanup.consumer";

@Module({
  imports: [
    ScheduleModule.forRoot(),
    PrismaModule,
    AuthzModule.forRoot({ serviceName: "nexus-files", callsServices: true }),
    MessagingModule.forRoot({
      serviceName: "files",
      outbox: {
        inject: [PrismaService],
        useFactory: (prisma: PrismaService) =>
          prismaOutboxStore<Prisma.TransactionClient>(prisma),
      },
      idempotency: {
        inject: [PrismaService],
        useFactory: (prisma: PrismaService) =>
          prismaIdempotencyStore<Prisma.TransactionClient>(prisma),
      },
    }),
    SharingModule,
    StorageModule,
    FoldersModule,
    FilesModule,
    RetentionModule,
    NotificationsModule,
    InternalFilesModule,
  ],
  controllers: [HealthController],
  providers: [UserCleanupConsumer],
})
export class AppModule {}
