import { Injectable, Logger } from "@nestjs/common";
import { DelegationTokenService } from "@janikgeist/nexus-authz";

const REQUEST_TIMEOUT_MS = parseInt(
  process.env["SHARING_TIMEOUT_MS"] ?? "5000",
  10,
);

/**
 * Tells nexus-sharing who owns the files and folders this service creates.
 *
 * nexus-sharing cannot check an ownership claim made by a browser — it holds no
 * files and, by design, calls nobody to ask. So it refuses to create a share
 * unless some service has told it who the owner is. That makes this the thing
 * standing between a user and being able to share their own upload; without it,
 * POST /shares for a file returns 403.
 *
 * Every call is best-effort. A file that uploads but fails to register is a
 * file that cannot be shared until the backfill re-runs, which is a far smaller
 * failure than an upload that 500s because nexus-sharing hiccuped.
 */
@Injectable()
export class ResourceOwnerClientService {
  private readonly logger = new Logger(ResourceOwnerClientService.name);

  constructor(private readonly tokens: DelegationTokenService) {}

  async register(
    resourceType: "file" | "folder",
    resourceId: string,
    ownerUserId: string,
  ): Promise<void> {
    await this.bestEffort(
      () => this.registerOrThrow(resourceType, resourceId, ownerUserId),
      `register ${resourceType}`,
    );
  }

  /**
   * The same call, failing loudly. For the backfill, which has to report what
   * it could not register rather than claim success.
   */
  async registerOrThrow(
    resourceType: "file" | "folder",
    resourceId: string,
    ownerUserId: string,
  ): Promise<void> {
    // The owner travels as the token's `sub`: nexus-sharing takes it from there,
    // never from the body.
    await this.send("PUT", { resourceType, resourceId }, ownerUserId);
  }

  async unregister(
    resourceType: "file" | "folder",
    resourceId: string,
  ): Promise<void> {
    await this.bestEffort(
      () => this.send("DELETE", { resourceType, resourceId }),
      `unregister ${resourceType}`,
    );
  }

  private async bestEffort(
    call: () => Promise<void>,
    what: string,
  ): Promise<void> {
    try {
      await call();
    } catch (err) {
      this.logger.warn(`Failed to ${what}: ${(err as Error).message}`);
    }
  }

  private async send(
    method: "PUT" | "DELETE",
    body: Record<string, string>,
    ownerUserId?: string,
  ): Promise<void> {
    const baseUrl = process.env["NEXUS_SHARING_INTERNAL_URL"];
    if (!baseUrl) throw new Error("NEXUS_SHARING_INTERNAL_URL is not set");

    const res = await fetch(`${baseUrl}/internal/resources/owner`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...this.tokens.authHeader("nexus-sharing", { userId: ownerUserId }),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
    }
  }
}
