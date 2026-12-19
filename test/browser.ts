import { installation } from "./installation";

const hotReload = process.argv.includes("--hot-reload");
const site = await installation({ hotReload });
try {
  const browser = Bun.spawn(["node", hotReload ? "test/hot-reload.mjs" : "test/journey.mjs"], {
    stdin: Buffer.from(
      JSON.stringify({ url: site.url, username: site.username, password: site.password, home: site.home }),
    ),
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exitCode = await browser.exited;
} finally {
  await site.close();
}
