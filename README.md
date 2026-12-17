# Windline UI

A loopback web surface for Windline Core. It discovers sign-in methods through `auth@1`, works with projects and conversations through `agent@1`, and renders each installed `settings@1` provider’s schema. The browser uses the approved Windline shell, IBM Plex Sans, Monaspace Neon, and the local brand and icon assets.

## Install from source

Use Bun, Git, and an initialized Windline home. Keep sibling checkouts named `core`, `agent`, and `ui`. This revision links the sibling SDK because it needs its new auth helpers and Agent types. Use Core at `347b30a` or a compatible later revision and Agent at `768f645` or later. Use that Core for the running service as well.

From the UI checkout, with the service stopped, install a fresh copy into the same home as Agent, your inference harness, and your identity provider.

```sh
export WINDLINE_HOME="${WINDLINE_HOME:-$HOME/.windline}"
(cd ../core && bun install && bun run build:sdk)
bun install --frozen-lockfile
plugin="$WINDLINE_HOME/plugins/windline-ui"
mkdir "$plugin" &&
  cp -R windline.json src web "$plugin/" &&
  ln -s "$PWD/node_modules" "$plugin/node_modules"
```

Keep the checkout and its dependencies in place. Core looks for a real plugin directory. The plugin builds its browser bundle at startup. For development, copy changed source and web files into the installed directory and restart the runtime. Use the isolated tests below to run directly from source.

Follow the setup guides for [Agent](https://github.com/windlinehq/agent), your chosen harness, and [localauth](https://github.com/windlinehq/localauth). Have the operator set up the Agent service principal and configure the harness credentials. With localauth installed, provision a new local user once.

```sh
windline plugin localauth setup
windline user create asher
```

### Permissions

Core enforces permissions independently of plugin manifests. For local sign-in the dedicated `localauth-issuer` must cover the user’s effective rights. Review these grants together before enrolling the account. This example is for a user who can manage projects and run one provider. Run with Bun from this checkout after setting `WINDLINE_PROVIDER` to the harness plugin name. Keep the regular runtime stopped during administration.

```ts
import { startCore } from "@windline/core";
import { inferencePermissions } from "@windline/sdk";

const provider = process.env.WINDLINE_PROVIDER;
if (!provider) throw new Error("Set WINDLINE_PROVIDER first");
const core = await startCore({ home: process.env.WINDLINE_HOME });
try {
  for (const user of ["asher", "localauth-issuer"]) {
    for (const permission of [
      "agent.projects.read", "agent.projects.write", "agent.sessions.create",
      "inference.models.read", "inference.run",
      inferencePermissions.providerRun(provider),
    ]) core.permissions.grantUserPermission(user, permission);
  }
} finally {
  await core.stop();
}
```

- Project information is shared under Agent’s project permissions. Session access is owner-based unless the operator grants access explicitly. Avoid blanket session grants to ordinary users.
- Grant `settings.providers.<provider>.read`, `.write`, or `.action.<id>` as appropriate. Actions and writes also need read access. Provider settings can change behavior for other users. A principal bound to the UI plugin can further restrict access.
- Grant `ui.files.read` only to people trusted to read the configured workspaces. Apply the same issuer checks for optional grants. Native tools can require additional harness-specific grants.
- The UI accepts no browser-supplied proof. It verifies the Core token and signs a fresh provider-specific delegation on the server. No UI service account or database access is required.

Finish enrollment with the hidden password prompt and start Core.

```sh
windline plugin localauth user attach asher alice
windline config validate
windline runtime start
```

Open [Windline](http://127.0.0.1:7418/) and sign in with username `alice`. Choose an absolute project folder and select a model in the composer. If the CLI on PATH uses a different Core, run `bun ../core/bin/windline.ts` in its place.

## Configuration

Both UI keys are optional in the home’s `config.toml`. The default port is 7418. Port 0 chooses an available port and logs it. The listener binds to IPv4 loopback only and accepts the matching localhost or 127.0.0.1 host and port. Keep it local. Public hosting and forwarded origins are unsupported.

```toml
[windline-ui]
port = 7418
fileRoots = ["/srv/windline/workspaces"]

[windline-agent]
allowedWorkspaceRoots = ["/srv/windline/workspaces"]
```

Disk reads are disabled by default. On Linux with procfs, a file must be a single-link regular UTF-8 text file up to 1 MiB within the authorized session’s current project and a configured root. The server checks the opened descriptor too. Set narrow roots without secrets. Anyone allowed to create projects and read files could select folders within those roots. Disk access is independent of the model’s tool permissions. The viewer shows transcript diffs even when disk reads are disabled. Disk contents reflect the current checkout, which can differ from the historical diff.

## Operation and recovery

- Sign-in uses provider forms, additional challenges, redirects, and device codes. Redirect providers must accept the loopback callback and return their parameters by GET. Only opaque handles go in HttpOnly cookies. Expiry, revocation, logout and plugin shutdown invalidate access. Restarting the UI requires signing in again.
- Ctrl/⌘ K opens search, Ctrl/⌘ B toggles the sidebar, Alt ↑ goes to a parent session, and Shift Enter inserts a line break. Use the history filters to restore an archived session. Editing brings a prompt and its attachments back to the composer. Rewinding changes conversation history and leaves workspace files alone.
- Text drafts and project selection are saved per account in tab session storage. Preferences are local to the browser. Draft file bytes are memory-only and disappear on reload. Sending uploads up to 10 files, 20 MiB each and 50 MiB total. Provider limits may be lower. Sent files load from Agent by session, message, and blob ID.
- A fetch event stream carries coalesced direct deltas to the submitting owner. On reconnect the UI reconciles Agent history, run status, queue, and pending interactions. A running turn can replay up to four million serialized characters while the same UI process is alive. Other surfaces and shared sessions rely on Agent’s committed messages and events. Agent cancels pending interactions when it restarts.
- History pages contain 50 messages. With forward-only Agent versions the server scans in bounded pages to find the tail. Long histories can take longer there. Older child sessions without verified parent run IDs are grouped as linked children. Context counts depend on provider usage reports.
- Settings changes marked live take effect through the provider. Save or discard configured changes before reloading. Preserving unsaved changes across restart depends on the provider. A conflict, an expired session, or an uncertain action result requires reviewing the latest state. Mutations are never automatically replayed.

## Development and verification

The integration suite expects sibling `core`, `agent`, and `localauth` checkouts with dependencies installed. Build the sibling SDK first. Browser checks also use Node and Chromium.

```sh
(cd ../agent && bun install)
(cd ../localauth && bun install)
bun run typecheck
bun test
bun test/installation.ts
bunx playwright install chromium
bun run browser
```

Set `CHROMIUM` for an existing executable, `SCREENSHOTS` for a different output folder, and `REFERENCE_URL` for a running local prototype. The browser journey compares the main panel, header, composer, input, and toolbar geometry with that reference at desktop and mobile sizes. It writes PNGs to the ignored screenshots directory. The tests create temporary homes and accounts, exercise real Core, Agent and localauth, and remove the homes on shutdown. Only the test plugin supplies deterministic inference. No paid model, provider credentials or existing user data are needed.

The server entry and lifecycle are in `src/index.ts`. The typed scope adapters, session store, asset builder, file checks, and event stream are separate modules under `src`. The browser transport, state reconciliation, user actions, and presentation live in `web`. The transcript mapper is TypeScript. The interactive shell retains the prototype’s classic scripts and keyed DOM updates. Type checking covers the TypeScript modules, and browser tests cover the JavaScript integration.

## License

AGPL-3.0-only. Font and Lucide notices are included alongside the bundled assets.
