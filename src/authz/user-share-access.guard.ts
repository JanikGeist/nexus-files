import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import type { Request } from "express";
import {
  ForwardedIdentityGuard,
  type IdentifiedRequest,
} from "@nexusofconstructs/authz";
import { ShareAccessGuard } from "./share-access.guard";

/**
 * A user-to-user share token, used by the user it was issued to. The caller is
 * the verified access token's user (ForwardedIdentityGuard, TKT-126), never the
 * bare X-Auth-Request-User header, so a token forwarded to someone else, or
 * replayed from inside the network with a forged header, is refused.
 */
@Injectable()
export class UserShareAccessGuard implements CanActivate {
  constructor(
    private readonly identityGuard: ForwardedIdentityGuard,
    private readonly shareGuard: ShareAccessGuard,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    await this.identityGuard.canActivate(ctx);
    this.shareGuard.canActivate(ctx);
    const req = ctx.switchToHttp().getRequest<Request & IdentifiedRequest>();
    const access = req.shareAccess!;
    if (access.actorUserId === null) {
      throw new ForbiddenException(
        "Public share tokens cannot be used on the authenticated route",
      );
    }
    if (req.identity.userId !== access.actorUserId) {
      throw new ForbiddenException(
        "Share token was issued for a different user",
      );
    }
    return true;
  }
}
