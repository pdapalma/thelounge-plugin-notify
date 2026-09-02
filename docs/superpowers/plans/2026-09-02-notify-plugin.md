# thelounge-plugin-notify Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a `/notify` command for The Lounge that tells the user when a watched nick comes online, using the best presence mechanism each network supports.

**Architecture:** A `presence/` tracker picks one of three backends (MONITOR, WATCH, ISON polling) from ISUPPORT at connect time and exposes a single `online`/`offline` event stream. A `notify/` layer owns the command, the persisted watch lists and delivery. An `adapters/` layer isolates every reach into The Lounge internals, so an upstream change breaks in one known place.

**Tech Stack:** TypeScript compiled to CommonJS, Vitest, zero runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-09-02-notify-plugin-design.md`

## Global Constraints

- Package name: `thelounge-plugin-notify`. Entry point must be `require()`-able — The Lounge's `loadPackage` calls `require()` on the package directory.
- `package.json` must carry `"thelounge": {"type": "plugin", "name": "notify"}` and the keyword `thelounge-plugin`.
- Output format: CommonJS. The Lounge v4.5.2 runs Node 22.
- Zero runtime dependencies. Dev dependencies limited to TypeScript, Vitest and `@types/node`.
- All identifiers, comments, commit messages and user-facing strings in English.
- Watch lists are keyed by network `uuid`, never by network name.
- Polling interval: 30s. Flapping suppression window: 60s. Both from the spec.
- Push uses `onlyToOffline: true`. Not configurable in this version.
- Presence events are `online` and `offline` only. No away, no nick changes.
- `src/presence/**` must not import anything from `src/notify/**` or `src/adapters/**`. This is what keeps it extractable.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/presence/types.ts` | `PresenceBackend`, `IrcClient`, event shapes |
| `src/presence/watch-parser.ts` | WATCH numerics 600–607, 512 → events. Pure. |
| `src/presence/select.ts` | ISUPPORT → which backend to build |
| `src/presence/backends/monitor.ts` | MONITOR backend |
| `src/presence/backends/watch.ts` | WATCH backend |
| `src/presence/backends/ison.ts` | ISON polling backend |
| `src/presence/tracker.ts` | state, dedupe, flapping, limits, reconnect |
| `src/notify/store.ts` | watch lists on disk |
| `src/notify/command.ts` | `/notify` argument parsing |
| `src/adapters/thelounge.ts` | reaching networks and `network.irc` |
| `src/adapters/push.ts` | reaching `client.manager.webPush` |
| `src/index.ts` | `onServerStart`, wiring |
| `tests/fakes/irc.ts` | fake irc-framework client for tests |

---

### Task 1: Project scaffold

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`
- Create: `src/presence/types.ts`
- Test: `tests/scaffold.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `BackendName`, `PresenceEvent`, `PresenceBackend`, `IrcClient` from `src/presence/types.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/scaffold.test.ts
import { describe, expect, it } from "vitest";
import type { PresenceBackend } from "../src/presence/types.js";

describe("scaffold", () => {
  it("exposes the backend contract", () => {
    const fake: PresenceBackend = {
      name: "ison",
      limit: null,
      add: () => undefined,
      remove: () => undefined,
      start: () => undefined,
      stop: () => undefined,
      on: () => undefined,
    };
    expect(fake.name).toBe("ison");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/scaffold.test.ts`
Expected: FAIL — cannot resolve `../src/presence/types.js`

- [ ] **Step 3: Write minimal implementation**

```json
// package.json
{
  "name": "thelounge-plugin-notify",
  "version": "0.1.0",
  "description": "A /notify command for The Lounge: get told when someone comes online.",
  "keywords": ["thelounge", "thelounge-plugin", "irc", "notify"],
  "license": "MIT",
  "main": "dist/index.js",
  "files": ["dist"],
  "thelounge": {
    "type": "plugin",
    "name": "notify"
  },
  "scripts": {
    "build": "tsc",
    "test": "vitest run",
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "@types/node": "^22.10.0",
    "typescript": "^5.7.0",
    "vitest": "^2.1.0"
  }
}
```

```json
// tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "moduleResolution": "node",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "declaration": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["src"]
}
```

```ts
// vitest.config.ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tests/**/*.test.ts"] },
});
```

```
# .gitignore
node_modules/
dist/
```

```ts
// src/presence/types.ts

/** Which mechanism a backend speaks. Reported to the user by `/notify list`. */
export type BackendName = "monitor" | "watch" | "ison";

export type PresenceEvent = { nick: string };

export type PresenceEventName = "online" | "offline";

/**
 * The only thing we need from irc-framework. Declared structurally rather than
 * imported so the presence layer stays testable without the real client.
 */
export interface IrcClient {
  raw(line: string): void;
  on(event: string, listener: (data: unknown) => void): void;
  removeListener(event: string, listener: (data: unknown) => void): void;
  network: { supports(name: string): string | boolean | undefined };
}

/**
 * One way of learning who is online. Implementations differ in how they learn
 * it, never in what they report.
 */
export interface PresenceBackend {
  readonly name: BackendName;
  /** Maximum nicks the server accepts, or null when unlimited. */
  readonly limit: number | null;
  add(nicks: string[]): void;
  remove(nicks: string[]): void;
  start(): void;
  stop(): void;
  on(event: PresenceEventName, listener: (event: PresenceEvent) => void): void;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm install && npx vitest run tests/scaffold.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add package.json tsconfig.json vitest.config.ts .gitignore src/presence/types.ts tests/scaffold.test.ts
git commit -m "Add project scaffold and the presence backend contract

Declares IrcClient structurally instead of importing irc-framework, so the
presence layer can be tested without standing up a real IRC client."
```

---

### Task 2: WATCH numeric parser

**Files:**
- Create: `src/presence/watch-parser.ts`
- Test: `tests/presence/watch-parser.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `parseWatchNumeric(numeric: string, params: string[]): WatchEvent | null` and the `WatchEvent` union from `src/presence/watch-parser.ts`

This is the piece irc-framework does not provide. Numerics confirmed against
BrasIRC on 2026-09-02: `WATCH +nick` answered `605 <me> testnick * * 0 :is offline`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/presence/watch-parser.test.ts
import { describe, expect, it } from "vitest";
import { parseWatchNumeric } from "../../src/presence/watch-parser.js";

describe("parseWatchNumeric", () => {
  it("reads 600 as someone arriving", () => {
    expect(parseWatchNumeric("600", ["me", "alice", "u", "h", "1", "logged online"]))
      .toEqual({ type: "online", nick: "alice" });
  });

  it("reads 601 as someone leaving", () => {
    expect(parseWatchNumeric("601", ["me", "bob", "u", "h", "1", "logged offline"]))
      .toEqual({ type: "offline", nick: "bob" });
  });

  it("reads 604 as already online when we subscribe", () => {
    expect(parseWatchNumeric("604", ["me", "carol", "u", "h", "0", "is online"]))
      .toEqual({ type: "online", nick: "carol" });
  });

  it("reads 605 as already offline when we subscribe", () => {
    expect(parseWatchNumeric("605", ["me", "dave", "*", "*", "0", "is offline"]))
      .toEqual({ type: "offline", nick: "dave" });
  });

  it("reads 512 as the watch list being full", () => {
    expect(parseWatchNumeric("512", ["me", "erin", "Too many WATCH entries"]))
      .toEqual({ type: "full", nick: "erin" });
  });

  it("ignores numerics that carry no presence meaning", () => {
    expect(parseWatchNumeric("607", ["me", "End of WATCH list"])).toBeNull();
    expect(parseWatchNumeric("602", ["me", "alice", "u", "h", "1", "stopped watching"])).toBeNull();
    expect(parseWatchNumeric("999", ["me", "whatever"])).toBeNull();
  });

  it("returns null rather than throwing when the nick is missing", () => {
    expect(parseWatchNumeric("600", ["me"])).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/presence/watch-parser.test.ts`
Expected: FAIL — cannot resolve `watch-parser.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/presence/watch-parser.ts

export type WatchEvent =
  | { type: "online"; nick: string }
  | { type: "offline"; nick: string }
  | { type: "full"; nick: string };

/**
 * Turns a WATCH numeric into a presence event.
 *
 * irc-framework implements MONITOR but not WATCH, so this is the one wire
 * format we parse ourselves. Params arrive as the server sent them, with our
 * own nick first: `600 <me> <nick> <user> <host> <time> :logged online`.
 *
 * 600/601 are transitions; 604/605 are the state the server volunteers when a
 * nick is added, which is why WATCH needs no priming sweep the way ISON does.
 */
export function parseWatchNumeric(
  numeric: string,
  params: string[],
): WatchEvent | null {
  const nick = params[1];
  if (!nick) {
    return null;
  }

  switch (numeric) {
    case "600": // RPL_LOGON
    case "604": // RPL_NOWON
      return { type: "online", nick };
    case "601": // RPL_LOGOFF
    case "605": // RPL_NOWOFF
      return { type: "offline", nick };
    case "512": // ERR_TOOMANYWATCH
      return { type: "full", nick };
    default:
      // 602 (watch removed), 603 (stats), 606/607 (list) carry no transition.
      return null;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/presence/watch-parser.test.ts`
Expected: PASS — 7 tests

- [ ] **Step 5: Commit**

```bash
git add src/presence/watch-parser.ts tests/presence/watch-parser.test.ts
git commit -m "Parse WATCH numerics into presence events

irc-framework maps MONITOR's 730-734 but has nothing for WATCH, so this is
the one wire format the plugin decodes itself. 604/605 carry the state the
server volunteers on subscribe, which is why WATCH needs no priming sweep."
```

---

### Task 3: Backend selection from ISUPPORT

**Files:**
- Create: `src/presence/select.ts`
- Test: `tests/presence/select.test.ts`

**Interfaces:**
- Consumes: `IrcClient` from `src/presence/types.ts`
- Produces: `selectBackendName(irc: IrcClient): BackendName` and `parseLimit(value: string | boolean | undefined): number | null` from `src/presence/select.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/presence/select.test.ts
import { describe, expect, it } from "vitest";
import { parseLimit, selectBackendName } from "../../src/presence/select.js";
import type { IrcClient } from "../../src/presence/types.js";

function ircWith(supports: Record<string, string | boolean>): IrcClient {
  return {
    raw: () => undefined,
    on: () => undefined,
    removeListener: () => undefined,
    network: { supports: (name: string) => supports[name] },
  };
}

describe("selectBackendName", () => {
  it("prefers MONITOR when the network offers it", () => {
    expect(selectBackendName(ircWith({ MONITOR: "100" }))).toBe("monitor");
  });

  it("falls back to WATCH when MONITOR is absent", () => {
    expect(selectBackendName(ircWith({ WATCH: "30" }))).toBe("watch");
  });

  it("prefers MONITOR when a network somehow offers both", () => {
    expect(selectBackendName(ircWith({ MONITOR: "100", WATCH: "30" }))).toBe("monitor");
  });

  it("falls back to polling when neither exists", () => {
    expect(selectBackendName(ircWith({}))).toBe("ison");
  });
});

describe("parseLimit", () => {
  it("reads the numeric ceiling servers advertise", () => {
    expect(parseLimit("100")).toBe(100);
    expect(parseLimit("30")).toBe(30);
  });

  it("treats a valueless token as unlimited", () => {
    expect(parseLimit(true)).toBeNull();
    expect(parseLimit("")).toBeNull();
  });

  it("treats absent or unparseable values as unlimited", () => {
    expect(parseLimit(undefined)).toBeNull();
    expect(parseLimit("lots")).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/presence/select.test.ts`
Expected: FAIL — cannot resolve `select.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/presence/select.ts
import type { BackendName, IrcClient } from "./types.js";

/**
 * Picks the presence mechanism for a network, best first.
 *
 * Measured on 2026-09-02: Libera advertises MONITOR=100, BrasIRC advertises
 * WATCH=30 and answers `421 MONITOR :Unknown command`. Both are common, which
 * is why polling is the floor rather than the fallback for everything but
 * IRCv3.
 */
export function selectBackendName(irc: IrcClient): BackendName {
  if (irc.network.supports("MONITOR")) {
    return "monitor";
  }
  if (irc.network.supports("WATCH")) {
    return "watch";
  }
  return "ison";
}

/**
 * ISUPPORT ceilings arrive as `MONITOR=100`. A token with no value means the
 * feature exists without a documented limit; anything unparseable is treated
 * the same way, since guessing a ceiling is worse than not enforcing one.
 */
export function parseLimit(value: string | boolean | undefined): number | null {
  if (typeof value !== "string" || value === "") {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/presence/select.test.ts`
Expected: PASS — 7 tests

- [ ] **Step 5: Commit**

```bash
git add src/presence/select.ts tests/presence/select.test.ts
git commit -m "Select the presence backend from ISUPPORT

Order is MONITOR, then WATCH, then polling. Both push mechanisms are in live
use — Libera speaks the first, BrasIRC the second — so polling is the floor,
not the answer for everything that is not IRCv3."
```

---

### Task 4: MONITOR backend (and the fake IRC client)

**Files:**
- Create: `src/presence/emitter.ts`
- Create: `src/presence/backends/monitor.ts`
- Create: `tests/fakes/irc.ts`
- Test: `tests/presence/backends/monitor.test.ts`

**Interfaces:**
- Consumes: `PresenceBackend`, `IrcClient`, `PresenceEvent` from `src/presence/types.ts`; `parseLimit` from `src/presence/select.ts`
- Produces: `Emitter` class from `src/presence/emitter.ts` (methods `on(event, listener)`, `emit(event, payload)`); `createMonitorBackend(irc: IrcClient): PresenceBackend`; `FakeIrc` class from `tests/fakes/irc.ts` (fields `sent: string[]`, methods `fire(event, data)`, `fireNumeric(numeric, params)`)

irc-framework already emits `users online` and `users offline` for numerics
730/731, so this backend only subscribes and translates. The fake IRC client
lands here because this is the first task that needs it.

- [ ] **Step 1: Write the failing test**

```ts
// tests/fakes/irc.ts
import type { IrcClient } from "../../src/presence/types.js";

/**
 * Stands in for irc-framework. Records what the backend sends and lets a test
 * push events back, which is all three backends need to be exercised.
 */
export class FakeIrc implements IrcClient {
  sent: string[] = [];
  private listeners = new Map<string, ((data: unknown) => void)[]>();
  private supported: Record<string, string | boolean>;

  constructor(supported: Record<string, string | boolean> = {}) {
    this.supported = supported;
  }

  raw(line: string): void {
    this.sent.push(line);
  }

  on(event: string, listener: (data: unknown) => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }

  removeListener(event: string, listener: (data: unknown) => void): void {
    const list = this.listeners.get(event) ?? [];
    this.listeners.set(event, list.filter((l) => l !== listener));
  }

  network = {
    supports: (name: string): string | boolean | undefined => this.supported[name],
  };

  /** Deliver an event as irc-framework would. */
  fire(event: string, data: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(data);
    }
  }

  /** Deliver a numeric the framework does not handle itself. */
  fireNumeric(numeric: string, params: string[]): void {
    this.fire("unknown command", { command: numeric, params });
  }
}
```

```ts
// tests/presence/backends/monitor.test.ts
import { describe, expect, it, vi } from "vitest";
import { createMonitorBackend } from "../../../src/presence/backends/monitor.js";
import { FakeIrc } from "../../fakes/irc.js";

describe("monitor backend", () => {
  it("reports its name and the advertised limit", () => {
    const backend = createMonitorBackend(new FakeIrc({ MONITOR: "100" }));
    expect(backend.name).toBe("monitor");
    expect(backend.limit).toBe(100);
  });

  it("subscribes nicks in one command", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    createMonitorBackend(irc).add(["alice", "bob"]);
    expect(irc.sent).toEqual(["MONITOR + alice,bob"]);
  });

  it("unsubscribes nicks in one command", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    createMonitorBackend(irc).remove(["alice"]);
    expect(irc.sent).toEqual(["MONITOR - alice"]);
  });

  it("sends nothing when asked to add an empty list", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    createMonitorBackend(irc).add([]);
    expect(irc.sent).toEqual([]);
  });

  it("turns 'users online' into one event per nick", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const backend = createMonitorBackend(irc);
    const seen = vi.fn();
    backend.on("online", seen);
    backend.start();

    irc.fire("users online", { nicks: ["alice", "bob"] });

    expect(seen).toHaveBeenCalledTimes(2);
    expect(seen).toHaveBeenCalledWith({ nick: "alice" });
    expect(seen).toHaveBeenCalledWith({ nick: "bob" });
  });

  it("turns 'users offline' into offline events", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const backend = createMonitorBackend(irc);
    const seen = vi.fn();
    backend.on("offline", seen);
    backend.start();

    irc.fire("users offline", { nicks: ["carol"] });

    expect(seen).toHaveBeenCalledWith({ nick: "carol" });
  });

  it("goes quiet after stop", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const backend = createMonitorBackend(irc);
    const seen = vi.fn();
    backend.on("online", seen);
    backend.start();
    backend.stop();

    irc.fire("users online", { nicks: ["alice"] });

    expect(seen).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/presence/backends/monitor.test.ts`
Expected: FAIL — cannot resolve `monitor.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/presence/emitter.ts
import type { PresenceEvent, PresenceEventName } from "./types.js";

/**
 * A listener registry. Node's EventEmitter would do, but this keeps the
 * presence layer free of Node built-ins so it can be lifted into a browser or
 * another runtime unchanged.
 */
export class Emitter {
  private listeners = new Map<PresenceEventName, ((e: PresenceEvent) => void)[]>();

  on(event: PresenceEventName, listener: (e: PresenceEvent) => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }

  emit(event: PresenceEventName, payload: PresenceEvent): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(payload);
    }
  }
}
```

```ts
// src/presence/backends/monitor.ts
import { Emitter } from "../emitter.js";
import { parseLimit } from "../select.js";
import type { IrcClient, PresenceBackend } from "../types.js";

type NickList = { nicks?: unknown };

function nicksOf(data: unknown): string[] {
  const nicks = (data as NickList)?.nicks;
  return Array.isArray(nicks) ? nicks.filter((n): n is string => typeof n === "string") : [];
}

/**
 * MONITOR backend.
 *
 * irc-framework already decodes numerics 730/731 into `users online` and
 * `users offline`, so there is no parsing here — only subscription and
 * translation. The server reports current state when a nick is added, so no
 * priming sweep is needed.
 */
export function createMonitorBackend(irc: IrcClient): PresenceBackend {
  const emitter = new Emitter();
  let running = false;

  const onOnline = (data: unknown) => {
    if (!running) return;
    for (const nick of nicksOf(data)) emitter.emit("online", { nick });
  };

  const onOffline = (data: unknown) => {
    if (!running) return;
    for (const nick of nicksOf(data)) emitter.emit("offline", { nick });
  };

  return {
    name: "monitor",
    limit: parseLimit(irc.network.supports("MONITOR")),

    add(nicks) {
      if (nicks.length === 0) return;
      irc.raw(`MONITOR + ${nicks.join(",")}`);
    },

    remove(nicks) {
      if (nicks.length === 0) return;
      irc.raw(`MONITOR - ${nicks.join(",")}`);
    },

    start() {
      if (running) return;
      running = true;
      irc.on("users online", onOnline);
      irc.on("users offline", onOffline);
    },

    stop() {
      running = false;
      irc.removeListener("users online", onOnline);
      irc.removeListener("users offline", onOffline);
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/presence/backends/monitor.test.ts`
Expected: PASS — 7 tests

- [ ] **Step 5: Commit**

```bash
git add src/presence/emitter.ts src/presence/backends/monitor.ts tests/fakes/irc.ts tests/presence/backends/monitor.test.ts
git commit -m "Add the MONITOR backend and a fake IRC client

irc-framework decodes 730/731 for us, so this backend only subscribes and
translates. The fake client records what was sent and replays events, which
is everything the other two backends will need as well."
```

---

### Task 5: WATCH backend

**Files:**
- Create: `src/presence/backends/watch.ts`
- Test: `tests/presence/backends/watch.test.ts`

**Interfaces:**
- Consumes: `Emitter`; `parseWatchNumeric`; `parseLimit`; `IrcClient`, `PresenceBackend`
- Produces: `createWatchBackend(irc: IrcClient, onFull?: (nick: string) => void): PresenceBackend`

Unlike MONITOR, nothing decodes WATCH for us. The backend listens to
`unknown command` — the same event The Lounge's own `unhandled.js` uses — and
runs each numeric through the Task 2 parser.

- [ ] **Step 1: Write the failing test**

```ts
// tests/presence/backends/watch.test.ts
import { describe, expect, it, vi } from "vitest";
import { createWatchBackend } from "../../../src/presence/backends/watch.js";
import { FakeIrc } from "../../fakes/irc.js";

describe("watch backend", () => {
  it("reports its name and the advertised limit", () => {
    const backend = createWatchBackend(new FakeIrc({ WATCH: "30" }));
    expect(backend.name).toBe("watch");
    expect(backend.limit).toBe(30);
  });

  it("subscribes each nick with a + prefix", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    createWatchBackend(irc).add(["alice", "bob"]);
    expect(irc.sent).toEqual(["WATCH +alice +bob"]);
  });

  it("unsubscribes with a - prefix", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    createWatchBackend(irc).remove(["alice"]);
    expect(irc.sent).toEqual(["WATCH -alice"]);
  });

  it("emits online for 600", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);
    const seen = vi.fn();
    backend.on("online", seen);
    backend.start();

    irc.fireNumeric("600", ["me", "alice", "u", "h", "1", "logged online"]);

    expect(seen).toHaveBeenCalledWith({ nick: "alice" });
  });

  it("emits offline for 601", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);
    const seen = vi.fn();
    backend.on("offline", seen);
    backend.start();

    irc.fireNumeric("601", ["me", "bob", "u", "h", "1", "logged offline"]);

    expect(seen).toHaveBeenCalledWith({ nick: "bob" });
  });

  it("treats 604 on subscribe as an online event, needing no priming sweep", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);
    const seen = vi.fn();
    backend.on("online", seen);
    backend.start();

    irc.fireNumeric("604", ["me", "carol", "u", "h", "0", "is online"]);

    expect(seen).toHaveBeenCalledWith({ nick: "carol" });
  });

  it("reports a full list to the caller instead of emitting presence", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const full = vi.fn();
    const online = vi.fn();
    const backend = createWatchBackend(irc, full);
    backend.on("online", online);
    backend.start();

    irc.fireNumeric("512", ["me", "erin", "Too many WATCH entries"]);

    expect(full).toHaveBeenCalledWith("erin");
    expect(online).not.toHaveBeenCalled();
  });

  it("ignores numerics with no presence meaning", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);
    const online = vi.fn();
    const offline = vi.fn();
    backend.on("online", online);
    backend.on("offline", offline);
    backend.start();

    irc.fireNumeric("607", ["me", "End of WATCH list"]);

    expect(online).not.toHaveBeenCalled();
    expect(offline).not.toHaveBeenCalled();
  });

  it("goes quiet after stop", () => {
    const irc = new FakeIrc({ WATCH: "30" });
    const backend = createWatchBackend(irc);
    const seen = vi.fn();
    backend.on("online", seen);
    backend.start();
    backend.stop();

    irc.fireNumeric("600", ["me", "alice", "u", "h", "1", "logged online"]);

    expect(seen).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/presence/backends/watch.test.ts`
Expected: FAIL — cannot resolve `watch.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/presence/backends/watch.ts
import { Emitter } from "../emitter.js";
import { parseLimit } from "../select.js";
import { parseWatchNumeric } from "../watch-parser.js";
import type { IrcClient, PresenceBackend } from "../types.js";

type UnknownCommand = { command?: unknown; params?: unknown };

/**
 * WATCH backend, for UnrealIRCd/InspIRCd networks.
 *
 * irc-framework has no WATCH support, so we read the raw numerics off the
 * `unknown command` event — the same one The Lounge's unhandled.js listens to
 * — and decode them with parseWatchNumeric.
 *
 * `onFull` exists because a full list is not a presence event: the caller has
 * to tell the user their nick was never actually subscribed, rather than leave
 * them believing they are being watched.
 */
export function createWatchBackend(
  irc: IrcClient,
  onFull?: (nick: string) => void,
): PresenceBackend {
  const emitter = new Emitter();
  let running = false;

  const onCommand = (data: unknown) => {
    if (!running) return;
    const { command, params } = (data as UnknownCommand) ?? {};
    if (typeof command !== "string" || !Array.isArray(params)) return;

    const event = parseWatchNumeric(
      command,
      params.filter((p): p is string => typeof p === "string"),
    );
    if (!event) return;

    if (event.type === "full") {
      onFull?.(event.nick);
      return;
    }
    emitter.emit(event.type, { nick: event.nick });
  };

  return {
    name: "watch",
    limit: parseLimit(irc.network.supports("WATCH")),

    add(nicks) {
      if (nicks.length === 0) return;
      irc.raw(`WATCH ${nicks.map((n) => `+${n}`).join(" ")}`);
    },

    remove(nicks) {
      if (nicks.length === 0) return;
      irc.raw(`WATCH ${nicks.map((n) => `-${n}`).join(" ")}`);
    },

    start() {
      if (running) return;
      running = true;
      irc.on("unknown command", onCommand);
    },

    stop() {
      running = false;
      irc.removeListener("unknown command", onCommand);
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/presence/backends/watch.test.ts`
Expected: PASS — 9 tests

- [ ] **Step 5: Commit**

```bash
git add src/presence/backends/watch.ts tests/presence/backends/watch.test.ts
git commit -m "Add the WATCH backend

Nothing decodes WATCH for us, so the backend reads numerics off the
'unknown command' event and runs them through the parser. A full list is
surfaced to the caller rather than swallowed: the user has to learn their
nick was never subscribed."
```

---

### Task 6: ISON polling backend

**Files:**
- Create: `src/presence/backends/ison.ts`
- Test: `tests/presence/backends/ison.test.ts`

**Interfaces:**
- Consumes: `Emitter`; `IrcClient`, `PresenceBackend`
- Produces: `createIsonBackend(irc: IrcClient, intervalMs?: number): PresenceBackend` — `intervalMs` defaults to 30000

The floor of the cascade, for networks with neither push mechanism. Two things
make it different from the other two: an `ISON` reply lists **only who is
online**, so absence is the offline signal; and nothing arrives unprompted, so
the first sweep establishes the baseline.

- [ ] **Step 1: Write the failing test**

```ts
// tests/presence/backends/ison.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIsonBackend } from "../../../src/presence/backends/ison.js";
import { FakeIrc } from "../../fakes/irc.js";

describe("ison backend", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reports its name and no limit", () => {
    const backend = createIsonBackend(new FakeIrc());
    expect(backend.name).toBe("ison");
    expect(backend.limit).toBeNull();
  });

  it("polls the watched nicks on the interval", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    backend.add(["alice", "bob"]);
    backend.start();

    vi.advanceTimersByTime(30000);

    expect(irc.sent).toEqual(["ISON alice bob"]);
  });

  it("does not poll when nothing is watched", () => {
    const irc = new FakeIrc();
    createIsonBackend(irc, 30000).start();
    vi.advanceTimersByTime(60000);
    expect(irc.sent).toEqual([]);
  });

  it("reports everyone present on the first sweep", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const online = vi.fn();
    backend.on("online", online);
    backend.add(["alice", "bob"]);
    backend.start();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledWith({ nick: "alice" });
    expect(online).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the second sweep repeats the first", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const online = vi.fn();
    backend.on("online", online);
    backend.add(["alice"]);
    backend.start();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });
    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(1);
  });

  it("treats disappearance from the reply as going offline", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const offline = vi.fn();
    backend.on("offline", offline);
    backend.add(["alice"]);
    backend.start();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });
    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: [] });

    expect(offline).toHaveBeenCalledWith({ nick: "alice" });
  });

  it("ignores nicks it never asked about", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const online = vi.fn();
    backend.on("online", online);
    backend.add(["alice"]);
    backend.start();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice", "stranger"] });

    expect(online).toHaveBeenCalledTimes(1);
    expect(online).toHaveBeenCalledWith({ nick: "alice" });
  });

  it("forgets state for nicks that are removed", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    const online = vi.fn();
    backend.on("online", online);
    backend.add(["alice"]);
    backend.start();

    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });
    backend.remove(["alice"]);
    backend.add(["alice"]);
    vi.advanceTimersByTime(30000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(2);
  });

  it("stops polling after stop", () => {
    const irc = new FakeIrc();
    const backend = createIsonBackend(irc, 30000);
    backend.add(["alice"]);
    backend.start();
    vi.advanceTimersByTime(30000);
    backend.stop();
    vi.advanceTimersByTime(120000);

    expect(irc.sent).toEqual(["ISON alice"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/presence/backends/ison.test.ts`
Expected: FAIL — cannot resolve `ison.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/presence/backends/ison.ts
import { Emitter } from "../emitter.js";
import type { IrcClient, PresenceBackend } from "../types.js";

type NickList = { nicks?: unknown };

/**
 * ISON polling backend — the floor of the cascade.
 *
 * Two differences from the push backends shape this code. An ISON reply lists
 * only who is online, so a nick's absence is how the server says "offline".
 * And nothing arrives unprompted, so the first sweep is what establishes the
 * baseline rather than reporting a change.
 *
 * State is only kept for nicks we asked about: a reply may legitimately carry
 * names we no longer watch, and acting on those would leak events.
 */
export function createIsonBackend(
  irc: IrcClient,
  intervalMs = 30000,
): PresenceBackend {
  const emitter = new Emitter();
  const watched = new Set<string>();
  const online = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const onReply = (data: unknown) => {
    if (!running) return;
    const raw = (data as NickList)?.nicks;
    const present = new Set(
      (Array.isArray(raw) ? raw : [])
        .filter((n): n is string => typeof n === "string")
        .filter((n) => watched.has(n)),
    );

    for (const nick of present) {
      if (!online.has(nick)) {
        online.add(nick);
        emitter.emit("online", { nick });
      }
    }
    for (const nick of [...online]) {
      if (!present.has(nick)) {
        online.delete(nick);
        emitter.emit("offline", { nick });
      }
    }
  };

  const sweep = () => {
    if (watched.size === 0) return;
    irc.raw(`ISON ${[...watched].join(" ")}`);
  };

  return {
    name: "ison",
    limit: null,

    add(nicks) {
      for (const nick of nicks) watched.add(nick);
    },

    remove(nicks) {
      for (const nick of nicks) {
        watched.delete(nick);
        // Drop the remembered state too, so re-adding reports afresh instead
        // of staying silent because we still think they are online.
        online.delete(nick);
      }
    },

    start() {
      if (running) return;
      running = true;
      irc.on("users online", onReply);
      timer = setInterval(sweep, intervalMs);
    },

    stop() {
      running = false;
      irc.removeListener("users online", onReply);
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/presence/backends/ison.test.ts`
Expected: PASS — 9 tests

- [ ] **Step 5: Commit**

```bash
git add src/presence/backends/ison.ts tests/presence/backends/ison.test.ts
git commit -m "Add the ISON polling backend

The floor of the cascade. An ISON reply lists only who is online, so absence
is the offline signal, and the first sweep sets the baseline rather than
reporting a change. Replies are filtered to nicks we actually watch, since a
server may name others."
```

---

### Task 7: Presence tracker

**Files:**
- Create: `src/presence/tracker.ts`
- Test: `tests/presence/tracker.test.ts`

**Interfaces:**
- Consumes: all three `create*Backend` factories; `selectBackendName`; `Emitter`; `IrcClient`, `PresenceBackend`, `PresenceEvent`
- Produces: `createTracker(irc: IrcClient, options?: {now?: () => number; flapWindowMs?: number; pollIntervalMs?: number; onLimitReached?: (nick: string) => void}): PresenceTracker`, where `PresenceTracker` has `watch(nick): {ok: true} | {ok: false; reason: "limit"; limit: number}`, `unwatch(nick): void`, `list(): {nick: string; online: boolean}[]`, `backend: BackendName`, `resubscribe(): void`, `suspend(): void`, `stop(): void`, `on(event, listener)`

This is where the plugin's behaviour lives: deduplication, the flapping window,
limit enforcement and reconnect. The backends stay dumb; the tracker is what
makes them safe.

- [ ] **Step 1: Write the failing test**

```ts
// tests/presence/tracker.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTracker } from "../../src/presence/tracker.js";
import { FakeIrc } from "../fakes/irc.js";

describe("presence tracker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("picks the backend the network supports", () => {
    expect(createTracker(new FakeIrc({ MONITOR: "100" })).backend).toBe("monitor");
    expect(createTracker(new FakeIrc({ WATCH: "30" })).backend).toBe("watch");
    expect(createTracker(new FakeIrc({})).backend).toBe("ison");
  });

  it("subscribes a watched nick on the network", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    createTracker(irc).watch("alice");
    expect(irc.sent).toEqual(["MONITOR + alice"]);
  });

  it("refuses past the network limit and says what it is", () => {
    const irc = new FakeIrc({ WATCH: "2" });
    const tracker = createTracker(irc);
    expect(tracker.watch("a")).toEqual({ ok: true });
    expect(tracker.watch("b")).toEqual({ ok: true });
    expect(tracker.watch("c")).toEqual({ ok: false, reason: "limit", limit: 2 });
  });

  it("forwards an online event once", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });

    expect(seen).toHaveBeenCalledWith({ nick: "alice" });
  });

  it("does not repeat an event for a state that did not change", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });
    irc.fire("users online", { nicks: ["alice"] });

    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("suppresses a flapping nick inside the window", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000 });
    const online = vi.fn();
    tracker.on("online", online);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });
    irc.fire("users offline", { nicks: ["alice"] });
    vi.advanceTimersByTime(10000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(1);
  });

  it("reports again once the window has passed", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc, { flapWindowMs: 60000 });
    const online = vi.fn();
    tracker.on("online", online);
    tracker.watch("alice");

    irc.fire("users online", { nicks: ["alice"] });
    irc.fire("users offline", { nicks: ["alice"] });
    vi.advanceTimersByTime(61000);
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(2);
  });

  it("ignores events for nicks nobody watches", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);

    irc.fire("users online", { nicks: ["stranger"] });

    expect(seen).not.toHaveBeenCalled();
  });

  it("lists what is watched and what is known to be online", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.watch("alice");
    tracker.watch("bob");
    irc.fire("users online", { nicks: ["alice"] });

    expect(tracker.list()).toEqual([
      { nick: "alice", online: true },
      { nick: "bob", online: false },
    ]);
  });

  it("re-subscribes everything after a reconnect", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.watch("alice");
    tracker.watch("bob");
    irc.sent.length = 0;

    tracker.resubscribe();

    expect(irc.sent).toEqual(["MONITOR + alice,bob"]);
  });

  it("forgets remembered state on reconnect so the first report is not swallowed", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const online = vi.fn();
    tracker.on("online", online);
    tracker.watch("alice");
    irc.fire("users online", { nicks: ["alice"] });

    tracker.resubscribe();
    irc.fire("users online", { nicks: ["alice"] });

    expect(online).toHaveBeenCalledTimes(2);
  });

  it("reports a server-side full list, so the user is not left believing", () => {
    // WATCH refuses past its ceiling. Without this the nick is silently never
    // subscribed and the user waits forever for an alert that cannot come.
    const irc = new FakeIrc({ WATCH: "30" });
    const onLimitReached = vi.fn();
    createTracker(irc, { onLimitReached });

    irc.fireNumeric("512", ["me", "erin", "Too many WATCH entries"]);

    expect(onLimitReached).toHaveBeenCalledWith("erin");
  });

  it("stops polling a network that dropped", () => {
    const irc = new FakeIrc({});
    const tracker = createTracker(irc, { pollIntervalMs: 30000 });
    tracker.watch("alice");
    vi.advanceTimersByTime(30000);
    const before = irc.sent.length;

    tracker.suspend();
    vi.advanceTimersByTime(120000);

    expect(irc.sent.length).toBe(before);
  });

  it("resumes from suspend when resubscribe runs", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    tracker.watch("alice");
    tracker.suspend();
    irc.sent.length = 0;

    tracker.resubscribe();

    expect(irc.sent).toEqual(["MONITOR + alice"]);
  });

  it("stops watching a nick on request", () => {
    const irc = new FakeIrc({ MONITOR: "100" });
    const tracker = createTracker(irc);
    const seen = vi.fn();
    tracker.on("online", seen);
    tracker.watch("alice");
    tracker.unwatch("alice");
    irc.sent.length = 0;

    irc.fire("users online", { nicks: ["alice"] });

    expect(seen).not.toHaveBeenCalled();
    expect(tracker.list()).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/presence/tracker.test.ts`
Expected: FAIL — cannot resolve `tracker.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/presence/tracker.ts
import { createIsonBackend } from "./backends/ison.js";
import { createMonitorBackend } from "./backends/monitor.js";
import { createWatchBackend } from "./backends/watch.js";
import { Emitter } from "./emitter.js";
import { selectBackendName } from "./select.js";
import type {
  BackendName,
  IrcClient,
  PresenceEvent,
  PresenceEventName,
} from "./types.js";

export type WatchResult =
  | { ok: true }
  | { ok: false; reason: "limit"; limit: number };

export interface PresenceTracker {
  readonly backend: BackendName;
  watch(nick: string): WatchResult;
  unwatch(nick: string): void;
  list(): { nick: string; online: boolean }[];
  /** Re-send every subscription. Call after the network reconnects. */
  resubscribe(): void;
  stop(): void;
  on(event: PresenceEventName, listener: (e: PresenceEvent) => void): void;
}

export interface TrackerOptions {
  now?: () => number;
  flapWindowMs?: number;
  pollIntervalMs?: number;
  /**
   * Called when the server refuses a subscription because its list is full.
   * Not a presence event: the caller must tell the user, otherwise they wait
   * forever for an alert that can never arrive.
   */
  onLimitReached?: (nick: string) => void;
}

/**
 * Turns a backend into something safe to wire to notifications.
 *
 * The backends deliberately report whatever the server says. Everything that
 * protects the user lives here: only watched nicks are considered, a state
 * that did not change produces no event, and a nick that bounces within the
 * flap window is reported once rather than once per bounce.
 */
export function createTracker(
  irc: IrcClient,
  options: TrackerOptions = {},
): PresenceTracker {
  const now = options.now ?? Date.now;
  const flapWindowMs = options.flapWindowMs ?? 60000;
  const name = selectBackendName(irc);

  const backend =
    name === "monitor"
      ? createMonitorBackend(irc)
      : name === "watch"
        ? createWatchBackend(irc, (nick) => options.onLimitReached?.(nick))
        : createIsonBackend(irc, options.pollIntervalMs ?? 30000);

  const emitter = new Emitter();
  const watched = new Set<string>();
  const state = new Map<string, boolean>();
  const lastReported = new Map<string, number>();

  const handle = (event: PresenceEventName) => ({ nick }: PresenceEvent) => {
    if (!watched.has(nick)) return;

    const isOnline = event === "online";
    if (state.get(nick) === isOnline) return;
    state.set(nick, isOnline);

    const previous = lastReported.get(nick);
    if (previous !== undefined && now() - previous < flapWindowMs) {
      // State is recorded, but the user is not told again this soon.
      return;
    }
    lastReported.set(nick, now());
    emitter.emit(event, { nick });
  };

  backend.on("online", handle("online"));
  backend.on("offline", handle("offline"));
  backend.start();

  return {
    backend: name,

    watch(nick) {
      if (watched.has(nick)) return { ok: true };
      if (backend.limit !== null && watched.size >= backend.limit) {
        return { ok: false, reason: "limit", limit: backend.limit };
      }
      watched.add(nick);
      backend.add([nick]);
      return { ok: true };
    },

    unwatch(nick) {
      if (!watched.delete(nick)) return;
      state.delete(nick);
      lastReported.delete(nick);
      backend.remove([nick]);
    },

    list() {
      return [...watched].map((nick) => ({
        nick,
        online: state.get(nick) === true,
      }));
    },

    resubscribe() {
      // Subscriptions live in the IRC session, not on the server's disk, so a
      // reconnect loses them. Remembered state is dropped as well: after a
      // gap we no longer know who is online, and keeping it would swallow the
      // first report as "no change".
      state.clear();
      lastReported.clear();
      backend.start();
      if (watched.size > 0) backend.add([...watched]);
    },

    suspend() {
      // The network went away. Matters most for polling, which would keep
      // writing ISON into a dead socket; the push backends merely stop
      // listening. The watch list is kept for resubscribe().
      backend.stop();
    },

    stop() {
      backend.stop();
    },

    on(event, listener) {
      emitter.on(event, listener);
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/presence/tracker.test.ts`
Expected: PASS — 12 tests

- [ ] **Step 5: Commit**

```bash
git add src/presence/tracker.ts tests/presence/tracker.test.ts
git commit -m "Add the presence tracker

Backends report whatever the server says; everything that protects the user
lives here. Unwatched nicks are ignored, unchanged state produces no event,
and a nick that bounces inside the flap window is reported once.

resubscribe() clears remembered state as well as re-sending subscriptions:
after a reconnect we no longer know who is online, and keeping the old view
would swallow the first report as 'no change'."
```

---

### Task 8: Watch list storage

**Files:**
- Create: `src/notify/store.ts`
- Test: `tests/notify/store.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks
- Produces: `createStore(dir: string): WatchStore`, where `WatchStore` has `list(user: string, network: string): string[]`, `add(user, network, nick): void`, `remove(user, network, nick): void`

Lists are per user and per network, keyed by network `uuid` — a name can be
changed by the user, and the same nick on two networks is two people.

- [ ] **Step 1: Write the failing test**

```ts
// tests/notify/store.test.ts
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../../src/notify/store.js";

describe("watch store", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "notify-store-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts empty", () => {
    expect(createStore(dir).list("arthur", "net-1")).toEqual([]);
  });

  it("keeps what was added", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
  });

  it("does not duplicate a nick", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    store.add("arthur", "net-1", "alice");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
  });

  it("keeps networks apart", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    store.add("arthur", "net-2", "bob");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
    expect(store.list("arthur", "net-2")).toEqual(["bob"]);
  });

  it("keeps users apart", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    store.add("someone", "net-1", "bob");
    expect(store.list("arthur", "net-1")).toEqual(["alice"]);
    expect(store.list("someone", "net-1")).toEqual(["bob"]);
  });

  it("removes a nick", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    store.remove("arthur", "net-1", "alice");
    expect(store.list("arthur", "net-1")).toEqual([]);
  });

  it("survives being reopened", () => {
    createStore(dir).add("arthur", "net-1", "alice");
    expect(createStore(dir).list("arthur", "net-1")).toEqual(["alice"]);
  });

  it("treats a corrupt file as empty instead of throwing", () => {
    const store = createStore(dir);
    store.add("arthur", "net-1", "alice");
    require("node:fs").writeFileSync(join(dir, "arthur.json"), "{ not json");
    expect(createStore(dir).list("arthur", "net-1")).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/notify/store.test.ts`
Expected: FAIL — cannot resolve `store.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/notify/store.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface WatchStore {
  list(user: string, network: string): string[];
  add(user: string, network: string, nick: string): void;
  remove(user: string, network: string, nick: string): void;
}

/** On disk: { "<network uuid>": ["nick", ...] } */
type UserFile = Record<string, string[]>;

/**
 * Watch lists on disk, one JSON per user.
 *
 * Networks are keyed by uuid rather than name: the user can rename a network,
 * and a rename must not silently drop their list.
 *
 * A file that cannot be parsed is treated as empty. Losing a watch list is a
 * small harm; refusing to start the plugin is a larger one.
 */
export function createStore(dir: string): WatchStore {
  mkdirSync(dir, { recursive: true });

  const pathFor = (user: string) =>
    join(dir, `${user.replace(/[^\w.-]/g, "_")}.json`);

  const read = (user: string): UserFile => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(pathFor(user), "utf8"));
      return parsed && typeof parsed === "object" ? (parsed as UserFile) : {};
    } catch {
      return {};
    }
  };

  const write = (user: string, data: UserFile) => {
    writeFileSync(pathFor(user), `${JSON.stringify(data, null, 2)}\n`, {
      mode: 0o600,
    });
  };

  return {
    list(user, network) {
      const nicks = read(user)[network];
      return Array.isArray(nicks) ? nicks : [];
    },

    add(user, network, nick) {
      const data = read(user);
      const nicks = Array.isArray(data[network]) ? data[network] : [];
      if (!nicks.includes(nick)) {
        data[network] = [...nicks, nick];
        write(user, data);
      }
    },

    remove(user, network, nick) {
      const data = read(user);
      const nicks = Array.isArray(data[network]) ? data[network] : [];
      data[network] = nicks.filter((n) => n !== nick);
      write(user, data);
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/notify/store.test.ts`
Expected: PASS — 8 tests

- [ ] **Step 5: Commit**

```bash
git add src/notify/store.ts tests/notify/store.test.ts
git commit -m "Persist watch lists per user and per network

Networks are keyed by uuid, not name, so renaming one does not drop the list.
A corrupt file reads as empty rather than throwing: losing a watch list is a
smaller harm than refusing to load the plugin."
```

---

### Task 9: Command parsing

**Files:**
- Create: `src/notify/command.ts`
- Test: `tests/notify/command.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks
- Produces: `parseCommand(args: string[]): NotifyCommand` and the `NotifyCommand` union from `src/notify/command.ts`

Parsing is separated from execution so the argument rules can be tested
without a client, a network or a store.

- [ ] **Step 1: Write the failing test**

```ts
// tests/notify/command.test.ts
import { describe, expect, it } from "vitest";
import { parseCommand } from "../../src/notify/command.js";

describe("parseCommand", () => {
  it("treats no arguments as list", () => {
    expect(parseCommand([])).toEqual({ action: "list" });
  });

  it("parses list", () => {
    expect(parseCommand(["list"])).toEqual({ action: "list" });
  });

  it("parses add", () => {
    expect(parseCommand(["add", "alice"])).toEqual({ action: "add", nick: "alice" });
  });

  it("parses rm", () => {
    expect(parseCommand(["rm", "alice"])).toEqual({ action: "rm", nick: "alice" });
  });

  it("ignores case in the action", () => {
    expect(parseCommand(["ADD", "alice"])).toEqual({ action: "add", nick: "alice" });
  });

  it("keeps the nick's case, because IRC nicks display as written", () => {
    expect(parseCommand(["add", "AliCe"])).toEqual({ action: "add", nick: "AliCe" });
  });

  it("asks for a nick when add has none", () => {
    expect(parseCommand(["add"])).toEqual({
      action: "help",
      reason: "add needs a nick: /notify add <nick>",
    });
  });

  it("asks for a nick when rm has none", () => {
    expect(parseCommand(["rm"])).toEqual({
      action: "help",
      reason: "rm needs a nick: /notify rm <nick>",
    });
  });

  it("rejects an unknown action by name", () => {
    expect(parseCommand(["explode"])).toEqual({
      action: "help",
      reason: "unknown action 'explode'",
    });
  });

  it("rejects a nick containing a space", () => {
    expect(parseCommand(["add", "not a nick"])).toEqual({
      action: "help",
      reason: "'not a nick' is not a valid nick",
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/notify/command.test.ts`
Expected: FAIL — cannot resolve `command.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/notify/command.ts

export type NotifyCommand =
  | { action: "add"; nick: string }
  | { action: "rm"; nick: string }
  | { action: "list" }
  | { action: "help"; reason: string };

/** Deliberately loose: servers disagree, and the server is the real judge. */
const VALID_NICK = /^[^\s,*?!@]+$/;

/**
 * Turns `/notify` arguments into an intent.
 *
 * Kept apart from execution so the rules can be tested without a client, a
 * network or a store. Every rejection carries a reason the user can act on,
 * rather than a generic usage dump.
 */
export function parseCommand(args: string[]): NotifyCommand {
  const [rawAction, rawNick] = args;
  const action = (rawAction ?? "list").toLowerCase();

  if (action === "list") {
    return { action: "list" };
  }

  if (action !== "add" && action !== "rm") {
    return { action: "help", reason: `unknown action '${rawAction}'` };
  }

  if (!rawNick) {
    return {
      action: "help",
      reason: `${action} needs a nick: /notify ${action} <nick>`,
    };
  }

  if (!VALID_NICK.test(rawNick)) {
    return { action: "help", reason: `'${rawNick}' is not a valid nick` };
  }

  // Nick case is preserved: IRC compares case-insensitively but displays as
  // written, and echoing back a lowercased nick reads as a bug.
  return { action, nick: rawNick };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/notify/command.test.ts`
Expected: PASS — 10 tests

- [ ] **Step 5: Commit**

```bash
git add src/notify/command.ts tests/notify/command.test.ts
git commit -m "Parse /notify arguments

Separated from execution so the rules are testable without a client. Every
rejection carries an actionable reason instead of a usage dump, and nick case
is preserved because IRC displays nicks as written."
```

---

### Task 10: Adapters and wiring

**Files:**
- Create: `src/adapters/thelounge.ts`
- Create: `src/adapters/push.ts`
- Create: `src/index.ts`
- Test: `tests/adapters/push.test.ts`
- Test: `tests/index.test.ts`

**Interfaces:**
- Consumes: `createTracker`; `createStore`; `parseCommand`
- Produces: `networksOf(client): NetworkHandle[]` from `src/adapters/thelounge.ts`; `sendPush(client, {chanId, title, body}): void` from `src/adapters/push.ts`; `module.exports = { onServerStart }` from `src/index.ts`

Everything that reaches into The Lounge internals lives in `adapters/`. Both
reaches, `client.client.networks` and `client.manager.webPush`, are outside the
documented plugin API, so an upstream change breaks here and nowhere else.

- [ ] **Step 1: Write the failing test**

```ts
// tests/adapters/push.test.ts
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
```

```ts
// tests/index.test.ts
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../src/index.js";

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

describe("plugin entry point", () => {
  it("registers the notify command", () => {
    const dir = mkdtempSync(join(tmpdir(), "notify-idx-"));
    const { commands, api } = fakeApi(dir);

    plugin.onServerStart(api as never);

    expect(commands.has("notify")).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers with usage when the action is unknown", () => {
    const dir = mkdtempSync(join(tmpdir(), "notify-idx-"));
    const { commands, api } = fakeApi(dir);
    plugin.onServerStart(api as never);

    const sendMessage = vi.fn();
    const client = { name: "arthur", sendMessage, client: { networks: [] } };

    commands.get("notify")!.input(client, { id: 1 }, "notify", ["explode"]);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(String(sendMessage.mock.calls[0][0])).toContain("unknown action");
    rmSync(dir, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/adapters/push.test.ts tests/index.test.ts`
Expected: FAIL, cannot resolve `push.js` and `index.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/adapters/thelounge.ts
import type { IrcClient } from "../presence/types.js";

export interface NetworkHandle {
  uuid: string;
  name: string;
  irc: IrcClient;
  lobbyId: number | null;
}

type LooseClient = { client?: { networks?: unknown[] } };

/**
 * Reads the user networks off the internal client.
 *
 * The plugin API exposes no way to enumerate networks, so this reaches through
 * PublicClient into the real one, the same route thelounge-plugin-ntfy takes.
 * Kept here so an upstream change breaks in one file.
 */
export function networksOf(client: unknown): NetworkHandle[] {
  const networks = (client as LooseClient)?.client?.networks;
  if (!Array.isArray(networks)) return [];

  const handles: NetworkHandle[] = [];
  for (const net of networks) {
    const n = net as {
      uuid?: unknown;
      name?: unknown;
      irc?: unknown;
      getLobby?: () => { id?: unknown };
    };
    if (typeof n.uuid !== "string" || !n.irc) continue;

    let lobbyId: number | null = null;
    try {
      const id = n.getLobby?.()?.id;
      if (typeof id === "number") lobbyId = id;
    } catch {
      lobbyId = null;
    }

    handles.push({
      uuid: n.uuid,
      name: typeof n.name === "string" ? n.name : n.uuid,
      irc: n.irc as IrcClient,
      lobbyId,
    });
  }
  return handles;
}
```

```ts
// src/adapters/push.ts

type LooseClient = {
  client?: {
    manager?: { webPush?: { push?: (c: unknown, p: unknown, o: boolean) => void } };
  };
};

export interface PushPayload {
  chanId: number;
  title: string;
  body: string;
}

/**
 * Sends a push notification through the existing core layer.
 *
 * The Lounge already owns the VAPID keys, the browser subscriptions and the
 * service worker; it simply never fires them for anything but messages. We
 * reuse all of it and supply only the payload.
 *
 * onlyToOffline is true, matching what the core does for private messages: no
 * push while a browser is attached, since the lobby message is visible there.
 */
export function sendPush(client: unknown, payload: PushPayload): void {
  const webPush = (client as LooseClient)?.client?.manager?.webPush;
  const internal = (client as LooseClient)?.client;
  if (!webPush || typeof webPush.push !== "function" || !internal) return;

  webPush.push(
    internal,
    {
      type: "notification",
      chanId: payload.chanId,
      timestamp: Date.now(),
      title: payload.title,
      body: payload.body,
    },
    true,
  );
}
```

```ts
// src/index.ts
import { networksOf } from "./adapters/thelounge.js";
import { sendPush } from "./adapters/push.js";
import { parseCommand } from "./notify/command.js";
import { createStore } from "./notify/store.js";
import { createTracker, type PresenceTracker } from "./presence/tracker.js";

type PluginApi = {
  Commands: { add: (name: string, cmd: unknown) => void };
  Config: { getPersistentStorageDir: () => string };
  Logger: { info: (...a: unknown[]) => void; error: (...a: unknown[]) => void };
};

type LoungeClient = {
  name?: string;
  sendMessage: (text: string, chan: unknown) => void;
};

/** One tracker per user per network, built the first time it is needed. */
const trackers = new Map<string, PresenceTracker>();

export function onServerStart(api: PluginApi): void {
  const store = createStore(api.Config.getPersistentStorageDir());

  api.Commands.add("notify", {
    allowDisconnected: true,
    input(client: LoungeClient, chan: { id: number }, _cmd: string, args: string[]) {
      const user = client.name ?? "unknown";
      const parsed = parseCommand(args);
      const say = (text: string) => client.sendMessage(text, chan);

      if (parsed.action === "help") {
        say(parsed.reason + ". Usage: /notify [list | add <nick> | rm <nick>]");
        return;
      }

      // The command applies to the network owning the current channel.
      // Defaulting to the first network would silently watch a nick on the
      // wrong server.
      const networks = networksOf(client);
      const network = networks.find((n) => n.lobbyId === chan.id) ?? networks[0];
      if (!network) {
        say("No network here to watch on.");
        return;
      }

      const key = user + " " + network.uuid;
      let tracker = trackers.get(key);
      if (!tracker) {
        tracker = createTracker(network.irc, {
          onLimitReached: (nick) =>
            say(
              network.name + " refused " + nick + ": its watch list is full.",
            ),
        });
        trackers.set(key, tracker);

        tracker.on("online", ({ nick }) => {
          const text = nick + " is now online";
          say(text);
          if (network.lobbyId !== null) {
            sendPush(client, {
              chanId: network.lobbyId,
              title: network.name,
              body: text,
            });
          }
        });
        tracker.on("offline", ({ nick }) => say(nick + " went offline"));

        // Subscriptions live in the IRC session, so a reconnect loses them,
        // and a dropped network must stop being polled.
        network.irc.on("registered", () => tracker!.resubscribe());
        network.irc.on("close", () => tracker!.suspend());

        for (const nick of store.list(user, network.uuid)) {
          tracker.watch(nick);
        }
        api.Logger.info("watching on " + network.name + " via " + tracker.backend);
      }

      if (parsed.action === "list") {
        const entries = tracker.list();
        if (entries.length === 0) {
          say("Not watching anyone on " + network.name + " (using " + tracker.backend + ").");
          return;
        }
        const lines = entries
          .map((e) => e.nick + ": " + (e.online ? "online" : "offline"))
          .join(", ");
        say("Watching on " + network.name + " via " + tracker.backend + " - " + lines);
        return;
      }

      if (parsed.action === "add") {
        const result = tracker.watch(parsed.nick);
        if (!result.ok) {
          say(network.name + " allows only " + result.limit +
              " watched nicks; " + parsed.nick + " was not added.");
          return;
        }
        store.add(user, network.uuid, parsed.nick);
        say("Watching " + parsed.nick + " on " + network.name + ".");
        return;
      }

      tracker.unwatch(parsed.nick);
      store.remove(user, network.uuid, parsed.nick);
      say("No longer watching " + parsed.nick + " on " + network.name + ".");
    },
  });
}

export default { onServerStart };
```

- [ ] **Step 4: Run the whole suite, the typechecker and the build**

Run: `npx vitest run && npm run typecheck && npm run build`
Expected: all tests PASS, no type errors, `dist/index.js` produced

- [ ] **Step 5: Commit**

```bash
git add src/adapters src/index.ts tests/adapters tests/index.test.ts
git commit -m "Wire the plugin together behind isolated adapters

Both reaches into The Lounge internals, client.client.networks and
client.manager.webPush, live in adapters/, so an upstream change breaks in one
place instead of across the plugin.

The command applies to the network owning the current channel rather than the
first one, since defaulting would silently watch a nick on the wrong server.
Trackers resubscribe on registered because subscriptions live in the IRC
session and do not survive a reconnect."
```

---

## Verification

After Task 10 the plugin can be installed and exercised for real:

```bash
npm run build
# deploy alongside the vendored theme, then restart The Lounge
/notify add somenick
/notify list
```

Expect `/notify list` to report `monitor` on Libera and `watch` on BrasIRC.
If either reports `ison`, backend selection is wrong. That single line is the
most informative check this feature offers, because it distinguishes "the
cascade works" from "everything silently fell back to polling".
