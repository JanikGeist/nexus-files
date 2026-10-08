import { Global, Module } from "@nestjs/common";
import { ResourceOwnerClientService } from "./resource-owner-client.service";

/**
 * Global because ownership has to be registered wherever a file or folder is
 * created, which is three services in two modules and will be more.
 */
@Global()
@Module({
  providers: [ResourceOwnerClientService],
  exports: [ResourceOwnerClientService],
})
export class SharingModule {}
