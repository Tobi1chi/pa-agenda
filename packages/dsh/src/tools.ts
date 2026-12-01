import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type InferArgs, type ParameterSchemaSpec } from "@deepseek-ai/dsh-tools";
import { AgendaError, defaultRange, displayTime, type AgendaEvent, type Repeat, type Todo } from "@pa-agenda/core";
import type { createAgenda } from "@pa-agenda/core";

const string = (description: string) => ({ type: "string", description } as const);
const action = <const T extends readonly string[]>(choices: T) => ({
  ...string("操作"), enum: choices, required: true,
} as const);
const time = "YYYY-MM-DD HH:mm、YYYY-MM-DD 或带时区的 ISO 时间";

function clear(value?: string) {
  return value === "无" ? null : value;
}

function required(value: string | undefined, label: string) {
  if (!value) throw new AgendaError(`请填写${label}。`);
  return value;
}

export function registerTools(ctx: Context, agenda: ReturnType<typeof createAgenda>,
  writers: ReadonlySet<string>, readers: ReadonlySet<string>) {
  const service = agenda.service;
  const zone = service.timeZone;
  const clock = (value: string) => displayTime(value, zone);

  function register<const P extends ParameterSchemaSpec>(name: string, description: string, parameters: P,
    call: (args: InferArgs<P>) => string,
  ) {
    const tool = defineTool({
      name, description, parameters,
      output: { schema: { type: "string" }, render: (_args, text) => [{ type: "text", text }] },
      async execute(args) {
        try { return call(args); }
        catch (error) { if (error instanceof AgendaError) return error.message; throw error; }
      },
    });
    ctx.tools.register({
      ...tool,
      async execute(args, exec) {
        const session = exec.agent?.session.id;
        if (!session || !writers.has(session) && !readers.has(session)) return "这个会话没有日程和待办权限。";
        if (!args || typeof args !== "object" || Array.isArray(args)) return tool.execute(args, exec);
        if (!writers.has(session) && (args as Record<string, unknown>).action !== "list") return "这个会话只能查看。";
        // Some providers fill optional fields even when the caller leaves them empty.
        const cleaned = Object.fromEntries(Object.entries(args).flatMap(([key, value]) => {
          const spec = parameters[key];
          if (!spec || spec.required) return [[key, value]];
          if (typeof value === "string") return value.trim() ? [[key, value.trim()]] : [];
          if (value == null || value === 0 || Array.isArray(value) && !value.length) return [];
          return [[key, value]];
        }));
        return tool.execute(cleaned, exec);
      },
    }, { when: ({ agent }) => writers.has(agent.session.id) || readers.has(agent.session.id) });
  }

  function eventLabel(e: AgendaEvent) {
    const rule = e.repeat ? ` · ${{
      day: "每天", weekday: "工作日", week: "每周", month: "每月", year: "每年",
    }[e.repeat.every]}${e.repeat.until ? `至 ${clock(e.repeat.until)}` : ""}` : "";
    return `${e.id} ${e.title} · ${clock(e.start)}${e.allDay ? " 全天" : ""}`
      + (e.end ? ` 至 ${clock(e.end)}${e.allDay ? "之前" : ""}` : "")
      + (e.location ? ` · ${e.location}` : "") + (e.notes ? ` · ${e.notes}` : "") + rule;
  }

  function todoLabel(t: Todo) {
    return `${t.id} ${t.title} · ${t.done ? "已完成" : "未完成"}`
      + (t.due ? ` · 截止 ${clock(t.due)}` : "") + (t.notes ? ` · ${t.notes}` : "");
  }

  register("calendar", "查看、新增、修改或删除本地日程。list 默认从今天起查 7 天。", {
    action: action(["list", "add", "update", "remove"]),
    id: string("日程编号，例如 e12；使用重复日程编号时，修改或删除作用于整个系列"),
    title: string("日程标题，新增时必填"),
    start: string(`开始时间，新增时必填。请用 ${time}。纯日期表示全天`),
    end: string(`结束时间，请用 ${time}。全天结束日期不包含当天。修改时写「无」可清除`),
    from: string(`list 的起点（包含），请用 ${time}`),
    to: string(`list 的终点（不包含），请用 ${time}`),
    location: string("地点，修改时写「无」可清除"),
    notes: string("备注，修改时写「无」可清除"),
    repeat: string("重复频率 day、weekday（周一到周五）、week、month 或 year；修改时写「无」停止重复"),
    until: string(`最后一次重复的开始日期或时刻（包含），请用 ${time}。修改时写「无」取消截止`),
    occurrence: string("remove 时仅删除这一次，填发生日期 YYYY-MM-DD"),
  }, args => {
    const { action, title, start, end, location, notes, until, occurrence } = args;
    if (action === "list") {
      const defaults = defaultRange(zone);
      return service.events({ from: args.from ?? defaults.from, to: args.to ?? defaults.to })
        .map(eventLabel).join("\n") || "这段时间没有日程。";
    }
    if (action === "remove") {
      const id = required(args.id, "日程编号");
      const removed = service.removeEvent(id, { occurrence });
      return removed ? `已删除 ${id.split("@")[0]}${occurrence ? `（${occurrence} 这一次）` : ""}。` : "找不到这个日程。";
    }

    const repeat = { every: clear(args.repeat), until: clear(until) };
    if (action === "add") {
      const rule = repeat.every ? { every: repeat.every as Repeat["every"], until: repeat.until ?? undefined } : undefined;
      if (!rule && repeat.until) throw new AgendaError("请先填写重复频率。");
      const { event, overlaps } = agenda.addEventForAgent({
        title: required(title, "日程标题"), start: required(start, "开始时间"),
        end: clear(end) ?? undefined, location: clear(location) ?? undefined, notes: clear(notes) ?? undefined, repeat: rule,
      });
      const conflicts = overlaps.map(e => `${e.title}（${e.id}，${clock(e.start)}）`).join("、");
      return `已添加 ${eventLabel(event)}${conflicts ? `。和 ${conflicts} 重叠` : ""}。`;
    }
    const event = service.updateEvent(required(args.id, "日程编号"), {
      title, start, end: clear(end), location: clear(location), notes: clear(notes),
      repeat: repeat.every === null ? null : repeat.every !== undefined || repeat.until !== undefined
        ? { every: repeat.every, until: repeat.until } : undefined,
    });
    return `已更新 ${eventLabel(event)}。`;
  });

  register("todo", "查看、新增、修改、删除待办，或用 done 勾掉一条。list 默认只看未完成。", {
    action: action(["list", "add", "update", "remove", "done"]),
    id: string("待办编号，例如 t7"),
    title: string("待办标题，新增时必填"),
    notes: string("备注，修改时写「无」可清除"),
    due: string(`截止时间，请用 ${time}。修改时写「无」可清除`),
    includeDone: { type: "boolean", description: "list 是否同时显示已完成" },
    status: string("update 时可填「未完成」或「已完成」"),
  }, args => {
    const { action, title, notes, due, status } = args;
    if (action === "list") return service.todos({ includeDone: args.includeDone }).map(todoLabel).join("\n")
      || (args.includeDone ? "没有待办。" : "没有未完成的待办。");
    if (action === "add") {
      const todo = agenda.addTodoForAgent({ title: required(title, "待办标题"), notes: clear(notes) ?? undefined, due: clear(due) ?? undefined });
      return `已添加 ${todoLabel(todo)}。`;
    }
    const id = required(args.id, "待办编号");
    if (action === "remove") return service.removeTodo(id) ? `已删除 ${id}。` : "找不到这个待办。";
    if (action === "done") {
      const todo = service.updateTodo(id, { done: true });
      return `已完成 ${todo.id} ${todo.title}。`;
    }
    if (status && status !== "已完成" && status !== "未完成") throw new AgendaError("状态请用「已完成」或「未完成」。");
    const todo = service.updateTodo(id, { title, notes: clear(notes), due: clear(due), done: status ? status === "已完成" : undefined });
    return `已更新 ${todoLabel(todo)}。`;
  });
}
