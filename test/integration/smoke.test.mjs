import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

const repo = new URL("../../", import.meta.url);
const text = content => typeof content === "string" ? content : (content ?? []).map(part => part.text ?? "").join("");
const range = { from: "2026-12-03", to: "2026-12-04" };
const calls = {
  SMOKE_EVENT: ["calendar", { action: "add", title: "验收会议", start: "2026-12-03 15:00", end: "2026-12-03 16:00", notes: [], repeat: "", until: "" }],
  SMOKE_TODO: ["todo", { action: "add", title: "验收待办", due: "2026-12-03", status: "", notes: "" }],
  SMOKE_DONE: ["todo", { action: "done", id: "t1" }],
  SMOKE_PENDING: ["todo", { action: "list" }],
  SMOKE_EVENTS: ["calendar", { action: "list", ...range }],
  SMOKE_TODOS: ["todo", { action: "list", includeDone: true }],
  SMOKE_READONLY: ["calendar", { action: "add", title: "此条不应写入", start: "2026-12-03" }],
};

function fakeModel(requests) {
  return createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages, model, tools } = JSON.parse(body);
    const latest = messages.at(-1);
    const prompt = text(messages.findLast(m => m.role === "user" && text(m.content).startsWith("SMOKE_"))?.content);
    const names = (tools ?? []).map(tool => tool.function.name);
    const [name, args] = calls[prompt] ?? [];
    const call = latest.role !== "tool" && names.includes(name);
    requests.push({ prompt, names, result: latest.role === "tool" ? text(latest.content) : undefined });

    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
      id: "agenda-smoke", object: "chat.completion.chunk", created: 1, model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + "\n\n");
    if (call) {
      send({ role: "assistant", tool_calls: [{
        index: 0, id: "call_" + requests.length, type: "function",
        function: { name, arguments: JSON.stringify(args) },
      }] });
      send({}, "tool_calls");
    } else {
      send({ role: "assistant", content: "SMOKE_OK" });
      send({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
}

test("真 DSH 加日程和待办、勾掉、重启后列出，会话权限生效", { timeout: 60_000 }, async t => {
  const dsh = process.env.DSH_BIN;
  assert.ok(dsh && isAbsolute(dsh), "DSH_BIN 需填写 DSH 0.2.2-rc.5 的绝对路径");
  const run = mkdtempSync(join(tmpdir(), "pa-agenda-smoke-"));
  const home = join(run, "dsh-home");
  const profile = join(home, "profiles", "agenda");
  const workspace = join(run, "workspace");
  const data = join(run, "data");
  const modules = join(profile, "node_modules");
  mkdirSync(join(modules, "@pa-agenda"), { recursive: true });
  mkdirSync(workspace);
  symlinkSync(new URL("packages/dsh", repo), join(modules, "@pa-agenda", "dsh"), "dir");
  symlinkSync(new URL("test/integration/bundle", repo), join(modules, "pa-agenda-smoke"), "dir");
  writeFileSync(join(profile, "cordis.yml"), "[]\n");
  writeFileSync(join(profile, "package.json"), JSON.stringify({
    name: "dsh-profile-agenda", private: true,
    dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@pa-agenda/dsh", "pa-agenda-smoke"] } },
  }));

  const requests = [];
  const server = fakeModel(requests);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  writeFileSync(join(profile, "cordis.patch.yml"), `
- id: llm-pi-ai
  config:
    providers:
      fake:
        apiKeyEnv: SMOKE_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:${server.address().port}/v1
        compat: { supportsDeveloperRole: false, maxTokensField: max_tokens }
        retryPolicy: { mode: normal, maxRetries: 0 }
        models: [{ id: fake-1, contextWindow: 65536, maxTokens: 4096, input: [text] }]
- id: agent-default-model
  config: { provider: fake, model: fake-1 }
- id: pa-agenda
  config: { timeZone: Asia/Shanghai, writers: [pa-main], readers: [pa-info] }
`);

  async function boot(phase) {
    const ready = join(run, `${phase}.port`);
    const log = join(run, `${phase}.log`);
    t.diagnostic(`DSH ${phase} 日志 ${log}`);
    const processHandle = spawn(dsh, ["--profile", "agenda"], {
      cwd: workspace,
      env: {
        PATH: process.env.PATH, HOME: home, TMPDIR: run, DSH_HOME: home, PA_DATA_DIR: data,
        DSH_TELEMETRY_DISABLED: "1", SMOKE_KEY: "fake-local", SMOKE_READY: ready, SMOKE_PHASE: phase,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(processHandle, "exit");
    for (const stream of [processHandle.stdout, processHandle.stderr]) {
      stream.on("data", buffer => appendFileSync(log, buffer));
    }
    async function stop() {
      if (processHandle.exitCode !== null || processHandle.signalCode !== null) return;
      processHandle.kill("SIGTERM");
      const forced = setTimeout(() => processHandle.kill("SIGKILL"), 3000);
      try { await exited; } finally { clearTimeout(forced); }
    }
    t.after(stop);

    const deadline = Date.now() + 12_000;
    while (!existsSync(ready) || !readFileSync(ready, "utf8")) {
      if (processHandle.exitCode !== null || processHandle.signalCode !== null || Date.now() > deadline) {
        throw new Error(`DSH ${phase} 启动失败，详见 ${log}`);
      }
      await delay(25);
    }
    const url = `http://127.0.0.1:${readFileSync(ready, "utf8")}`;
    async function ask(id, prompt) {
      const response = await fetch(`${url}/${id}/${prompt}`, { signal: AbortSignal.timeout(12_000) });
      const body = await response.text();
      assert.equal(response.status, 200, body);
      return JSON.parse(body);
    }
    return { ask, stop };
  }

  const result = prompt => requests.find(request => request.prompt === prompt && request.result)?.result ?? "";
  let d = await boot("first");
  const created = await d.ask("pa-main", "SMOKE_EVENT");
  assert.deepEqual(created.events.map(e => [e.id, e.title, e.source]), [["e1", "验收会议", "pa"]]);
  assert.match(result("SMOKE_EVENT"), /已添加 e1 验收会议 · 2026-12-03 星期四 15:00/);
  await d.ask("pa-main", "SMOKE_TODO");
  assert.match(result("SMOKE_TODO"), /已添加 t1 验收待办/);
  const done = await d.ask("pa-main", "SMOKE_DONE");
  assert.match(result("SMOKE_DONE"), /已完成 t1/);
  assert.equal(done.todos[0]?.done, true);
  await d.ask("pa-main", "SMOKE_PENDING");
  assert.match(result("SMOKE_PENDING"), /没有未完成的待办/);
  await d.stop();

  d = await boot("restart");
  await d.ask("pa-main", "SMOKE_EVENTS");
  const persisted = await d.ask("pa-main", "SMOKE_TODOS");
  assert.match(result("SMOKE_EVENTS"), /e1 验收会议/);
  assert.match(result("SMOKE_TODOS"), /t1 验收待办 · 已完成/);
  assert.deepEqual(persisted, done);
  t.diagnostic("主会话工具完成新增日程、新增与勾掉待办，默认列表隐藏已完成项，重启后两个列表读回原记录。");

  const read = await d.ask("pa-info", "SMOKE_READONLY");
  assert.match(result("SMOKE_READONLY"), /只能查看/);
  assert.deepEqual(read, persisted);
  await d.ask("other", "SMOKE_OTHER");
  const other = requests.find(request => request.prompt === "SMOKE_OTHER");
  assert.ok(other, "其他会话确实向假模型发出了请求");
  assert.equal(other.names.includes("calendar"), false);
  assert.equal(other.names.includes("todo"), false);
  t.diagnostic("pa-info 的写入被拒绝，other 的模型工具列表没有 calendar 或 todo。");
  await d.stop();
});
