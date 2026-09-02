# thelounge-plugin-notify

A `/notify` command for [The Lounge](https://thelounge.chat): be told when
someone comes online.

The Lounge already notifies you about private messages and mentions. It has no
way to tell you that a person appeared — that is what this adds. Watch a nick
on the network you are currently on, and get a message in that network's
lobby (plus a push notification, if you have one configured) the moment they
connect. Watches are per network and per Lounge account, and survive a
restart of The Lounge itself, subject to the one limitation described below.

## Install

Not yet published to npm. From a local checkout:

```bash
npm install
npm run build
thelounge install /path/to/thelounge-plugin-notify
```

Then restart The Lounge (or reload packages, if your install supports it).

## Commands

```
/notify add <nick>   watch <nick> on the current network
/notify rm <nick>    stop watching <nick>
/notify list         list watched nicks, their state, and the active backend
/notify              same as list
```

`add`/`rm`/`list` all apply to the network the channel you ran the command in
belongs to — there is no cross-network watch, and the plugin never guesses
which network you meant. Nick comparisons follow the network's own
CASEMAPPING (rfc1459 by default, matching how IRC servers themselves compare
nicks), so `/notify add Bob` and a later `/notify rm bob` refer to the same
person.

`/notify list` reports which mechanism is active for that network (see
below). That is the most informative single thing this plugin can tell
you: it is how you find out a network you expected to get push notifications
from has silently fallen back to polling.

## How it works

Presence is tracked through whichever mechanism the network actually
supports, picked from `ISUPPORT` at connect time:

| Order | Requires | Mechanism |
| --- | --- | --- |
| 1 | `MONITOR` | server push, IRCv3 |
| 2 | `WATCH` | server push, UnrealIRCd/InspIRCd |
| 3 | — | `ISON` polling |

The cascade exists because networks genuinely differ: Libera advertises
`MONITOR=100`, while BrasIRC rejects `MONITOR` outright and speaks `WATCH=30`.
Polling is the floor, not the plan. Backend selection is re-derived every
time the network's ISUPPORT is (re-)parsed — after the first connection, and
after every reconnect — so a network that changes what it supports (a server
upgrade, a round-robin pool landing on a differently-capable host) does not
stay pinned to whatever was chosen once.

The presence tracker is kept independent of the command so it can be
extracted into its own package later.

There is no hook in The Lounge's plugin API for a network connecting or for a
server restart — the plugin can only reach a client through a command someone
types. So after The Lounge restarts, a user's watches resume on their first
`/notify` command of any kind (it restores every network's watch list at
once, not only the one that command targets), not automatically at startup.

## Licence

MIT
