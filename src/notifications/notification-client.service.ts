import { Injectable, Logger } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';

export interface NotificationPayload {
  recipientUserId: string;
  title: string;
  body: string;
  channels: string[];
}

interface InternalSendDto {
  recipientType: 'user';
  recipientUserId: string;
  channels: string[];
  message: { title: string; body: string };
}

@Injectable()
export class NotificationClientService {
  private readonly logger = new Logger(NotificationClientService.name);
  private readonly uploadCooldowns = new Map<string, number>();
  private readonly UPLOAD_COOLDOWN_MS = 15 * 60 * 1000;

  async send(payload: NotificationPayload): Promise<void> {
    const baseUrl = process.env['NEXUS_NOTIFICATIONS_INTERNAL_URL'];
    if (!baseUrl) {
      this.logger.warn('NEXUS_NOTIFICATIONS_INTERNAL_URL not set — skipping notification');
      return;
    }

    const token = this.mintDelegationToken();
    if (!token) return;

    try {
      const body: InternalSendDto = {
        recipientType: 'user',
        recipientUserId: payload.recipientUserId,
        channels: payload.channels,
        message: { title: payload.title, body: payload.body },
      };
      const res = await fetch(`${baseUrl}/internal/notifications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        this.logger.warn(`Notification delivery failed: HTTP ${res.status}`);
      }
    } catch (err) {
      this.logger.warn(`Notification delivery error: ${(err as Error).message}`);
    }
  }

  isUploadCoolingDown(ownerUserId: string, folderId: string): boolean {
    const key = `${ownerUserId}:${folderId}`;
    const last = this.uploadCooldowns.get(key);
    if (last && Date.now() - last < this.UPLOAD_COOLDOWN_MS) return true;
    this.uploadCooldowns.set(key, Date.now());
    return false;
  }

  private mintDelegationToken(): string | null {
    const secret = process.env['INTERNAL_JWT_SECRET'];
    const issuer = process.env['INTERNAL_JWT_ISSUER'] ?? '';
    if (!secret) {
      this.logger.warn('INTERNAL_JWT_SECRET not set — skipping notification');
      return null;
    }
    return jwt.sign({ caller: 'nexus-files' }, secret, {
      algorithm: 'HS256',
      issuer,
      expiresIn: 60,
    });
  }
}
