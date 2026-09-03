import { describe, expect, it, vi } from "vitest";
import { sendPush } from "../../src/adapters/push.js";

describe("sendPush", () => {
  it("delivers through the core push layer, only to detached clients", () => {
    const push = vi.fn();
    const client = { client: { manager: { webPush: { push } } } };

    sendPush(client, { chanId: 7, title: "libera", body: "alice is online" });

    expect(push).toHaveBeenCalledTimes(1);
    const [target, payload, onlyToOffline] = push.mock.calls[0];
    expect(target).toBe(client.client);
    expect(payload).toMatchObject({
      type: "notification",
      chanId: 7,
      title: "libera",
      body: "alice is online",
    });
    expect(typeof payload.timestamp).toBe("number");
    expect(onlyToOffline).toBe(true);
  });

  it("stays silent when the core exposes no push layer", () => {
    expect(() =>
      sendPush({ client: {} }, { chanId: 1, title: "t", body: "b" }),
    ).not.toThrow();
  });
});
