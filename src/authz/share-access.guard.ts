import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import type { Request } from "express";

export interface SharePermissions {
  read: boolean;
  write: boolean;
  delete: boolean;
  modify: boolean;
}

export interface ShareAccessClaims {
  resourceId: string;
  resourceType: string;
  permissions: SharePermissions;
  actorUserId: string | null;
  actorUsername: string | null;
  ownerUserId: string | null;
  shareId: string | null;
  notifyOnUpload: boolean;
  notifyOnDelete: boolean;
  notifyOnModify: boolean;
  notifyChannels: string[];
  notifyRateLimits: Record<string, number | null>;
}

declare module "express" {
  interface Request {
    shareAccess?: ShareAccessClaims;
  }
}

/**
 * Validates the X-Share-Access-Token header issued by nexus-sharing.
 * Uses SHARING_JWT_SECRET — a dedicated secret separate from INTERNAL_JWT_SECRET.
 * Attaches parsed claims to req.shareAccess for use in controllers/services.
 *
 * This guard does NOT validate that the token's resourceId matches the requested
 * resource — that check is performed in the controller/service layer.
 */
@Injectable()
export class ShareAccessGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();

    // The token normally arrives in the X-Share-Access-Token header. Media
    // elements (`<video src>`) cannot set headers, so we also accept it from a
    // `shareToken` query param — used only by the inline video player.
    const headerToken = req.headers["x-share-access-token"];
    const queryToken = req.query?.["shareToken"];
    const token =
      typeof headerToken === "string" && headerToken !== ""
        ? headerToken
        : typeof queryToken === "string"
          ? queryToken
          : "";

    if (token === "") {
      throw new UnauthorizedException("Missing share access token");
    }

    const secret = process.env["SHARING_JWT_SECRET"];
    if (!secret)
      throw new UnauthorizedException("Sharing JWT secret not configured");

    let payload: {
      sub?: string;
      resourceType?: string;
      permissions?: SharePermissions;
      actorId?: string;
      actorUsername?: string;
      ownerUserId?: string;
      shareId?: string;
      notifyOnUpload?: boolean;
      notifyOnDelete?: boolean;
      notifyOnModify?: boolean;
      notifyChannels?: string[];
      notifyRateLimits?: Record<string, number | null>;
    };
    try {
      payload = jwt.verify(token, secret, {
        algorithms: ["HS256"],
        issuer: "nexus-sharing",
        clockTolerance: 30,
      }) as typeof payload;
    } catch {
      throw new UnauthorizedException("Invalid or expired share access token");
    }

    if (!payload.sub || !payload.resourceType || !payload.permissions) {
      throw new UnauthorizedException("Malformed share access token");
    }

    if (!payload.permissions.read) {
      throw new ForbiddenException("Share does not grant read access");
    }

    req.shareAccess = {
      resourceId: payload.sub,
      resourceType: payload.resourceType,
      permissions: payload.permissions,
      actorUserId: payload.actorId ?? null,
      actorUsername: payload.actorUsername ?? null,
      ownerUserId: payload.ownerUserId ?? null,
      shareId: payload.shareId ?? null,
      notifyOnUpload: payload.notifyOnUpload ?? false,
      notifyOnDelete: payload.notifyOnDelete ?? false,
      notifyOnModify: payload.notifyOnModify ?? false,
      notifyChannels: Array.isArray(payload.notifyChannels)
        ? payload.notifyChannels
        : [],
      notifyRateLimits:
        payload.notifyRateLimits && typeof payload.notifyRateLimits === "object"
          ? payload.notifyRateLimits
          : {},
    };

    return true;
  }
}
