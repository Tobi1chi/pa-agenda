import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Context } from "@deepseek-ai/cordis";
import type { ToolActivationContext, ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";
import { apply, type Config, type PaAgenda } from "../src/plugin.ts";

function session(id: string) {
  return { agent: { session: { id } } };
}

function mount(t: TestContext, config?: Config, useDshHome = false) {
  const root = mkdtempSync(join(tmpdir(), "pa-agenda-dsh-"));
  const key = useDshHome ? "DSH_HOME" : "PA_DATA_DIR";
  const old = { PA_DATA_DIR: process.env.PA_DATA_DIR, DSH_HOME: process.env.DSH_HOME };
  delete process.env.PA_DATA_DIR;
  process.env[key] = root;
  const registered = new Map<string, { definition: ToolDefinition; when: (context: ToolActivationContext) => boolean }>();
  let service!: PaAgenda;
  const teardown: (() => void)[] = [];
  t.after(() => { for (const dispose of teardown) dispose(); });
  try {
    apply({
      provide(name: string, agenda: PaAgenda) { assert.equal(name, "paAgenda"); service = agenda; },
      effect(setup: () => () => void) { teardown.push(setup()); },
      tools: {
        register(definition: ToolDefinition, { when }: { when: (context: ToolActivationContext) => boolean }) {
          registered.set(definition.name, { definition, when });
        },
      },
    } as unknown as Context, config);
  } finally {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  return {
    root, service, registered,
    call(name: string, id: string, args: object) {
      return registered.get(name)!.definition.execute(args, session(id) as ToolRunContext);
    },
  };
}

test("提供 paAgenda，状态目录遵循 PA_DATA_DIR，使用配置时区", t => {
  const { root, service } = mount(t, { timeZone: "America/New_York" });
  assert.equal(service.timeZone, "America/New_York");
  assert.ok(statSync(join(root, "pa-agenda", "agenda.sqlite")).isFile());
  assert.equal(service.addTodo({ title: "网页待办" }).source, "user");
});

test("无 PA_DATA_DIR 时用 DSH home 下的 pa 目录", t => {
  const { root } = mount(t, undefined, true);
  assert.ok(statSync(join(root, "pa", "pa-agenda", "agenda.sqlite")).isFile());
});

test("两个工具按会话隐藏，读者只能 list，写者可以写", async t => {
  const { registered, call } = mount(t);
  assert.deepEqual([...registered.keys()], ["calendar", "todo"]);
  for (const { when } of registered.values()) {
    for (const [id, allowed] of [["pa-main", true], ["pa-info", true], ["other", false]] as const) {
      assert.equal(when(session(id) as ToolActivationContext), allowed);
    }
  }
  assert.match(String(await call("calendar", "other", { action: "list" })), /没有日程和待办权限/);
  assert.match(String(await call("todo", "pa-info", { action: "add", title: "不入库" })), /只能查看/);
  assert.match(String(await call("calendar", "pa-info", { action: "remove", id: "e1" })), /只能查看/);
  assert.match(String(await call("todo", "pa-info", { action: "list" })), /没有未完成/);
  assert.match(String(await call("todo", "pa-main", { action: "add", title: "入库" })), /t1 入库/);
});

test("权限使用配置的会话 ID，显式空读者列表有效", t => {
  const { registered } = mount(t, { writers: ["owner"], readers: [] });
  const allowed = registered.get("todo")!.when;
  assert.equal(allowed(session("owner") as ToolActivationContext), true);
  assert.equal(allowed(session("pa-main") as ToolActivationContext), false);
  assert.equal(allowed(session("pa-info") as ToolActivationContext), false);
});

test("日历工具忽略模型补的空参数，显示星期、重叠和单次删除", async t => {
  const { call, service } = mount(t, { timeZone: "Asia/Shanghai" });
  const calendar = (args: object) => call("calendar", "pa-main", args);
  const empty = { id: "", title: " ", start: "", end: 0, from: [], to: "", location: "", notes: [], repeat: "", until: "", occurrence: "" };
  const a = await calendar({ ...empty, action: "add", title: "开会", start: "2026-12-03 15:00", end: "2026-12-03 16:00", repeat: "week" });
  assert.match(String(a), /已添加 e1 开会 · 2026-12-03 星期四 15:00/);
  const b = await calendar({ ...empty, action: "add", title: "来电", start: "2026-12-03 15:30" });
  assert.match(String(b), /和 开会.*重叠/);
  assert.match(String(await calendar({ ...empty, action: "add", title: "坏时间", start: "明天" })), /YYYY-MM-DD/);
  assert.match(String(await calendar({ ...empty, action: "update", id: "e1@2026-12-03", until: "2026-12-10" })), /至 2026-12-10 星期四/);
  assert.match(String(await calendar({ ...empty, action: "remove", id: "e1@2026-12-03", occurrence: "2026-12-03" })), /这一次/);
  const range = { from: "2026-12-03", to: "2026-12-18" };
  assert.deepEqual(service.events(range).map(e => [e.id, e.source]), [["e2", "pa"], ["e1@2026-12-10", "pa"]]);
  assert.match(String(await calendar({ ...empty, action: "list", ...range })), /e1@2026-12-10 开会/);
});

test("待办工具勾掉后默认隐藏，可查已完成并恢复", async t => {
  const { call, service, registered } = mount(t, { timeZone: "Asia/Shanghai" });
  const todo = (args: object) => call("todo", "pa-main", args);
  const empty = { id: "", title: "", due: 0, notes: [], status: "", includeDone: false };
  assert.match(String(await todo({ ...empty, action: "add", title: "订车", due: "2026-12-04" })), /t1.*星期五/);
  assert.match(String(await todo({ ...empty, action: "done", id: "t1" })), /已完成 t1/);
  assert.match(String(await todo({ ...empty, action: "list" })), /没有未完成/);
  const completed = await todo({ ...empty, action: "list", includeDone: true });
  assert.match(String(completed), /t1 订车 · 已完成/);
  assert.equal(service.todos({ includeDone: true })[0]?.source, "pa");
  assert.match(String(await todo({ ...empty, action: "update", id: "t1", status: "未完成", due: "无" })), /t1 订车 · 未完成/);
  assert.equal(service.todos()[0]?.due, undefined);
  assert.match(String(await todo({ ...empty, action: "remove", id: "t1" })), /已删除 t1/);
  for (const { definition } of registered.values()) {
    const fields = definition.parameters.properties as Record<string, object>;
    for (const [key, field] of Object.entries(fields)) assert.equal(Object.hasOwn(field, "enum"), key === "action");
  }
});
