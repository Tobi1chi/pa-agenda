import { Temporal } from "@js-temporal/polyfill";
import { AgendaError } from "./types.ts";

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const dateTimePattern = /^\d{4}-\d{2}-\d{2}[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/;
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];

export function parseDate(value: string, field: string): Temporal.PlainDate {
  if (datePattern.test(value)) {
    try { return Temporal.PlainDate.from(value); }
    catch (error) { if (!(error instanceof RangeError)) throw error; }
  }
  throw new AgendaError(`${field}请用有效日期 YYYY-MM-DD，例如 2026-12-03。`);
}

export function parseTime(value: string, zone: string, field = "时间"): string {
  const input = value.trim();
  if (datePattern.test(input)) return parseDate(input, field).toString();
  const match = dateTimePattern.exec(input);
  if (match) {
    try {
      if (match[1]) return Temporal.Instant.from(input).toString();
      return Temporal.PlainDateTime.from(input).toZonedDateTime(zone, { disambiguation: "reject" }).toInstant().toString();
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      if (!match[1]) {
        // A valid local clock reading can still be missing or repeated during a transition.
        const day = parseDate(input.slice(0, 10), field);
        throw new AgendaError(`${field} ${day} 的本地时刻在 ${zone} 不唯一或不存在，请给出带时区偏移的 ISO 时间。`);
      }
    }
  }
  throw new AgendaError(`${field}请用 YYYY-MM-DD、YYYY-MM-DD HH:mm 或带时区的 ISO 时间，例如 2026-12-03 15:00。`);
}

export function isDate(value: string): boolean {
  return datePattern.test(value);
}

export function instant(value: string, zone: string): Temporal.Instant {
  return isDate(value) ? Temporal.PlainDate.from(value).toZonedDateTime(zone).toInstant() : Temporal.Instant.from(value);
}

export function displayTime(value: string, zone: string): string {
  const time = isDate(value) ? undefined : Temporal.Instant.from(value).toZonedDateTimeISO(zone);
  const day = time?.toPlainDate() ?? Temporal.PlainDate.from(value);
  const clock = time ? " " + time.toPlainTime().toString().replace(/:00$/, "") : "";
  return `${day} 星期${weekdays[day.dayOfWeek - 1]}${clock}`;
}

export function defaultRange(zone: string, now = Temporal.Now.instant()) {
  const today = now.toZonedDateTimeISO(zone).toPlainDate();
  return { from: today.toString(), to: today.add({ days: 7 }).toString() };
}
