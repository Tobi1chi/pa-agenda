import { Temporal } from "@js-temporal/polyfill";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { compareInstant, firstConflict, schedule } from "./recurrence.ts";
import { instant, isDate, parseDate, parseTime } from "./time.ts";
import {
  AgendaError, type AgendaEvent, type EventPatch, type EventRange, type NewEvent, type NewTodo, type PaAgenda,
  type RemoveEventOptions, type Todo, type TodoPatch,
} from "./types.ts";

export * from "./types.ts";
export { defaultRange, displayTime, parseTime } from "./time.ts";

type Source = "pa" | "user";
type Table = "events" | "todos";
const rules = new Set(["day", "weekday", "week", "month", "year"]);

interface Options {
  dbPath: string;
  timeZone?: string;
  now?: () => string;
  onListenerError?: (error: unknown) => void;
}

function titleOf(title: string | undefined) {
  if (!title?.trim()) throw new AgendaError("请填写标题。");
  return title.trim();
}

function text(value: string | null | undefined) {
  return value?.trim() || undefined;
}

function eventId(id: string) {
  const match = /^e([1-9]\d*)(?:@(\d{4}-\d{2}-\d{2}))?$/.exec(id);
  if (!match || !Number.isSafeInteger(Number(match[1]))) throw new AgendaError("请填写日程编号，例如 e12。");
  return { id: `e${match[1]}`, occurrence: match[2] };
}

function decode<T>(row: Record<string, SQLOutputValue>): T {
  return JSON.parse(row.body as string) as T;
}

export function createAgenda({
  dbPath, timeZone = process.env.TZ || "Asia/Shanghai",
  now = () => Temporal.Now.instant().toString(),
  onListenerError = error => process.emitWarning(error instanceof Error ? error : String(error)),
}: Options) {
  // Validate the configured zone before opening the database.
  Temporal.Now.instant().toZonedDateTimeISO(timeZone);
  if (dbPath !== ":memory:") {
    const dir = dirname(dbPath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS todos (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS event_exceptions (
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      PRIMARY KEY (event_id, day)
    ) WITHOUT ROWID;
  `);
  const listeners = new Set<() => void>();
  function changed() {
    for (const cb of [...listeners]) {
      try { cb(); }
      catch (error) { onListenerError(error); }
    }
  }

  function transaction<T>(write: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function insert<T>(table: Table, prefix: string, body: Omit<T, "id">): T {
    const { lastInsertRowid } = db.prepare(`INSERT INTO ${table}(body) VALUES ('{}')`).run();
    const item = { ...body, id: prefix + lastInsertRowid } as T;
    save(table, prefix + lastInsertRowid, item);
    return item;
  }

  function save(table: Table, id: string, item: unknown) {
    db.prepare(`UPDATE ${table} SET body = ? WHERE id = ?`).run(JSON.stringify(item), id.slice(1));
  }

  function load<T>(table: Table, id: string): T {
    const row = db.prepare(`SELECT body FROM ${table} WHERE id = ?`).get(id.slice(1));
    if (!row) throw new AgendaError(table === "events" ? "找不到这个日程。" : "找不到这个待办。");
    return decode<T>(row);
  }

  function todoId(id: string) {
    if (!/^t[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id.slice(1)))) {
      throw new AgendaError("请填写待办编号，例如 t7。");
    }
    return id;
  }

  function deleteRow(table: Table, id: string) {
    const { changes } = db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id.slice(1));
    return !!changes;
  }

  function* schedules() {
    const rows = db.prepare(`
      SELECT e.body, (SELECT json_group_array(day) FROM event_exceptions WHERE event_id = e.id) AS exceptions
      FROM events e ORDER BY e.id
    `).iterate();
    for (const row of rows) yield schedule(decode<AgendaEvent>(row), timeZone, new Set(JSON.parse(row.exceptions as string)));
  }

  function normalizeEvent(e: NewEvent, source: string): Omit<AgendaEvent, "id"> {
    const title = titleOf(e.title);
    const start = parseTime(e.start, timeZone, "开始时间");
    const end = e.end == null ? undefined : parseTime(e.end, timeZone, "结束时间");
    const allDay = isDate(start);
    if (e.allDay != null && e.allDay !== allDay || end && isDate(end) !== allDay) {
      throw new AgendaError("全天日程的开始和结束请用日期，定时日程请填写具体时间。");
    }
    if (end && (allDay ? end <= start : compareInstant(instant(end, timeZone), instant(start, timeZone)) <= 0)) {
      throw new AgendaError("结束时间要晚于开始时间。");
    }
    let repeat;
    if (e.repeat) {
      if (!rules.has(e.repeat.every)) throw new AgendaError("重复规则请用 day、weekday、week、month 或 year。");
      const until = e.repeat.until == null ? undefined : parseTime(e.repeat.until, timeZone, "重复截止");
      if (until) {
        const begins = instant(start, timeZone);
        const localDay = allDay ? start : begins.toZonedDateTimeISO(timeZone).toPlainDate().toString();
        const beforeStart = isDate(until) ? until < localDay : compareInstant(instant(until, timeZone), begins) < 0;
        if (beforeStart) throw new AgendaError("重复截止时间要在开始时间当天或之后。");
      }
      repeat = { every: e.repeat.every, until };
    }
    return { title, start, end, allDay, location: text(e.location), notes: text(e.notes), source, repeat };
  }

  function addEvent(e: NewEvent, source: Source = "user", checkOverlap = false) {
    const body = normalizeEvent(e, source);
    const { event, overlaps } = transaction(() => {
      const overlaps: AgendaEvent[] = [];
      if (checkOverlap) {
        const added = schedule({ ...body, id: "" }, timeZone);
        for (const existing of schedules()) {
          const conflict = firstConflict(added, existing, timeZone);
          if (conflict) overlaps.push(conflict.event);
        }
      }
      return { event: insert<AgendaEvent>("events", "e", body), overlaps };
    });
    changed();
    return { event, overlaps };
  }

  const service = {
    timeZone,
    toInstant(value: string) { return instant(value, timeZone).toString(); },
    events(range: EventRange) {
      const from = instant(parseTime(range.from, timeZone, "查询起点"), timeZone);
      const to = instant(parseTime(range.to, timeZone, "查询终点"), timeZone);
      const order = compareInstant(from, to);
      if (order > 0) throw new AgendaError("查询终点要晚于查询起点。");
      if (order === 0) return [];
      return [...schedules()].flatMap(s => [...s.between(from, to)])
        .sort((a, b) => compareInstant(a.start, b.start)).map(o => o.event);
    },
    readEvent(key: string) {
      const { id, occurrence } = eventId(key);
      const row = db.prepare(`
        SELECT e.body, (SELECT json_group_array(day) FROM event_exceptions WHERE event_id = e.id) AS exceptions
        FROM events e WHERE e.id = ?
      `).get(id.slice(1));
      if (!row) return;
      const event = decode<AgendaEvent>(row);
      if (!occurrence) return event;
      return schedule(event, timeZone, new Set(JSON.parse(row.exceptions as string)))
        .at(parseDate(occurrence, "单次日程日期"))?.event;
    },
    addEvent(e: NewEvent) { return addEvent(e).event; },
    updateEvent(key: string, patch: EventPatch) {
      const { id } = eventId(key);
      const event = transaction(() => {
        const old = load<AgendaEvent>("events", id);
        const every = patch.repeat?.every ?? old.repeat?.every;
        if (patch.repeat && !every) throw new AgendaError("请先填写重复频率。");
        const until = patch.repeat?.until === undefined ? old.repeat?.until : patch.repeat.until ?? undefined;
        const repeat = patch.repeat === null || !every ? undefined : {
          every: every as NonNullable<AgendaEvent["repeat"]>["every"], until,
        };
        const merged = {
          title: patch.title ?? old.title,
          start: patch.start ?? old.start,
          end: patch.end === undefined ? old.end : patch.end ?? undefined,
          allDay: patch.allDay ?? (patch.start === undefined ? old.allDay : undefined),
          location: patch.location === undefined ? old.location : patch.location ?? undefined,
          notes: patch.notes === undefined ? old.notes : patch.notes ?? undefined,
          repeat,
        };
        const next = { id, ...normalizeEvent(merged, old.source) };
        save("events", id, next);
        return next;
      });
      changed();
      return event;
    },
    removeEvent(key: string, options?: RemoveEventOptions) {
      const { id, occurrence } = eventId(key);
      const only = options?.occurrence;
      let removed: boolean;
      if (only) {
        const day = parseDate(only === true ? occurrence ?? "" : only, "单次日程日期");
        removed = transaction(() => {
          const row = db.prepare("SELECT body FROM events WHERE id = ?").get(id.slice(1));
          if (!row || !schedule(decode<AgendaEvent>(row), timeZone).at(day)) return false;
          return !!db.prepare("INSERT OR IGNORE INTO event_exceptions VALUES (?, ?)")
            .run(id.slice(1), day.toString()).changes;
        });
      } else {
        removed = deleteRow("events", id);
      }
      if (removed) changed();
      return removed;
    },
    todos({ includeDone = false } = {}) {
      const all = db.prepare("SELECT body FROM todos ORDER BY id").all().map(decode<Todo>);
      return includeDone ? all : all.filter(todo => !todo.done);
    },
    addTodo(t: NewTodo, source: Source = "user") {
      const title = titleOf(t.title);
      const due = t.due == null ? undefined : parseTime(t.due, timeZone, "截止时间");
      const createdAt = now();
      const todo = transaction(() => insert<Todo>("todos", "t", {
        title, notes: text(t.notes), due, done: false, createdAt, source,
      }));
      changed();
      return todo;
    },
    updateTodo(key: string, patch: TodoPatch) {
      const id = todoId(key);
      const todo = transaction(() => {
        const old = load<Todo>("todos", id);
        const done = patch.done ?? old.done;
        const next: Todo = {
          ...old, done,
          title: patch.title === undefined ? old.title : titleOf(patch.title),
          notes: patch.notes === undefined ? old.notes : text(patch.notes),
          due: patch.due === undefined ? old.due : patch.due === null ? undefined : parseTime(patch.due, timeZone, "截止时间"),
          doneAt: done ? old.doneAt ?? now() : undefined,
        };
        save("todos", id, next);
        return next;
      });
      changed();
      return todo;
    },
    removeTodo(key: string) {
      const removed = deleteRow("todos", todoId(key));
      if (removed) changed();
      return removed;
    },
    onChange(cb: () => void) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
  } satisfies PaAgenda;

  return {
    service,
    addEventForAgent: (e: NewEvent) => addEvent(e, "pa", true),
    addTodoForAgent: (t: NewTodo) => service.addTodo(t, "pa"),
    close() { listeners.clear(); db.close(); },
  };
}
