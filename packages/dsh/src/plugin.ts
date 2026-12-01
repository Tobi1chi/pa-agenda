import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { resolveDshHome } from "@deepseek-ai/dsh-home-paths";
import Schema from "@deepseek-ai/schemastery";
import { createAgenda, type PaAgenda } from "@pa-agenda/core";
import { registerTools } from "./tools.ts";

export type { AgendaEvent, PaAgenda, Todo } from "@pa-agenda/core";

declare module "@deepseek-ai/cordis" {
  interface Context { paAgenda: PaAgenda }
}

export const name = "pa-agenda";
export const inject = ["tools"];

export interface Config {
  timeZone?: string;
  writers?: string[];
  readers?: string[];
}

const writers = ["pa-main"];
const readers = ["pa-info"];

export const Config: Schema<Config> = Schema.object({
  timeZone: Schema.string(),
  writers: Schema.array(Schema.string()).default(writers),
  readers: Schema.array(Schema.string()).default(readers),
});

export function apply(ctx: Context, config: Config = {}) {
  const root = process.env.PA_DATA_DIR?.trim() || join(resolveDshHome(), "pa");
  const agenda = createAgenda({
    dbPath: join(root, "pa-agenda", "agenda.sqlite"),
    timeZone: config.timeZone || undefined,
    onListenerError: error => ctx.logger(name).warn("日程变更回调失败。", error),
  });
  ctx.effect(() => () => agenda.close());
  ctx.provide("paAgenda", agenda.service);
  registerTools(ctx, agenda, new Set(config.writers ?? writers), new Set(config.readers ?? readers));
}
