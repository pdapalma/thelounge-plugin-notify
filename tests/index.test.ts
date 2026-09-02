import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeIrc } from "./fakes/irc.js";

// The tracker is mocked so index.ts's own wiring (routing, uuid keying,
// WatchResult handling, resubscribe/suspend on network events) can be
// exercised without going through a real backend or IRC numerics — those are
// already covered by tests/presence/tracker.test.ts. Each fake tracker
// records its options and lets a test fire "online"/"offline" the same way
// the real one would emit them, and lets a test script exactly what watch()
// returns next.
type FakeTracker = ReturnType<typeof makeFakeTracker>;
const trackerInstances: FakeTracker[] = [];

function makeFakeTracker(_irc: unknown, options: unknown) {
  const listeners = new Map<string, ((e: { nick: string }) => void)[]>();
  const watched = new Map<string, boolean>();
  let nextWatchResult: unknown;
  return {
    backend: "monitor" as const,
    options,
    watch: vi.fn((nick: string) => {
      if (nextWatchResult) {
        const r = nextWatchResult;
        nextWatchResult = undefined;
        return r;
      }
      watched.set(nick, false);
      return { ok: true };
    }),
    unwatch: vi.fn((nick: string) => {
      watched.delete(nick);
    }),
    list: vi.fn(() =>
      [...watched.entries()].map(([nick, online]) => ({ nick, online })),
    ),
    resubscribe: vi.fn(),
    suspend: vi.fn(),
    stop: vi.fn(),
    on: vi.fn((event: string, listener: (e: { nick: string }) => void) => {
      const l = listeners.get(event) ?? [];
      l.push(listener);
      listeners.set(event, l);
    }),
    setNextWatchResult(result: unknown) {
      nextWatchResult = result;
    },
    fire(event: string, data: { nick: string }) {
      if (event === "online" || event === "offline") {
        watched.set(data.nick, event === "online");
      }
      for (const l of listeners.get(event) ?? []) l(data);
    },
  };
}

vi.mock("../src/presence/tracker.js", () => ({
  createTracker: vi.fn((irc: unknown, options: unknown) => {
    const tracker = makeFakeTracker(irc, options);
    trackerInstances.push(tracker);
    return tracker;
  }),
}));

// store.ts is used for real by default, so persistence tests exercise the
// actual on-disk format. A single test overrides add()/remove() to throw, to
// verify the write-failure path without needing a broken filesystem.
const storeOverrides: { list?: () => void; add?: () => void; remove?: () => void } = {};

vi.mock("../src/notify/store.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/notify/store.js")>();
  return {
    createStore: (dir: string) => {
      const real = actual.createStore(dir);
      return {
        list: (user: string, network: string) => {
          if (storeOverrides.list) return storeOverrides.list();
          return real.list(user, network);
        },
        add: (user: string, network: string, nick: string) => {
          if (storeOverrides.add) return storeOverrides.add();
          return real.add(user, network, nick);
        },
        remove: (user: string, network: string, nick: string) => {
          if (storeOverrides.remove) return storeOverrides.remove();
          return real.remove(user, network, nick);
        },
      };
    },
  };
});

import plugin from "../src/index.js";
import { createStore } from "../src/notify/store.js";

function fakeApi(dir: string) {
  const commands = new Map<string, { input: Function }>();
  return {
    commands,
    api: {
      Commands: { add: (n: string, c: { input: Function }) => commands.set(n, c) },
      Config: { getPersistentStorageDir: () => dir },
      Logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    },
  };
}

function network(uuid: string, name: string, lobbyId: number | null, irc: unknown) {
  return {
    uuid,
    name,
    irc,
    getLobby: () => (lobbyId === null ? undefined : { id: lobbyId }),
  };
}

describe("plugin entry point", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "notify-idx-"));
    trackerInstances.length = 0;
    delete storeOverrides.list;
    delete storeOverrides.add;
    delete storeOverrides.remove;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("registers the notify command", () => {
    const { commands, api } = fakeApi(dir);

    plugin.onServerStart(api as never);

    expect(commands.has("notify")).toBe(true);
  });

  it("answers with usage when the action is unknown", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const sendMessage = vi.fn();
    const client = { name: "arthur", sendMessage, client: { networks: [] } };

    commands.get("notify")!.input(client, { id: 1 }, "notify", ["explode"]);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(String(sendMessage.mock.calls[0][0])).toContain("unknown action");
  });

  it("applies the command to the network owning the current channel, not the first one", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const sendMessage = vi.fn();
    const ircA = new FakeIrc();
    const ircB = new FakeIrc();
    const client = {
      name: "arthur",
      sendMessage,
      client: {
        networks: [
          network("uuid-a", "Libera", 1, ircA),
          network("uuid-b", "BrasIRC", 2, ircB),
        ],
      },
    };

    // chan.id 2 belongs to BrasIRC, the second network.
    commands.get("notify")!.input(client, { id: 2 }, "notify", ["add", "alice"]);

    expect(String(sendMessage.mock.calls[0][0])).toContain("BrasIRC");
    expect(trackerInstances).toHaveLength(1);
    expect(trackerInstances[0].watch).toHaveBeenCalledWith("alice");
  });

  it("persists an added nick keyed by the network uuid, not its name", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const client = {
      name: "arthur",
      sendMessage: vi.fn(),
      client: { networks: [network("net-uuid-1", "Libera", 1, new FakeIrc())] },
    };

    commands.get("notify")!.input(client, { id: 1 }, "notify", ["add", "alice"]);

    const store = createStore(dir);
    expect(store.list("arthur", "net-uuid-1")).toEqual(["alice"]);
    expect(store.list("arthur", "Libera")).toEqual([]);
  });

  it("removes a nick from both the tracker and the store", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const client = {
      name: "arthur",
      sendMessage: vi.fn(),
      client: { networks: [network("net-remove-1", "Libera", 1, new FakeIrc())] },
    };

    commands.get("notify")!.input(client, { id: 1 }, "notify", ["add", "alice"]);
    commands.get("notify")!.input(client, { id: 1 }, "notify", ["rm", "alice"]);

    expect(trackerInstances[0].unwatch).toHaveBeenCalledWith("alice");
    const store = createStore(dir);
    expect(store.list("arthur", "net-remove-1")).toEqual([]);
  });

  it("lists watched nicks with their online status", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const sendMessage = vi.fn();
    const client = {
      name: "arthur",
      sendMessage,
      client: { networks: [network("net-list-1", "Libera", 1, new FakeIrc())] },
    };

    commands.get("notify")!.input(client, { id: 1 }, "notify", ["add", "alice"]);
    trackerInstances[0].fire("online", { nick: "alice" });
    commands.get("notify")!.input(client, { id: 1 }, "notify", ["list"]);

    const lastMessage = String(sendMessage.mock.calls.at(-1)![0]);
    expect(lastMessage).toContain("alice");
    expect(lastMessage).toContain("online");
  });

  it("announces an online nick and pushes to the network's lobby", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const push = vi.fn();
    const sendMessage = vi.fn();
    const client = {
      name: "arthur",
      sendMessage,
      client: {
        networks: [network("net-announce-1", "Libera", 42, new FakeIrc())],
        manager: { webPush: { push } },
      },
    };

    commands.get("notify")!.input(client, { id: 42 }, "notify", ["add", "alice"]);
    trackerInstances[0].fire("online", { nick: "alice" });

    expect(String(sendMessage.mock.calls.at(-1)![0])).toContain("alice is now online");
    expect(push).toHaveBeenCalledTimes(1);
    const [, payload] = push.mock.calls[0];
    expect(payload).toMatchObject({ chanId: 42, body: "alice is now online" });
  });

  it("reports a limit refusal with the server's limit", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const sendMessage = vi.fn();
    const client = {
      name: "arthur",
      sendMessage,
      client: { networks: [network("net-limit-1", "Libera", 1, new FakeIrc())] },
    };

    // First add creates the tracker; script its *next* watch() to refuse.
    commands.get("notify")!.input(client, { id: 1 }, "notify", ["add", "alice"]);
    trackerInstances[0].setNextWatchResult({ ok: false, reason: "limit", limit: 5 });
    commands.get("notify")!.input(client, { id: 1 }, "notify", ["add", "bob"]);

    const lastMessage = String(sendMessage.mock.calls.at(-1)![0]);
    expect(lastMessage).toContain("5");
    expect(lastMessage).toContain("bob");
  });

  it("reports a stopped tracker honestly, without mentioning a limit", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const sendMessage = vi.fn();
    const client = {
      name: "arthur",
      sendMessage,
      client: { networks: [network("net-stopped-1", "Libera", 1, new FakeIrc())] },
    };

    commands.get("notify")!.input(client, { id: 1 }, "notify", ["add", "alice"]);
    trackerInstances[0].setNextWatchResult({ ok: false, reason: "stopped" });
    commands.get("notify")!.input(client, { id: 1 }, "notify", ["add", "bob"]);

    const lastMessage = String(sendMessage.mock.calls.at(-1)![0]);
    expect(lastMessage.toLowerCase()).not.toContain("limit");
    expect(lastMessage).not.toMatch(/\d/);
    expect(lastMessage).toContain("bob");
  });

  it("tells the user a save failed instead of crashing or staying silent", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    storeOverrides.add = () => {
      throw new Error("disk full");
    };

    const sendMessage = vi.fn();
    const client = {
      name: "arthur",
      sendMessage,
      client: { networks: [network("net-savefail-1", "Libera", 1, new FakeIrc())] },
    };

    expect(() =>
      commands.get("notify")!.input(client, { id: 1 }, "notify", ["add", "alice"]),
    ).not.toThrow();

    const lastMessage = String(sendMessage.mock.calls.at(-1)![0]);
    expect(lastMessage).toContain("alice");
    expect(api.Logger.error).toHaveBeenCalled();
  });

  it("tells the user a removal failed to save instead of crashing or staying silent", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const client = {
      name: "arthur",
      sendMessage: vi.fn(),
      client: { networks: [network("net-savefail-2", "Libera", 1, new FakeIrc())] },
    };

    commands.get("notify")!.input(client, { id: 1 }, "notify", ["add", "alice"]);

    storeOverrides.remove = () => {
      throw new Error("disk full");
    };

    expect(() =>
      commands.get("notify")!.input(client, { id: 1 }, "notify", ["rm", "alice"]),
    ).not.toThrow();

    const lastMessage = String((client.sendMessage as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0]);
    expect(lastMessage).toContain("alice");
    expect(api.Logger.error).toHaveBeenCalled();
  });

  it("starts an empty tracker rather than crashing when the saved list can't be read", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    storeOverrides.list = () => {
      throw new Error("permission denied");
    };

    const sendMessage = vi.fn();
    const client = {
      name: "arthur",
      sendMessage,
      client: { networks: [network("net-loadfail-1", "Libera", 1, new FakeIrc())] },
    };

    expect(() =>
      commands.get("notify")!.input(client, { id: 1 }, "notify", ["list"]),
    ).not.toThrow();

    expect(api.Logger.error).toHaveBeenCalled();
    expect(sendMessage.mock.calls.some((c) => String(c[0]).toLowerCase().includes("not watching"))).toBe(true);
  });

  it("resubscribes on network registration and suspends on close", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const irc = new FakeIrc();
    const client = {
      name: "arthur",
      sendMessage: vi.fn(),
      client: { networks: [network("net-resub-1", "Libera", 1, irc)] },
    };

    commands.get("notify")!.input(client, { id: 1 }, "notify", ["add", "alice"]);
    const tracker = trackerInstances[0];

    irc.fire("registered", {});
    expect(tracker.resubscribe).toHaveBeenCalledTimes(1);

    irc.fire("close", {});
    expect(tracker.suspend).toHaveBeenCalledTimes(1);
  });
});
