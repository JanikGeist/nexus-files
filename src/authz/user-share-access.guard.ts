import {
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import type { Request } from "express";
import { ShareAccessGuard } from "./share-access.guard";

@Injectable()
export class UserShareAccessGuard extends ShareAccessGuard {
  canActivate(ctx: ExecutionContext): boolean {
    super.canActivate(ctx);
    const req = ctx.switchToHttp().getRequest<Request>();
    const access = req.shareAccess!;
    const xUserId = req.headers["x-auth-request-user"];
    if (!xUserId || typeof xUserId !== "string") {
      throw new ForbiddenException(
        "Authenticated session required for user shares",
      );
    }
    if (access.actorUserId === null) {
      throw new ForbiddenException(
        "Public share tokens cannot be used on the authenticated route",
      );
    }
    if (xUserId !== access.actorUserId) {
      throw new ForbiddenException(
        "Share token was issued for a different user",
      );
    }
    return true;
  }
}
