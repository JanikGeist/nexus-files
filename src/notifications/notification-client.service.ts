import { Injectable, Logger } from "@nestjs/common";
import { OutboxService } from "@nexusofconstructs/messaging";

/** nexus-notifications consumes this command from `nexus.commands`. */
export const SEND_NOTIFICATION_COMMAND = "notifications.send";

export interface NotificationPayload {
  recipientUserId: string;
  title: string;
  body: string;
  channels: string[];
  contextKey?: string;
  channelRateLimits?: Record<string, number | null>;
}

/**
 * Sends notifications as `notifications.send` commands through the outbox, so
 * they reach nexus-notifications even if it is down or deploying. Best effort
 * towards the caller: a failure to store the command is logged, not thrown.
 */
@Injectable()
export class NotificationClientService {
  private readonly logger = new Logger(NotificationClientService.name);

  constructor(private readonly outbox: OutboxService) {}

  async send(payload: NotificationPayload): Promise<void> {
    try {
      await this.outbox.enqueueCommand(SEND_NOTIFICATION_COMMAND, {
        recipientType: "user",
        recipientUserId: payload.recipientUserId,
        channels: payload.channels,
        message: { title: payload.title, body: payload.body },
        ...(payload.contextKey ? { contextKey: payload.contextKey } : {}),
        ...(payload.channelRateLimits
          ? { channelRateLimits: payload.channelRateLimits }
          : {}),
      });
    } catch (err) {
      this.logger.warn(
        `Could not queue notification: ${(err as Error).message}`,
      );
    }
  }
}
