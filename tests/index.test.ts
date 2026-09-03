import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeIrc } from "./fakes/irc.js";

// The tracker is mocked so index.ts's own wiring (routing, uuid keying,
// WatchResult handling, resubscribe/rebuild-on-registered, notification
// destination) can be exercised without going through a real backend or IRC
// numerics — those are already covered by tests/presence/tracker.test.ts.
// Each fake tracker records the options it was built with (so a test can
// trigger onLimitReached, the same way the real backend does at an arbitrary
// later moment), exposes the irc it was built against (so a test can tell
// which network a given instance belongs to), and lets a test fire
// "online"/"offline" the same way the real tracker would emit them.
type FakeTracker = ReturnType<typeof makeFakeTracker>;
const trackerInstances: FakeTracker[] = [];

function makeFakeTracker(irc: unknown, options: { onLimitReached?: (nick: string) => void }) {
  const listeners = new Map<string, ((e: { nick: string }) => void)[]>();
  const watched = new Map<string, boolean>();
  let nextWatchResult: unknown;
  return {
    irc,
    backend: "monitor" as const,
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
    /** Fires the limit-refusal callback, the same way a backend does at an
     * arbitrary later moment when the server refuses a subscription. */
    fireLimitReached(nick: string) {
      options.onLimitReached?.(nick);
    },
  };
}

vi.mock("../src/presence/tracker.js", () => ({
  createTracker: vi.fn(
    (irc: unknown, options: { onLimitReached?: (nick: string) => void } = {}) => {
      const tracker = makeFakeTracker(irc, options);
      trackerInstances.push(tracker);
      return tracker;
    },
  ),
}));

// store.ts is used for real by default, so persistence tests exercise the
// actual on-disk format. A single test overrides add()/remove()/list() to
// throw, to verify the write/read-failure paths without a broken filesystem.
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
        add: (user: string, network: string, nick: string, casemapping: "rfc1459" | "ascii") => {
          if (storeOverrides.add) return storeOverrides.add();
          return real.add(user, network, nick, casemapping);
        },
        remove: (user: string, network: string, nick: string, casemapping: "rfc1459" | "ascii") => {
          if (storeOverrides.remove) return storeOverrides.remove();
          return real.remove(user, network, nick, casemapping);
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

/**
 * A channel object shaped like server/models/chan.ts. `pushMessage` is what
 * PublicClient.sendMessage actually calls in production
 * (`chan.pushMessage(this.client, new Msg(...))`) — a fake without it would
 * pass tests while a real Lounge would throw, which is exactly the gap that
 * let the wrong `input` signature slip through review undetected.
 */
function fakeChan(id: number) {
  return { id, pushMessage: vi.fn() };
}

/**
 * A network object shaped like server/models/network.ts: uuid/name/irc are
 * plain mutable properties (Network.edit() mutates the same instance in
 * place), `channels` mirrors the real array (unused by the plugin, kept for
 * fidelity), and getLobby() reads the current lobby off `this`, so a test
 * can simulate a rename or a lobby change after the tracker was built.
 */
function fakeNetwork(uuid: string, name: string, lobbyId: number | null, irc: unknown) {
  const lobby = lobbyId === null ? null : fakeChan(lobbyId);
  return {
    uuid,
    name,
    irc,
    channels: lobby ? [lobby] : [],
    lobby,
    getLobby(this: { lobby: unknown }) {
      return this.lobby;
    },
  };
}

/**
 * The object a plugin command's `input` actually receives: PublicClient has
 * exactly `client` and `packageInfo` (verified against the running v4.5.2
 * source) — no `name` of its own. `user`'s name lives on the *internal*
 * `Client`, reached the same way `networksOf` reaches `.networks`.
 */
function fakeClient(user: string, networks: unknown[], extra: Record<string, unknown> = {}) {
  return {
    // Mirrors PublicClient.sendMessage(text, chan): chan.pushMessage(...).
    // A `chan` that isn't actually a Chan — e.g. the whole {network, chan}
    // target passed by mistake — throws here exactly as it would for real.
    sendMessage: vi.fn((text: string, chan: { pushMessage: (msg: unknown) => void }) => {
      chan.pushMessage({ text });
    }),
    client: { name: user, networks, ...extra },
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

  it("refuses the command when the user's name can't be determined", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const network = fakeNetwork("net-noname-1", "Libera", 1, new FakeIrc());
    // No `name` on the internal client — PublicClient itself never has one.
    const client = {
      sendMessage: vi.fn((text: string, chan: { pushMessage: (m: unknown) => void }) =>
        chan.pushMessage({ text }),
      ),
      client: { networks: [network] },
    };

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);

    expect(client.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.Logger.error).toHaveBeenCalled();
    expect(trackerInstances).toHaveLength(0);
  });

  it("does not collapse different users onto the same watch list file", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const networkA = fakeNetwork("net-multiuser-a", "Libera", 1, new FakeIrc());
    const clientA = fakeClient("arthur", [networkA]);
    commands.get("notify")!.input(clientA, { network: networkA, chan: fakeChan(1) }, "notify", ["add", "alice"]);

    const networkB = fakeNetwork("net-multiuser-b", "Libera", 1, new FakeIrc());
    const clientB = fakeClient("bob", [networkB]);
    commands.get("notify")!.input(clientB, { network: networkB, chan: fakeChan(1) }, "notify", ["add", "carol"]);

    const store = createStore(dir);
    expect(store.list("arthur", "net-multiuser-a")).toEqual(["alice"]);
    expect(store.list("bob", "net-multiuser-b")).toEqual(["carol"]);

    // Prove they actually landed in separate files, not one shared file
    // every account on the instance would otherwise collide onto.
    const files = readdirSync(dir);
    expect(files).toContain("arthur.json");
    expect(files).toContain("bob.json");
    expect(files).not.toContain("unknown.json");
  });

  it("answers with usage when the action is unknown", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const client = fakeClient("arthur", []);
    const chan = fakeChan(1);

    commands.get("notify")!.input(client, { network: undefined, chan }, "notify", ["explode"]);

    expect(client.sendMessage).toHaveBeenCalledTimes(1);
    expect(String(client.sendMessage.mock.calls[0][0])).toContain("unknown action");
    expect(client.sendMessage.mock.calls[0][1]).toBe(chan);
  });

  it("routes to the network The Lounge hands it, not to the first network in the list", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const networkA = fakeNetwork("uuid-a", "Libera", 1, new FakeIrc());
    const networkB = fakeNetwork("uuid-b", "BrasIRC", 2, new FakeIrc());
    const client = fakeClient("arthur", [networkA, networkB]);

    // A non-lobby channel of BrasIRC: nothing about `chan` matches networkB
    // except that The Lounge itself resolved this command against it.
    const chan = fakeChan(999);
    commands.get("notify")!.input(client, { network: networkB, chan }, "notify", ["add", "alice"]);

    const lastMessage = String(client.sendMessage.mock.calls.at(-1)![0]);
    expect(lastMessage).toContain("BrasIRC");
    expect(lastMessage).not.toContain("Libera");

    const brasircTracker = trackerInstances.find((t) => t.irc === networkB.irc);
    expect(brasircTracker?.watch).toHaveBeenCalledWith("alice");
  });

  it("tells the user there is no network to watch on when the network can't be resolved", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const client = fakeClient("arthur", []);

    commands.get("notify")!.input(client, { network: undefined, chan: fakeChan(1) }, "notify", ["add", "alice"]);

    expect(String(client.sendMessage.mock.calls.at(-1)![0])).toContain("No network here to watch on.");
    expect(trackerInstances).toHaveLength(0);
  });

  it("seeds a tracker for every network of the client from a single command, restoring watches after a restart", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    // Pre-populate network A's watch list directly through the real store,
    // as if it had been saved before a restart.
    const store = createStore(dir);
    store.add("arthur", "uuid-seed-a", "carol");

    const networkA = fakeNetwork("uuid-seed-a", "Libera", 1, new FakeIrc());
    const networkB = fakeNetwork("uuid-seed-b", "BrasIRC", 2, new FakeIrc());
    const client = fakeClient("arthur", [networkA, networkB]);

    // The command only targets B, but both should get a tracker.
    commands.get("notify")!.input(client, { network: networkB, chan: fakeChan(2) }, "notify", ["list"]);

    expect(trackerInstances).toHaveLength(2);
    const libera = trackerInstances.find((t) => t.irc === networkA.irc);
    expect(libera?.watch).toHaveBeenCalledWith("carol");
  });

  it("persists an added nick keyed by the network uuid, not its name", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const network = fakeNetwork("net-uuid-1", "Libera", 1, new FakeIrc());
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);

    const store = createStore(dir);
    expect(store.list("arthur", "net-uuid-1")).toEqual(["alice"]);
    expect(store.list("arthur", "Libera")).toEqual([]);
  });

  it("removes a nick from both the tracker and the store", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const network = fakeNetwork("net-remove-1", "Libera", 1, new FakeIrc());
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);
    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["rm", "alice"]);

    expect(trackerInstances[0].unwatch).toHaveBeenCalledWith("alice");
    const store = createStore(dir);
    expect(store.list("arthur", "net-remove-1")).toEqual([]);
  });

  it("lists watched nicks with their online status", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const network = fakeNetwork("net-list-1", "Libera", 1, new FakeIrc());
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);
    trackerInstances[0].fire("online", { nick: "alice" });
    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["list"]);

    const lastMessage = String(client.sendMessage.mock.calls.at(-1)![0]);
    expect(lastMessage).toContain("alice");
    expect(lastMessage).toContain("online");
  });

  it("delivers an online notification to the network's current lobby, not the invoking channel, and reflects a rename", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const push = vi.fn();
    const network = fakeNetwork("net-announce-1", "Libera", 42, new FakeIrc());
    const client = fakeClient("arthur", [network], { manager: { webPush: { push } } });

    // Command is typed in some other channel (#help, id 7), not the lobby.
    const invokingChan = fakeChan(7);
    commands.get("notify")!.input(client, { network, chan: invokingChan }, "notify", ["add", "alice"]);

    // Simulate the user renaming the network and the lobby channel object
    // being recreated (e.g. after a reconnect) before the presence event.
    network.name = "Libera Chat";
    network.lobby = fakeChan(42);

    trackerInstances[0].fire("online", { nick: "alice" });

    const calls = client.sendMessage.mock.calls;
    const notification = calls.find((c) => String(c[0]).includes("alice is now online"));
    expect(notification).toBeDefined();
    expect(notification![1]).toBe(network.lobby);
    expect(notification![1]).not.toBe(invokingChan);

    expect(push).toHaveBeenCalledTimes(1);
    const [, payload] = push.mock.calls[0];
    expect(payload).toMatchObject({ chanId: 42, title: "Libera Chat", body: "alice is now online" });
  });

  it("delivers an offline notification to the network's current lobby, not the invoking channel", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const network = fakeNetwork("net-offline-1", "Libera", 43, new FakeIrc());
    const client = fakeClient("arthur", [network]);

    const invokingChan = fakeChan(8);
    commands.get("notify")!.input(client, { network, chan: invokingChan }, "notify", ["add", "alice"]);

    // The lobby channel object changes between tracker creation and the
    // presence event (e.g. a reconnect recreated it) — a captured channel
    // would deliver into the stale object and fail this assertion.
    network.lobby = fakeChan(43);

    trackerInstances[0].fire("offline", { nick: "alice" });

    const notification = client.sendMessage.mock.calls.find((c) => String(c[0]).includes("alice went offline"));
    expect(notification).toBeDefined();
    expect(notification![1]).toBe(network.lobby);
    expect(notification![1]).not.toBe(invokingChan);
  });

  it("delivers a limit refusal to the network's current lobby with the current name, long after the command that created the tracker", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const network = fakeNetwork("net-limitnotify-1", "Libera", 44, new FakeIrc());
    const client = fakeClient("arthur", [network]);

    const invokingChan = fakeChan(9);
    commands.get("notify")!.input(client, { network, chan: invokingChan }, "notify", ["add", "alice"]);

    // Simulate time passing: the network gets renamed and its lobby channel
    // object changes before the backend ever refuses a subscription. This is
    // exactly the stale-capture scenario: onLimitReached is handed to
    // createTracker once, up front, and fires at an arbitrary later moment.
    network.name = "Libera Chat";
    network.lobby = fakeChan(44);

    trackerInstances[0].fireLimitReached("bob");

    const notification = client.sendMessage.mock.calls.find((c) => String(c[0]).includes("bob"));
    expect(notification).toBeDefined();
    expect(String(notification![0])).toContain("Libera Chat");
    expect(notification![1]).toBe(network.lobby);
    expect(notification![1]).not.toBe(invokingChan);
  });

  it("warns and skips push when a network has no lobby channel", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const push = vi.fn();
    const network = fakeNetwork("net-nolobby-1", "Libera", null, new FakeIrc());
    const client = fakeClient("arthur", [network], { manager: { webPush: { push } } });

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);
    const callsBeforeEvent = client.sendMessage.mock.calls.length;
    trackerInstances[0].fire("online", { nick: "alice" });

    expect(push).not.toHaveBeenCalled();
    // No lobby to deliver the message into either — dropped, not sent
    // anywhere, but still logged rather than silently lost.
    expect(client.sendMessage.mock.calls.length).toBe(callsBeforeEvent);
    expect(api.Logger.warn).toHaveBeenCalled();
  });

  it("reports a limit refusal with the server's limit", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const network = fakeNetwork("net-limit-1", "Libera", 1, new FakeIrc());
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);
    trackerInstances[0].setNextWatchResult({ ok: false, reason: "limit", limit: 5 });
    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "bob"]);

    const lastMessage = String(client.sendMessage.mock.calls.at(-1)![0]);
    expect(lastMessage).toContain("5");
    expect(lastMessage).toContain("bob");
  });

  it("reports a stopped tracker honestly, without mentioning a limit", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const network = fakeNetwork("net-stopped-1", "Libera", 1, new FakeIrc());
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);
    trackerInstances[0].setNextWatchResult({ ok: false, reason: "stopped" });
    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "bob"]);

    const lastMessage = String(client.sendMessage.mock.calls.at(-1)![0]);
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

    const network = fakeNetwork("net-savefail-1", "Libera", 1, new FakeIrc());
    const client = fakeClient("arthur", [network]);

    expect(() =>
      commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]),
    ).not.toThrow();

    const lastMessage = String(client.sendMessage.mock.calls.at(-1)![0]);
    expect(lastMessage).toContain("could not be saved");
    expect(api.Logger.error).toHaveBeenCalled();
  });

  it("tells the user a removal failed to save instead of crashing or staying silent", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const network = fakeNetwork("net-savefail-2", "Libera", 1, new FakeIrc());
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);

    storeOverrides.remove = () => {
      throw new Error("disk full");
    };

    expect(() =>
      commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["rm", "alice"]),
    ).not.toThrow();

    const lastMessage = String(client.sendMessage.mock.calls.at(-1)![0]);
    expect(lastMessage).toContain("could not be saved");
    expect(api.Logger.error).toHaveBeenCalled();
  });

  it("reverts a watch that failed to persist at the next reconnect, not at the next restart", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const irc = new FakeIrc();
    const network = fakeNetwork("net-revert-add-1", "Libera", 1, irc);
    const client = fakeClient("arthur", [network]);

    storeOverrides.add = () => {
      throw new Error("disk full");
    };

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);
    // In memory the watch went through even though the store write failed.
    expect(trackerInstances[0].watch).toHaveBeenCalledWith("alice");

    delete storeOverrides.add;
    vi.useFakeTimers();
    irc.fire("server options", {});
    vi.runAllTimers();
    vi.useRealTimers();

    // The rebuild reseeds from the store, which never actually got "alice".
    expect(trackerInstances).toHaveLength(2);
    expect(trackerInstances[1].watch).not.toHaveBeenCalledWith("alice");
  });

  it("an unwatch that failed to persist is undone by reappearing at the next reconnect", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const irc = new FakeIrc();
    const network = fakeNetwork("net-revert-rm-1", "Libera", 1, irc);
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);

    storeOverrides.remove = () => {
      throw new Error("disk full");
    };
    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["rm", "alice"]);
    // In memory the unwatch went through even though the store write failed.
    expect(trackerInstances[0].unwatch).toHaveBeenCalledWith("alice");

    delete storeOverrides.remove;
    vi.useFakeTimers();
    irc.fire("server options", {});
    vi.runAllTimers();
    vi.useRealTimers();

    // The rebuild reseeds from the store, which still has "alice" — the
    // failed removal never actually took effect there.
    expect(trackerInstances).toHaveLength(2);
    expect(trackerInstances[1].watch).toHaveBeenCalledWith("alice");
  });

  it("starts an empty tracker rather than crashing when the saved list can't be read", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    storeOverrides.list = () => {
      throw new Error("permission denied");
    };

    const network = fakeNetwork("net-loadfail-1", "Libera", 1, new FakeIrc());
    const client = fakeClient("arthur", [network]);

    expect(() =>
      commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["list"]),
    ).not.toThrow();

    expect(api.Logger.error).toHaveBeenCalled();
    expect(
      client.sendMessage.mock.calls.some((c) => String(c[0]).toLowerCase().includes("not watching")),
    ).toBe(true);
  });

  it("rebuilds the tracker every time ISUPPORT is (re)parsed, not just the first", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const irc = new FakeIrc();
    const network = fakeNetwork("net-rebuild-1", "Libera", 1, irc);
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);
    expect(trackerInstances).toHaveLength(1);

    vi.useFakeTimers();

    // First "server options" (fired once ISUPPORT for the new session has
    // actually been parsed, unlike "registered" which fires before any of
    // it arrives): ISUPPORT may not have been known at creation time, so
    // this rebuilds — the old tracker is stopped, a fresh one is built and
    // reseeded from the store.
    irc.fire("server options", {});
    vi.runAllTimers();
    expect(trackerInstances[0].stop).toHaveBeenCalledTimes(1);
    expect(trackerInstances).toHaveLength(2);
    expect(trackerInstances[1].watch).toHaveBeenCalledWith("alice");

    // A later "server options" rebuilds again, unconditionally — ISUPPORT
    // can genuinely change after the first reconnect too (a server upgrade,
    // an edit to a different host, a round-robin pool), and re-deriving the
    // backend only once would leave a later change pinned forever.
    irc.fire("server options", {});
    vi.runAllTimers();
    expect(trackerInstances[1].stop).toHaveBeenCalledTimes(1);
    expect(trackerInstances).toHaveLength(3);
    expect(trackerInstances[2].watch).toHaveBeenCalledWith("alice");

    vi.useRealTimers();
  });

  it("debounces a burst of several ISUPPORT lines into a single rebuild", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const irc = new FakeIrc();
    const network = fakeNetwork("net-debounce-1", "Libera", 1, irc);
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);
    expect(trackerInstances).toHaveLength(1);

    vi.useFakeTimers();

    // A server typically sends several 005 lines in one burst; each fires
    // "server options" again before the previous rebuild had a chance to
    // run. Only the last one should actually trigger a rebuild.
    irc.fire("server options", {});
    irc.fire("server options", {});
    irc.fire("server options", {});
    vi.runAllTimers();

    expect(trackerInstances[0].stop).toHaveBeenCalledTimes(1);
    expect(trackerInstances).toHaveLength(2);

    vi.useRealTimers();
  });

  it("rebuilds immediately when a command finds the network's irc object has changed", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const ircA = new FakeIrc();
    const network = fakeNetwork("net-swap-1", "Libera", 1, ircA);
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);
    expect(trackerInstances).toHaveLength(1);
    const first = trackerInstances[0];

    // Nothing in this Lounge version is known to swap `.irc` (see the
    // comment on ensureNetworkTracker), but the guard must hold regardless:
    // a command that finds a different irc object rebuilds right away,
    // rather than waiting for a "registered" that may already have fired on
    // the new object before this command ever ran.
    const ircB = new FakeIrc();
    network.irc = ircB;

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["list"]);

    expect(first.stop).toHaveBeenCalledTimes(1);
    expect(trackerInstances).toHaveLength(2);
    expect(trackerInstances[1].irc).toBe(ircB);
    expect(trackerInstances[1].watch).toHaveBeenCalledWith("alice");
  });

  it("suspends the tracker when the network closes", () => {
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const irc = new FakeIrc();
    const network = fakeNetwork("net-close-1", "Libera", 1, irc);
    const client = fakeClient("arthur", [network]);

    commands.get("notify")!.input(client, { network, chan: fakeChan(1) }, "notify", ["add", "alice"]);
    const tracker = trackerInstances[0];

    irc.fire("close", {});
    expect(tracker.suspend).toHaveBeenCalledTimes(1);
  });
});
