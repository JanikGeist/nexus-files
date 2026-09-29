import { Injectable, Logger } from '@nestjs/common';
import { DelegationTokenService } from '@janikgeist/nexus-authz';

export interface NotificationPayload {
  recipientUserId: string;
  title: string;
  body: string;
  channels: string[];
  contextKey?: string;
  channelRateLimits?: Record<string, number | null>;
}

interface InternalSendDto {
  recipientType: 'user';
  recipientUserId: string;
  channels: string[];
  message: { title: string; body: string };
  contextKey?: string;
  channelRateLimits?: Record<string, number | null>;
}

@Injectable()
export class NotificationClientService {
  private readonly logger = new Logger(NotificationClientService.name);

  constructor(private readonly tokens: DelegationTokenService) {}

  async send(payload: NotificationPayload): Promise<void> {
    const baseUrl = process.env['NEXUS_NOTIFICATIONS_INTERNAL_URL'];
    if (!baseUrl) {
      this.logger.warn('NEXUS_NOTIFICATIONS_INTERNAL_URL not set — skipping notification');
      return;
    }

    try {
      const body: InternalSendDto = {
        recipientType: 'user',
        recipientUserId: payload.recipientUserId,
        channels: payload.channels,
        message: { title: payload.title, body: payload.body },
        ...(payload.contextKey ? { contextKey: payload.contextKey } : {}),
        ...(payload.channelRateLimits ? { channelRateLimits: payload.channelRateLimits } : {}),
      };
      const res = await fetch(`${baseUrl}/internal/notifications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.tokens.authHeader() },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        this.logger.warn(`Notification delivery failed: HTTP ${res.status}`);
      }
    } catch (err) {
      this.logger.warn(`Notification delivery error: ${(err as Error).message}`);
    }
  }
}
