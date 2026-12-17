import { installation } from "./installation";

const site = await installation();
try {
  const browser = Bun.spawn(["node", "test/journey.mjs"], {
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
