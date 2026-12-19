import type { PluginContext } from "@windline/sdk";

// Support older hosts and only include providers already visible to this client.
export function pluginMetadata(ctx: PluginContext, names: Iterable<string>) {
  if (!("pluginMetadata" in ctx) || typeof ctx.pluginMetadata !== "function") return [];
  const plugins = [];
  for (const name of new Set(names)) {
    const metadata = ctx.pluginMetadata(name);
    if (metadata?.displayName || metadata?.icon) {
      plugins.push({ name, displayName: metadata.displayName, icon: metadata.icon });
    }
  }
  return plugins;
}
