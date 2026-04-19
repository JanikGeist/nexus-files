import { Injectable } from '@nestjs/common';
import { NotificationClientService } from './notification-client.service';

type EventType = 'upload' | 'delete' | 'modify';

interface BatchEntry {
  count: number;
  firstName: string;
  actor: string;
  contextName: string | null;
  ownerUserId: string;
  shareId: string | null;
  channels: string[];
  notifyRateLimits: Record<string, number | null>;
  timer: ReturnType<typeof setTimeout>;
}

const BATCH_WINDOW_MS = 5_000;

@Injectable()
export class NotificationBatcherService {
  private readonly batches = new Map<string, BatchEntry>();

  constructor(private readonly notifications: NotificationClientService) {}

  schedule(
    event: EventType,
    itemName: string,
    actor: string,
    contextName: string | null,
    ownerUserId: string,
    shareId: string | null,
    channels: string[],
    notifyRateLimits: Record<string, number | null>,
  ): void {
    const key = `${ownerUserId}:${shareId ?? ''}:${event}`;
    const existing = this.batches.get(key);

    if (existing) {
      clearTimeout(existing.timer);
      existing.count++;
      existing.timer = setTimeout(() => this.flush(key, event), BATCH_WINDOW_MS);
    } else {
      this.batches.set(key, {
        count: 1,
        firstName: itemName,
        actor,
        contextName,
        ownerUserId,
        shareId,
        channels,
        notifyRateLimits,
        timer: setTimeout(() => this.flush(key, event), BATCH_WINDOW_MS),
      });
    }
  }

  private flush(key: string, event: EventType): void {
    const entry = this.batches.get(key);
    if (!entry) return;
    this.batches.delete(key);

    const { count, firstName, actor, contextName, ownerUserId, shareId, channels, notifyRateLimits } = entry;
    const many = count > 1;

    let title: string;
    let body: string;

    if (event === 'upload') {
      title = many ? `${count} files uploaded` : 'File uploaded';
      body = many
        ? contextName
          ? `${actor} uploaded ${count} files to your shared folder "${contextName}".`
          : `${actor} uploaded ${count} files.`
        : contextName
          ? `${actor} uploaded "${firstName}" to your shared folder "${contextName}".`
          : `${actor} uploaded "${firstName}".`;
    } else if (event === 'delete') {
      title = many ? `${count} items deleted` : 'Item deleted';
      body = many
        ? `${actor} deleted ${count} items.`
        : `${actor} deleted "${firstName}".`;
    } else {
      title = many ? `${count} items renamed or moved` : 'Item renamed or moved';
      body = many
        ? `${actor} renamed or moved ${count} items.`
        : `${actor} renamed or moved "${firstName}".`;
    }

    this.notifications
      .send({
        recipientUserId: ownerUserId,
        title,
        body,
        channels,
        contextKey: shareId ?? undefined,
        channelRateLimits: notifyRateLimits,
      })
      .catch(() => undefined);
  }
}
