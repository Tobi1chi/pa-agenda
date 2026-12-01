import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";

export const name = "pa-agenda-smoke";
export const inject = ["agents", "paAgenda"];

export function apply(ctx) {
  const handles = new Map();
  const agentOptions = { provider: "fake", model: "fake-1" };

  const server = createServer(async (req, res) => {
    try {
      const [, id, prompt] = req.url.split("/");
      if (id === "ready") { res.end("ok"); return; }
      if (!handles.has(id)) {
        const sessionId = SessionId(id);
        const handle = process.env.SMOKE_PHASE === "restart" && id === "pa-main"
          ? await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions })
          : await ctx.agents.create({ sessionId, agentOptions, meta: { cwd: process.cwd() } });
        handles.set(id, handle);
      }
      const { agent } = handles.get(id);
      agent.followup(createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: prompt }] }));
      await agent.whenIdle();
      const agenda = ctx.paAgenda;
      res.end(JSON.stringify({
        events: agenda.events({ from: "2026-12-03", to: "2026-12-04" }),
        todos: agenda.todos({ includeDone: true }),
      }));
    } catch (error) {
      res.statusCode = 500;
      res.end(String(error.stack ?? error));
    }
  });

  ctx.effect(async function* () {
    yield () => { server.close(); };
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    writeFileSync(process.env.SMOKE_READY, String(server.address().port));
  });
}
