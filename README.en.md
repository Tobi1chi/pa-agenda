<div align="center">

<img src="https://raw.githubusercontent.com/Tobi1chi/DSH-OpenPA/main/brand/A-%E9%9D%9B%E8%93%9D%E5%BA%95%E5%A5%B6%E7%99%BD%E7%8C%AB.png" width="56" alt="DSH-OpenPA" />

# pa-agenda

**Local calendar & todo store for PA: agent tools and Cordis service for the web Today view**

[简体中文](README.md) · **English**

[![Ecosystem](https://img.shields.io/badge/Ecosystem-DSH--OpenPA-4150D6?style=flat-square)](https://github.com/Tobi1chi/DSH-OpenPA)
![Node](https://img.shields.io/badge/Node-%3E%3D24.9-339933?style=flat-square)
![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.5-5B6EE1?style=flat-square)
![Status](https://img.shields.io/badge/Status-Default_Assembly-4150D6?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square)

[Overview](https://github.com/Tobi1chi/DSH-OpenPA/blob/main/README.en.md) · [App Assembly](https://github.com/Tobi1chi/pa-app/blob/main/README.en.md) · [Module Docs](https://github.com/Tobi1chi/DSH-OpenPA/blob/main/docs/modules/pa-agenda.md)

</div>

`pa-agenda` provides local calendar events and todos for PA. The main PA reads and writes data through the `calendar` and `todo` tools, while the web "Today" view accesses the same database via the Cordis `paAgenda` service.

## Workspace Layout

| Package | Path | Description |
| --- | --- | --- |
| `@pa-agenda/core` | `packages/core` | SQLite storage, recurrence expansion, overlap detection |
| `@pa-agenda/dsh` | `packages/dsh` | DSH `0.2.2-rc.5` Cordis plugin, `calendar`/`todo` tools, `paAgenda` service |

## Installation & Configuration

Requires **Node.js 24.9** or newer and **DSH 0.2.2-rc.5**. From the repository root:

```sh
npm ci --ignore-scripts
dsh plugin --profile pa add "$PWD/packages/dsh"
dsh --profile pa
```

Example `cordis.patch.yml` configuration for the profile:

```yaml
- id: pa-agenda
  config:
    timeZone: Asia/Shanghai
    writers: [pa-main]
    readers: [pa-info]
```

- **Access control**: Omitting `writers` or `readers` falls back to the session IDs above; setting an empty array `[]` disables that role. Writers can perform all operations, readers can only call `list`, and other sessions do not receive these two tools. If a session already defines a tool allowlist, add `calendar` and `todo` to it.
- **Time zone**: Resolved in order `timeZone` → `TZ` environment variable → `Asia/Shanghai`.
- **Database path**: `$PA_DATA_DIR/pa-agenda/agenda.sqlite`, or `pa/pa-agenda/agenda.sqlite` under DSH home if `PA_DATA_DIR` is unset. SQLite runs in WAL mode and the `pa-agenda` directory is created with `0700` permissions.

## Tools for the Main PA

| Tool | Operations & Behavior |
| --- | --- |
| `calendar` | `list`, `add`, `update`, `remove`. Without a range, queries 7 days starting at 00:00 today. Reports overlapping existing events when adding. |
| `todo` | `list`, `add`, `update`, `remove`, `done`. Lists incomplete todos by default; pass `includeDone: true` for all. Pass `status: 未完成` in `update` to reopen a todo. |

- **Time parsing**: Accepts `2026-12-03 15:00`, `2026-12-03`, or `2026-12-03T15:00:00+08:00`. Local times use the configured time zone, and dates returned by `add` and `list` include the weekday.
- **Clearing & empty values**: Empty values in optional parameters are ignored. On `update`, pass `无` to clear optional fields such as location, notes, end time, repeat rule, repeat end, or todo due date.
- **Overlap checking**: When adding an event, single events and recurring series are checked against actual occurrence times; if neither has a repeat end date, overlap is checked over one year starting from the later start date. Overlapping events are still saved.
- **Reminders**: Scheduled by the main PA using `watch`.

## Service for the Web "Today" View

After declaring a dependency on `paAgenda`, access it via `ctx.paAgenda` or `ctx.get("paAgenda")`. `@pa-agenda/dsh` exports the `PaAgenda`, `AgendaEvent`, and `Todo` types. All methods return synchronously:

| Method / Property | Purpose |
| --- | --- |
| `timeZone` | Configured time zone |
| `events({ from, to })` | Returns occurrences intersecting half-open `[from, to)`, sorted by start time |
| `addEvent(event)`, `updateEvent(id, patch)` | Saves an event and returns the series |
| `removeEvent(id, options?)` | Removes the series, or only one date with `{ occurrence: "2026-12-03" }`. Expanded IDs support `{ occurrence: true }` to use the embedded date. Returns boolean success |
| `todos({ includeDone? })` | Lists todos (`options` optional) |
| `addTodo({ title, notes?, due? })`, `updateTodo(id, patch)` | Saves and returns the todo. `updateTodo` accepts `{ done: true }` / `{ done: false }` |
| `removeTodo(id)` | Deletes a todo and returns boolean success |
| `onChange(cb)` | Invoked after successful writes; returns an unsubscribe function |

- **Date/time representation**: Timed events and timed todo due dates return ISO timestamps; all-day events and date-only due dates return `YYYY-MM-DD`. All-day `end` is exclusive (omitted means one day). Timed events without an end time occur at their start timestamp.
- **Clearing & provenance**: Pass `null` to clear optional fields on update. New records record source as `pa` from tools and `user` from service calls.
- **Recurrence**: Supports `day`, `weekday` (Mon–Fri), `week`, `month`, and `year`. Recurrence preserves local start time, original elapsed duration for timed events, and original day span for all-day events. Day 31 clamps to month end in shorter months; Feb 29 annual recurrence falls on Feb 28 in non-leap years. `repeat.until` is inclusive. Occurrence IDs have the form `e12@2026-12-03`; standard `updateEvent` / `removeEvent` act on the whole series.

## Verification

```sh
npm test
npm run typecheck
DSH_BIN=/absolute/path/to/dsh npm run test:smoke
```

The smoke test ([test/integration/smoke.test.mjs](test/integration/smoke.test.mjs)) launches a local mock model and an isolated DSH home; the test output prints the log directory path.

## License

MIT — see [LICENSE](LICENSE).
