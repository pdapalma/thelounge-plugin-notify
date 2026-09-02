# thelounge-plugin-notify

A `/notify` command for [The Lounge](https://thelounge.chat): be told when
someone comes online.

The Lounge already notifies you about private messages and mentions. It has no
way to tell you that a person appeared — that is what this adds.

> **Status: design.** No implementation yet. The design lives in
> [`docs/superpowers/specs`](docs/superpowers/specs/2026-09-02-notify-plugin-design.md).

## How it will work

Presence is tracked through whichever mechanism the network actually supports,
picked from `ISUPPORT` at connect time:

| Order | Requires | Mechanism |
| --- | --- | --- |
| 1 | `MONITOR` | server push, IRCv3 |
| 2 | `WATCH` | server push, UnrealIRCd/InspIRCd |
| 3 | — | `ISON` polling |

The cascade exists because networks genuinely differ: Libera advertises
`MONITOR=100`, while BrasIRC rejects `MONITOR` outright and speaks `WATCH=30`.
Polling is the floor, not the plan.

The presence tracker is kept independent of the command so it can be extracted
into its own package later.

## Licence

MIT
