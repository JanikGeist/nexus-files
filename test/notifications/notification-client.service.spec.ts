import type { OutboxService } from "@nexusofconstructs/messaging";
import { NotificationClientService } from "../../src/notifications/notification-client.service";

describe("NotificationClientService", () => {
  let client: NotificationClientService;
  let enqueueCommand: jest.Mock;

  beforeEach(() => {
    enqueueCommand = jest.fn().mockResolvedValue({});
    client = new NotificationClientService({
      enqueueCommand,
    } as unknown as OutboxService);
  });

  it("queues a notifications.send command", async () => {
    await client.send({
      recipientUserId: "11111111-1111-1111-1111-111111111111",
      title: "3 new files",
      body: "Shared with you",
      channels: ["browser"],
      contextKey: "files:shared",
      channelRateLimits: { browser: 60 },
    });

    expect(enqueueCommand).toHaveBeenCalledWith("notifications.send", {
      recipientType: "user",
      recipientUserId: "11111111-1111-1111-1111-111111111111",
      channels: ["browser"],
      message: { title: "3 new files", body: "Shared with you" },
      contextKey: "files:shared",
      channelRateLimits: { browser: 60 },
    });
  });

  it("logs instead of throwing when the command cannot be stored", async () => {
    enqueueCommand.mockRejectedValue(new Error("database unavailable"));

    await expect(
      client.send({
        recipientUserId: "u",
        title: "t",
        body: "b",
        channels: [],
      }),
    ).resolves.toBeUndefined();
  });
});
