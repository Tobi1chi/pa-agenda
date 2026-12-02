import assert from "node:assert/strict";
import { Temporal } from "@js-temporal/polyfill";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { AgendaError, createAgenda, defaultRange, displayTime, parseTime } from "../src/index.ts";

function memory(t: TestContext, timeZone = "Asia/Shanghai") {
  const agenda = createAgenda({ dbPath: ":memory:", timeZone });
  t.after(() => agenda.close());
  return agenda;
}

test("解析日期、配置时区的本地时间和带偏移的 ISO", () => {
  assert.equal(parseTime(" 2026-12-03 15:00 ", "Asia/Shanghai"), "2026-12-03T07:00:00Z");
  assert.equal(parseTime("2026-12-03T15:00:00-05:00", "Asia/Shanghai"), "2026-12-03T20:00:00Z");
  assert.equal(parseTime("2028-02-29", "Pacific/Auckland"), "2028-02-29");
  assert.equal(displayTime("2026-12-03T07:00:00Z", "Asia/Shanghai"), "2026-12-03 星期四 15:00");
  assert.equal(displayTime("2026-12-03", "America/New_York"), "2026-12-03 星期四");
});

test("无效日期和夏令时歧义有明确的格式提示", () => {
  for (const value of ["明天 3 点", "2026-02-29", "2026-12-03 24:00", "2026-12-03T15:00:60Z"]) {
    assert.throws(() => parseTime(value, "Asia/Shanghai"), { name: "Error", message: /YYYY-MM-DD/ });
  }
  for (const value of ["2026-03-08 02:30", "2026-11-01 01:30"]) {
    assert.throws(() => parseTime(value, "America/New_York"), /请给出带时区偏移/);
  }
  assert.equal(parseTime("2026-11-01T01:30-05:00", "America/New_York"), "2026-11-01T06:30:00Z");
});

test("默认查询范围按上海的今天起算", () => {
  const real = defaultRange("Asia/Shanghai", Temporal.Instant.from("2026-12-02T16:05:00Z"));
  assert.deepEqual(real, { from: "2026-12-03", to: "2026-12-10" });
});

test("查询包含跨午夜、全天与瞬时日程，按半开区间裁选", t => {
  const s = memory(t).service;
  s.addEvent({ title: "跨夜", start: "2026-12-02 23:00", end: "2026-12-03 01:00" });
  s.addEvent({ title: "跨天全天", start: "2026-12-01", end: "2026-12-04" });
  s.addEvent({ title: "当天全天", start: "2026-12-03" });
  s.addEvent({ title: "零点", start: "2026-12-03 00:00" });
  s.addEvent({ title: "下一天零点", start: "2026-12-04 00:00" });
  s.addEvent({ title: "已结束", start: "2026-12-02 12:00", end: "2026-12-03 00:00" });
  assert.deepEqual(s.events({ from: "2026-12-03", to: "2026-12-04" }).map(e => e.title),
    ["跨天全天", "跨夜", "当天全天", "零点"]);
  assert.deepEqual(s.events({ from: "2026-12-03", to: "2026-12-03" }), []);
  assert.throws(() => s.events({ from: "2026-12-04", to: "2026-12-03" }), AgendaError);
});

test("月重复锚定 31 日，闰年和短月使用当月末日", t => {
  const s = memory(t).service;
  s.addEvent({ title: "月末", start: "2028-01-31", repeat: { every: "month", until: "2028-04-30" } });
  assert.deepEqual(s.events({ from: "2028-02-01", to: "2028-06-01" }).map(e => e.id),
    ["e1@2028-02-29", "e1@2028-03-31", "e1@2028-04-30"]);
});

test("闰日的年重复在平年落到 2 月 28 日，闰年回到 29 日", t => {
  const s = memory(t).service;
  s.addEvent({ title: "闰日", start: "2024-02-29", end: "2024-03-02", repeat: { every: "year" } });
  assert.deepEqual(s.events({ from: "2027-03-01", to: "2028-03-02" }).map(e => [e.start, e.end]),
    [["2027-02-28", "2027-03-02"], ["2028-02-29", "2028-03-02"]]);
});

test("工作日跳过周末，按周重复的跨夜日程可从次日查到", t => {
  const s = memory(t).service;
  s.addEvent({ title: "工作日", start: "2026-12-05", repeat: { every: "weekday", until: "2026-12-08" } });
  s.addEvent({ title: "周日夜班", start: "2026-12-06 23:00", end: "2026-12-07 02:00", repeat: { every: "week" } });
  assert.deepEqual(s.events({ from: "2026-12-05", to: "2026-12-09" }).map(e => e.id),
    ["e2@2026-12-06", "e1@2026-12-07", "e1@2026-12-08"]);
  assert.equal(s.events({ from: "2027-01-04 00:00", to: "2027-01-04 01:00" })[0]?.id, "e2@2027-01-03");
});

test("按天重复保持当地开场时间和经过时长，时间戳截止包含边界", t => {
  const s = memory(t, "America/New_York").service;
  s.addEvent({ title: "晨会", start: "2026-03-07 09:00", end: "2026-03-07 09:30",
    repeat: { every: "day", until: "2026-03-08T13:00:00Z" } });
  assert.deepEqual(s.events({ from: "2026-03-07", to: "2026-03-10" }).map(e => [e.id, e.start, e.end]), [
    ["e1@2026-03-07", "2026-03-07T14:00:00Z", "2026-03-07T14:30:00Z"],
    ["e1@2026-03-08", "2026-03-08T13:00:00Z", "2026-03-08T13:30:00Z"],
  ]);
});

test("展开编号默认操作整组，例外只移除指定一次", t => {
  const s = memory(t).service;
  s.addEvent({ title: "原名", start: "2026-12-01", repeat: { every: "day", until: "2026-12-03" } });
  assert.equal(s.removeEvent("e1@2026-12-02", { occurrence: true }), true);
  assert.equal(s.removeEvent("e1", { occurrence: "2026-12-02" }), false);
  assert.equal(s.removeEvent("e1", { occurrence: "2026-12-04" }), false);
  assert.equal(s.updateEvent("e1@2026-12-03", { title: "新名", repeat: { until: "2026-12-04" } }).id, "e1");
  const range = { from: "2026-12-01", to: "2026-12-06" };
  assert.deepEqual(s.events(range).map(e => [e.id, e.title]),
    [["e1@2026-12-01", "新名"], ["e1@2026-12-03", "新名"], ["e1@2026-12-04", "新名"]]);
  assert.equal(s.removeEvent("e1@2026-12-03"), true);
  assert.deepEqual(s.events(range), []);
  assert.equal(s.addEvent({ title: "下一条", start: "2026-12-01" }).id, "e2");
});

test("按编号读回过去的全天日程和重复实例，跳过已取消的实例", t => {
  const s = memory(t).service;
  const range = { from: "2025-12-01", to: "2025-12-04" };
  const once = s.addEvent({ title: "线下开会", start: "2025-12-01" });
  const repeat = s.addEvent({ title: "每日汇总", start: "2025-12-01", repeat: { every: "day" } });
  s.removeEvent(repeat.id, { occurrence: "2025-12-02" });
  for (const event of s.events(range)) assert.deepEqual(s.readEvent(event.id), event);
  assert.equal(s.readEvent(once.id)?.start, once.start);
  assert.equal(s.readEvent(`${repeat.id}@2025-12-02`), undefined);
  assert.equal(s.toInstant(once.start), "2025-11-30T16:00:00Z");
});

test("重叠照样新增，端点相接不告警，服务和模型写入来源固定", t => {
  const { service, addEventForAgent } = memory(t);
  const base = service.addEvent({ title: "午餐", start: "2026-12-03 12:00", end: "2026-12-03 13:00", source: "pa" });
  assert.equal(base.source, "user");
  const { event, overlaps } = addEventForAgent({ title: "电话", start: "2026-12-03 12:30" });
  assert.equal(event.source, "pa");
  assert.deepEqual(overlaps.map(e => e.id), ["e1"]);
  assert.deepEqual(addEventForAgent({ title: "散步", start: "2026-12-03 13:00", end: "2026-12-03 14:00" }).overlaps, []);
  assert.equal(service.events({ from: "2026-12-03", to: "2026-12-04" }).length, 3);
});

test("重叠检查展开重复日程，并尊重例外与远期的单次日程", t => {
  const { service, addEventForAgent } = memory(t);
  service.addEvent({ title: "原日程", start: "2026-12-03 15:00", end: "2026-12-03 16:00", repeat: { every: "week" } });
  service.removeEvent("e1", { occurrence: "2026-12-10" });
  assert.deepEqual(addEventForAgent({ title: "取消那次", start: "2026-12-10 15:30" }).overlaps, []);
  assert.deepEqual(addEventForAgent({ title: "还在的那次", start: "2026-12-17 15:30" }).overlaps.map(e => e.id),
    ["e1@2026-12-17"]);
  service.addEvent({ title: "远期一次", start: "2031-12-03 09:30" });
  assert.ok(addEventForAgent({ title: "每天", start: "2026-12-03 09:30", repeat: { every: "day" } })
    .overlaps.some(e => e.title === "远期一次"));
});

test("待办的完成时间只在状态切换时写入，字段可以清除", t => {
  let now = "2026-12-01T00:00:00Z";
  const agenda = createAgenda({ dbPath: ":memory:", timeZone: "Asia/Shanghai", now: () => now });
  t.after(() => agenda.close());
  const s = agenda.service;
  const item = s.addTodo({ title: "寄件", due: "2026-12-03", notes: "带面单" });
  assert.deepEqual([item.id, item.createdAt, item.source, item.due], ["t1", now, "user", "2026-12-03"]);
  now = "2026-12-02T00:00:00Z";
  const done = s.updateTodo(item.id, { done: true, due: null, notes: null });
  assert.deepEqual([done.doneAt, done.due, done.notes], [now, undefined, undefined]);
  now = "2026-12-03T00:00:00Z";
  assert.equal(s.updateTodo(item.id, { done: true }).doneAt, done.doneAt);
  assert.deepEqual(s.todos(), []);
  assert.equal(s.todos({ includeDone: true }).length, 1);
  assert.equal(s.updateTodo(item.id, { done: false }).doneAt, undefined);
  assert.deepEqual(s.todos().map(t => t.id), [item.id]);
  assert.equal(s.removeTodo(item.id), true);
  assert.equal(s.removeTodo(item.id), false);
});

test("onChange 在提交后通知，可取消订阅，校验失败不触发", t => {
  const errors: unknown[] = [];
  const agenda = createAgenda({ dbPath: ":memory:", onListenerError: error => errors.push(error) });
  t.after(() => agenda.close());
  const s = agenda.service;
  let observed: string[] = [];
  s.onChange(() => { throw new Error("listener"); });
  const off = s.onChange(() => { observed = [...observed, s.todos().map(t => t.title).join()]; });
  s.addTodo({ title: "已提交" });
  assert.throws(() => s.addTodo({ title: " ", due: "下周" }), /请填写标题/);
  off();
  s.updateTodo("t1", { done: true });
  assert.equal(s.removeTodo("t2"), false);
  assert.deepEqual(observed, ["已提交"]);
  assert.equal(errors.length, 2);
});

test("SQLite 用 WAL 和私有目录，重开后保留待办状态与日程例外", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "pa-agenda-core-")), "pa-agenda");
  const dbPath = join(dir, "agenda.sqlite");
  const zone = "Asia/Shanghai";
  const before = createAgenda({ dbPath, timeZone: zone });
  before.service.addEvent({ title: "日报", start: "2026-12-01", repeat: { every: "day" } });
  before.service.removeEvent("e1", { occurrence: "2026-12-02" });
  before.service.addTodo({ title: "寄件" });
  before.service.updateTodo("t1", { done: true });
  before.close();
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const sqlite = new DatabaseSync(dbPath, { readOnly: true });
  assert.equal(sqlite.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
  sqlite.close();
  const after = createAgenda({ dbPath, timeZone: zone });
  assert.deepEqual(after.service.events({ from: "2026-12-01", to: "2026-12-04" }).map(e => e.id), ["e1@2026-12-01", "e1@2026-12-03"]);
  assert.equal(after.service.todos({ includeDone: true })[0]?.done, true);
  after.close();
});
