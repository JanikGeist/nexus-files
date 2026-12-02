import { Injectable } from "@nestjs/common";
import { NotificationClientService } from "./notification-client.service";

type EventType = "upload" | "delete" | "modify";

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

/**
 * Collects upload/delete/modify pushes for a few seconds and sends one summary.
 * The summary spans several writes, so it is enqueued after them, not in their
 * transactions: best effort, lost if the process stops inside the window.
 */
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
    const key = `${ownerUserId}:${shareId ?? ""}:${event}`;
    const existing = this.batches.get(key);

    if (existing) {
      clearTimeout(existing.timer);
      existing.count++;
      existing.timer = setTimeout(
        () => this.flush(key, event),
        BATCH_WINDOW_MS,
      );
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

  private async flush(key: string, event: EventType): Promise<void> {
    const entry = this.batches.get(key);
    if (!entry) return;
    this.batches.delete(key);

    const {
      count,
      firstName,
      actor,
      contextName,
      ownerUserId,
      shareId,
      channels,
      notifyRateLimits,
    } = entry;

    const many = count > 1;
    let title: string;
    let body: string;

    if (event === "upload") {
      title = many ? `${count} files uploaded` : "File uploaded";
      body = many
        ? contextName
          ? `${actor} uploaded ${count} files to your shared folder "${contextName}".`
          : `${actor} uploaded ${count} files.`
        : contextName
          ? `${actor} uploaded "${firstName}" to your shared folder "${contextName}".`
          : `${actor} uploaded "${firstName}".`;
    } else if (event === "delete") {
      title = many ? `${count} items deleted` : "Item deleted";
      body = many
        ? contextName
          ? `${actor} deleted ${count} items from your shared folder "${contextName}".`
          : `${actor} deleted ${count} items.`
        : contextName
          ? `${actor} deleted "${firstName}" from your shared folder "${contextName}".`
          : `${actor} deleted "${firstName}".`;
    } else {
      title = many
        ? `${count} items renamed or moved`
        : "Item renamed or moved";
      body = many
        ? contextName
          ? `${actor} renamed or moved ${count} items in your shared folder "${contextName}".`
          : `${actor} renamed or moved ${count} items.`
        : contextName
          ? `${actor} renamed or moved "${firstName}" in your shared folder "${contextName}".`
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
