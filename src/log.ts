import type { PluginContext } from "@windline/sdk";

export function warn(ctx: PluginContext, message: string): void {
  try { ctx.log(message); } catch { /* Diagnostics must not change HTTP responses. */ }
}
