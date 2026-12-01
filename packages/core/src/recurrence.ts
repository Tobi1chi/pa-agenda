import { Temporal } from "@js-temporal/polyfill";
import { instant, isDate } from "./time.ts";
import type { AgendaEvent, Repeat } from "./types.ts";

type Day = Temporal.PlainDate;
type Instant = Temporal.Instant;
const compareDay = Temporal.PlainDate.compare;
export const compareInstant = Temporal.Instant.compare;

export interface Occurrence {
  event: AgendaEvent;
  start: Instant;
  end: Instant;
}

export function intersects(a: Occurrence, b: Occurrence): boolean {
  const aPoint = a.start.equals(a.end);
  const bPoint = b.start.equals(b.end);
  if (aPoint && bPoint) return a.start.equals(b.start);
  if (aPoint) return compareInstant(b.start, a.start) <= 0 && compareInstant(a.start, b.end) < 0;
  if (bPoint) return intersects(b, a);
  return compareInstant(a.start, b.end) < 0 && compareInstant(b.start, a.end) < 0;
}

function period(anchor: Day, lower: Day, every: Repeat["every"]) {
  switch (every) {
    case "month": return (lower.year - anchor.year) * 12 + lower.month - anchor.month;
    case "year": return lower.year - anchor.year;
    case "week": return Math.floor(anchor.until(lower).days / 7);
    default: return anchor.until(lower).days;
  }
}

function dateAt(anchor: Day, index: number, every: Repeat["every"]): Day {
  switch (every) {
    case "month": return anchor.add({ months: index });
    case "year": return anchor.add({ years: index });
    case "week": return anchor.add({ weeks: index });
    default: return anchor.add({ days: index });
  }
}

export function schedule(event: AgendaEvent, zone: string, excluded?: ReadonlySet<string>) {
  const start = instant(event.start, zone);
  const local = start.toZonedDateTimeISO(zone);
  const anchor = event.allDay ? Temporal.PlainDate.from(event.start) : local.toPlainDate();
  const end = event.end ? instant(event.end, zone)
    : event.allDay ? anchor.add({ days: 1 }).toZonedDateTime(zone).toInstant() : start;
  const dayCount = event.allDay ? event.end ? anchor.until(Temporal.PlainDate.from(event.end)).days : 1 : 0;
  const duration = start.until(end);
  const time = local.toPlainTime();
  const until = event.repeat?.until;
  const lastDay = until && isDate(until) ? Temporal.PlainDate.from(until) : undefined;
  const lastStart = until && !lastDay ? instant(until, zone) : undefined;
  const stopDay = lastDay ?? lastStart?.toZonedDateTimeISO(zone).toPlainDate().add({ days: 1 });
  const base = { event, start, end };

  function at(day: Day): Occurrence | undefined {
    const repeat = event.repeat;
    if (!repeat || compareDay(day, anchor) < 0 || lastDay && compareDay(day, lastDay) > 0
      || repeat.every === "weekday" && day.dayOfWeek > 5) return;
    const index = period(anchor, day, repeat.every);
    if (!dateAt(anchor, index, repeat.every).equals(day)) return;
    const key = day.toString();
    if (excluded?.has(key)) return;
    const first = day.equals(anchor);
    const begins = first ? start : day.toZonedDateTime(event.allDay ? zone : { timeZone: zone, plainTime: time }).toInstant();
    if (lastStart && compareInstant(begins, lastStart) > 0) return;
    const endDay = event.allDay ? day.add({ days: dayCount }) : undefined;
    const ends = first ? end : endDay ? endDay.toZonedDateTime(zone).toInstant() : begins.add(duration);
    return {
      start: begins, end: ends,
      event: {
        ...event, id: `${event.id}@${key}`,
        start: event.allDay ? key : begins.toString(),
        end: event.end ? endDay?.toString() ?? ends.toString() : undefined,
      },
    };
  }

  function* between(from: Instant, to: Instant): Generator<Occurrence> {
    const range = { event, start: from, end: to };
    if (!event.repeat) {
      if (intersects(base, range)) yield base;
      return;
    }

    // Start far enough back to include occurrences which began before the query.
    const lower = event.allDay
      ? from.toZonedDateTimeISO(zone).toPlainDate().subtract({ days: dayCount })
      : from.subtract(duration).toZonedDateTimeISO(zone).toPlainDate().subtract({ days: 1 });
    const upper = to.toZonedDateTimeISO(zone).toPlainDate();
    const every = event.repeat.every;
    for (let index = Math.max(0, period(anchor, lower, every)); ; index++) {
      const day = dateAt(anchor, index, every);
      if (compareDay(day, upper) > 0 || stopDay && compareDay(day, stopDay) > 0) return;
      const occurrence = at(day);
      if (occurrence && intersects(occurrence, range)) yield occurrence;
    }
  }

  return { base, at, between, lastDay, lastStart, dayCount, duration };
}

type Schedule = ReturnType<typeof schedule>;

export function firstConflict(added: Schedule, existing: Schedule, zone: string): Occurrence | undefined {
  function againstOne(series: Schedule, one: Occurrence) {
    const to = one.start.equals(one.end) ? one.end.add({ nanoseconds: 1 }) : one.end;
    for (const occurrence of series.between(one.start, to)) {
      if (intersects(occurrence, one)) return occurrence;
    }
  }
  if (!added.base.event.repeat) return againstOne(existing, added.base);
  if (!existing.base.event.repeat) return againstOne(added, existing.base) && existing.base;

  const from = compareInstant(added.base.start, existing.base.start) > 0 ? added.base.start : existing.base.start;
  function seriesEnd(s: Schedule) {
    if (s.lastDay) {
      return s.lastDay.add({ days: 1 + s.dayCount }).toZonedDateTime(zone).toInstant().add(s.duration);
    }
    if (s.lastStart && s.dayCount) {
      return s.lastStart.toZonedDateTimeISO(zone).toPlainDate().add({ days: s.dayCount + 1 })
        .toZonedDateTime(zone).toInstant();
    }
    return s.lastStart?.add(s.duration).add({ nanoseconds: 1 });
  }
  const limits = [seriesEnd(added), seriesEnd(existing)]
    .filter(value => value !== undefined).sort(compareInstant);
  // With two open-ended series, check the first year in which both can occur.
  const to = limits[0] ?? from.toZonedDateTimeISO(zone).add({ years: 1, days: 1 }).toInstant();
  if (compareInstant(from, to) >= 0) return;

  const addedOccurrences = added.between(from, to);
  const existingOccurrences = existing.between(from, to);
  let left = addedOccurrences.next().value;
  let right = existingOccurrences.next().value;
  while (left && right) {
    if (intersects(left, right)) return right;
    const order = compareInstant(left.end, right.end);
    if (order < 0 || order === 0 && !left.start.equals(left.end)) left = addedOccurrences.next().value;
    else right = existingOccurrences.next().value;
  }
}
