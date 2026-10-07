import { Global, Module } from "@nestjs/common";
import { NotificationClientService } from "./notification-client.service";
import { NotificationBatcherService } from "./notification-batcher.service";

@Global()
@Module({
  providers: [NotificationClientService, NotificationBatcherService],
  exports: [NotificationClientService, NotificationBatcherService],
})
export class NotificationsModule {}
