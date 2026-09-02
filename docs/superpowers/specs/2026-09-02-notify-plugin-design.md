# `/notify` plugin for The Lounge — design

Status: approved, not yet implemented
Date: 2026-09-02

## Problem

The Lounge notifies you about private messages and mentions. It has no way to
tell you that **a person came online**. That is the classic IRC `/notify`, and
it is the gap this plugin fills.

Presence is not a message, so nothing in the existing notification path applies:
every push the core sends originates in the `privmsg` handler.

## What the investigation established

These are measured facts, not assumptions. They drive the design.

### The Lounge plugin API (v4.5.2)

A plugin exports `onServerStart(api)` and receives:

| API | Use here |
| --- | --- |
| `api.Commands.add(name, {input, allowDisconnected})` | register `/notify` |
| `api.Config.getPersistentStorageDir()` | where the watch lists live |
| `api.Logger.*` | logging with the package prefix |

The `input` callback receives a `PublicClient` exposing `sendMessage`,
`getChannel`, `createChannel`, `runAsUser` and `sendToBrowser`.

**There is no hook for IRC events.** Reacting to the network requires reaching
the underlying irc-framework client, which is what `thelounge-plugin-ntfy` does
in production via `client.client.networks` and `network.irc.on(...)`.

### Presence mechanisms differ per network

Tested live on 2026-09-02:

| Network | ISUPPORT | `MONITOR L` |
| --- | --- | --- |
| `irc.libera.chat` | `MONITOR=100` | supported |
| `irc.brasirc.com.br` | `WATCH=30` | `421 MONITOR :Unknown command` |

BrasIRC answered `WATCH +nick` with `605 testnick * * 0 :is offline`, so WATCH
works there and returns initial state on subscribe.

This is why the plugin needs three backends rather than "IRCv3 or polling":
MONITOR is the modern standard, WATCH is what UnrealIRCd/InspIRCd networks
speak, and many networks in use still run the latter.

### What irc-framework already provides

- MONITOR numerics 730–734 are mapped, with handlers emitting `users online`
  and `users offline`, plus `monitorlist()` and an `ERR_MONLISTFULL` error.
- `RPL_ISON` (303) emits **the same** `users online` event.
- `network.supports(NAME)` reads ISUPPORT, which is how the cascade decides.
- **WATCH is not implemented at all** — numerics 600–607 need a parser.

### Push notifications already exist

`client.manager.webPush.push(client, payload, onlyToOffline)` handles VAPID
keys, browser subscriptions and the service worker. The core calls it from one
place only — the message handler, gated on `msg.highlight`.

Private messages set `highlight = !self` unconditionally, so PMs already
notify. The plugin reuses this layer; it does not reimplement it.

Push is per device and per subscription. At design time the user had three
sessions registered and only one with push enabled, the Android one being
without — worth confirming before judging the feature broken.

## Architecture

Three layers, each with a reason to exist:

```
notify/     the plugin: commands, watch lists, delivery
   |
presence/   the tracker: "tell me when X comes online"
   |
adapters/   access to what is internal to The Lounge
```

`presence/` knows nothing about `/notify`. Its surface is deliberately small:

```
tracker.watch(nick) / tracker.unwatch(nick)
tracker.on('online',  ({nick}) => ...)
tracker.on('offline', ({nick}) => ...)
tracker.backend  // 'monitor' | 'watch' | 'ison'
```

It is designed to be extracted into its own package later without dragging any
`/notify` code with it.

`adapters/` exists because `network.irc` and `client.manager.webPush` are
**not public API**. Concentrating those reaches into thin modules means an
upgrade to them breaks in one known place, and the rest of the tests never
simulate The Lounge.

`src/index.ts` is also part of that seam, not exempt from it: it knows the
`input(client, {network, chan}, cmd, args)` shape the plugin command
dispatcher actually uses, calls `client.sendMessage` directly, and subscribes
to irc-framework's `registered`/`close` event names by hand to drive the
tracker's lifecycle. That is defensible — wiring has to know the shape of
what it wires together — but it means an upstream change can break in three
files, not two.

## Backend cascade

One interface, three implementations:

```
PresenceBackend
  add(nicks) / remove(nicks) / start() / stop()
  emits: online({nick}), offline({nick})
```

Selected once per connection, from ISUPPORT:

1. `supports('MONITOR')` → MonitorBackend (server push, 730/731)
2. `supports('WATCH')` → WatchBackend (server push, 600/601)
3. otherwise → IsonPollingBackend (`ISON` every 30s, diffed against last state)

Notes that shape the code:

- MONITOR and WATCH **return initial state on subscribe**; ISON does not and
  needs a priming sweep. This is a behavioural difference the tests must cover.
- MONITOR and ISON emit the same `users online` event, so the ISON backend must
  correlate responses with its own requests rather than trust the event alone.
- Limits are real and differ (100 vs 30). Exceeding one must fail loudly.
- Polling only runs when neither push mechanism exists.

## Storage

Watch lists are per user and per network — not global. Limits are per network,
and the same nick on two networks is two different people.

Stored under `getPersistentStorageDir()`, one JSON per user, networks keyed by
`uuid` rather than name, which the user can change.

Last known state per nick is kept in memory: it suppresses duplicate alerts and
answers `/notify list` without touching the network.

## Commands

```
/notify add <nick>   watch on the current network
/notify rm <nick>    stop watching
/notify list         list nicks, their state, and the active backend
/notify              same as list
```

`list` reporting the backend is how the user discovers a network silently fell
back to polling, without reading logs.

## Delivery

Two outputs, mirroring what the core does for PMs:

- A message in the network lobby, always. Gives history and works with no push
  configured.
- A push notification via `webPush` with `onlyToOffline: true`, matching what
  the core does for private messages: no push while a browser is attached,
  because the lobby message is already visible there.

## Error handling and edges

- **Reconnect** re-registers the whole list. MONITOR and WATCH subscriptions
  live in the session, not on the server's disk. Without this the plugin goes
  permanently silent after the first disconnect.
- **Limit exceeded** refuses with the network's ceiling in the message.
- **Flapping** suppresses repeat alerts for the same nick within 60s, so one
  unstable connection cannot machine-gun the user's phone.
- **Disconnected network** suspends the tracker instead of writing to a dead
  socket or accumulating timers.

## Testing

- WATCH numeric parser (600–607): pure logic, easiest to get wrong.
- Backend selection from ISUPPORT, including the "neither" case.
- All three backends against a fake IRC client: each is fed what its protocol
  would produce and must emit the same `online`/`offline`.
- Reconnect and limit handling.
- ISON diffing, including the first sweep where everything is new.

Stack: TypeScript with Vitest, compiled to CommonJS because The Lounge's
`loadPackage` calls `require()` on the package directory.

## Known risks

- Depends on internals (`network.irc`, `client.manager.webPush`) that may change
  between releases. Contained in `adapters/`.
- WATCH is implemented from the numerics, not from a library. Verified against
  BrasIRC, but other UnrealIRCd/InspIRCd versions may differ in detail.
- Push reaches only devices with an active subscription.

## Out of scope

- Notifying on away/back or nick changes. Online/offline only.
- A UI beyond chat messages: The Lounge's client is compiled and plugins cannot
  add components.
- Publishing `presence/` as a separate package. The boundary is designed for it;
  the split is not part of this work.
- Making `onlyToOffline` configurable. The core's behaviour is the default and
  there is no evidence yet that anyone wants the other one; adding the setting
  later costs one line, guessing its shape now costs a command surface.
