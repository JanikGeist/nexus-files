import { Module } from "@nestjs/common";
import { ShareAccessGuard } from "./share-access.guard";
import { PublicShareAccessGuard } from "./public-share-access.guard";
import { UserShareAccessGuard } from "./user-share-access.guard";

/**
 * Share-link guards specific to nexus-files. The identity, admin and service-token
 * guards come from @nexusofconstructs/authz (AuthzModule, registered globally).
 */
@Module({
  providers: [ShareAccessGuard, PublicShareAccessGuard, UserShareAccessGuard],
  exports: [ShareAccessGuard, PublicShareAccessGuard, UserShareAccessGuard],
})
export class ShareAccessModule {}
