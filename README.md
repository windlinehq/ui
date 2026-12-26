# Windline UI

A web interface for Windline Core that listens on loopback by default. It discovers sign-in methods through `auth@1`, works with projects and conversations through `agent@1`, and edits explicitly exposed plugin configuration through Core’s token-bound config API. The browser uses the approved Windline shell, IBM Plex Sans, Monaspace Neon, and the local brand and icon assets.

The model picker, settings and sign-in chooser use plugin icons from Core. Declare `icon` in the plugin’s `windline.json` as a relative image path or as `{ "path": "src/icon.svg", "monochrome": true }`. Upgrade Core before installing plugins with the new manifest fields.

## Install from source

Use Bun, Git, and an initialized Windline home. Windline installs `@windline/sdk` 0.6.0 from npm. You can keep the UI checkout anywhere outside the installed plugins folder.

Upgrade Core first. This UI subscribes to `core:PluginPostLoad`, which older
versions of Core reject. Run the command below from the UI checkout using
the same Windline home as Agent, your inference harness and your identity
provider. A running runtime starts the UI as part of installation.

```sh
windline plugin install --local . --copy
```

Open tabs refresh their model and settings choices when providers change.
The sign-in page also picks up new sign-in methods. For example, if you
install LocalAuth after opening the UI, its form appears without a page
reload.

For development and integration tests, keep sibling checkouts named `core`, `agent`, and `ui`. Build Core's workspace SDK with `(cd ../core && bun install && bun run build:sdk)`, then run `bun install --frozen-lockfile --ignore-scripts` in the UI checkout.

To work directly from the checkout, choose `windline plugin install --local . --symlink` in place of the copy command. Keep the checkout and its dependencies in place. The plugin builds its browser bundle at startup. [Enable hot reload](#frontend-hot-reload) to pick up frontend edits directly from the checkout.

### Frontend hot reload

Hot reload is off by default and affects every open browser connected to that installation. On a development installation, run `windline config set windline-ui hotReload true` and restart the runtime once. The watcher uses the installed plugin directory, so a copied installation only sees edits to that copy.

- Saves to bundled CSS under `web/` update open tabs in place. Changes to the active theme’s `theme.css` or `theme.json` also apply in place. During development, checkout themes take priority over installed themes with the same ID. Installed-only themes remain available and the watcher never overwrites saved themes.
- JavaScript and TypeScript edits that change the browser bundle reload the page. The UI plugin and running turns stay alive. Sign-in and text drafts survive. Reload waits for pending sends, draft attachments and staged settings changes to clear. Other temporary page state can reset.
- Failed rebuilds leave the last successful build in place. Check the runtime logs for details and save again after fixing the error. For server changes under `src/`, run `windline plugin reload ui`. This restarts the UI listener and can interrupt connected tabs. Restart Windline after changing third-party dependencies.

Set `hotReload` to `false` and restart to disable the watcher.

### Local chat with Codex

Install [Agent](https://github.com/windlinehq/agent), [Codex](https://github.com/windlinehq/codex) and [localauth](https://github.com/windlinehq/localauth) in the same Windline home. Stop the regular runtime during setup because plugin commands also start the UI listener. Use the same Core checkout throughout. If needed, substitute `bun ../core/bin/windline.ts` for `windline`.

For a new installation, initialize localauth and create a Core user. Skip these steps if the user can already sign in.

```sh
windline plugin localauth setup
windline user create asher
```

Find your Core user ID in the sidebar account menu or run `windline user list` in the same Windline home. Use `windline user info asher` to check the login attachments for an ID. The ID may differ from your sign-in name.

For a trusted local operator, replace `asher` below with that ID. Codex requires native tools. Some actions can run without an Agent prompt. Keep the default read-only Codex sandbox unless you need writes.

```sh
windline plugin ui setup asher windline-codex --native-tools --settings --browse
windline config set windline-agent allowUnmediatedNativeTools true
windline config set windline-codex allowNativeTools true
```

The setup command grants project management, session creation, model discovery and inference for the selected provider. It covers the user, the localauth issuer and the Agent service, creating a dedicated Agent account if unbound. Existing session ownership rules still apply. A principal bound to the UI plugin can further restrict access. Running setup again adds missing grants and preserves existing permissions. Omitting a flag does not revoke prior grants.

- `--native-tools` grants `inference.native_tools.use`. Both operator configuration switches above are also required.
- `--settings` grants `config.plugins.<plugin>.read` and `.write` for the shared Agent and selected provider configuration. Changes can affect other users.
- `--project-settings` grants the user, issuer and Agent service read and override access for installed Agent, Files, Shell and Context plugins. This flag grants no installation-wide writes. Use Agent and Core with SDK 0.3.3 or later.
- `--context-settings` separately grants read and write access to Windline Context configuration. This includes the shared persona, instruction patterns and compaction threshold. Grant it only to trusted operators. Agent also needs `context.prompt.read` on its service account as described in the Context setup instructions.
- `--browse` allows listing directory names within `projectRoots`, falling back to the server account’s home directory. Set narrow roots on shared systems. Manual path entry works without this grant.
- `--files` independently grants the file viewer access to supported files anywhere the server account can read. Omit it to keep disk reads disabled for a new account.

In Settings, open a plugin and choose a project from **Applying settings for**. You can also open the gear beside a project in the project switcher. **All projects** edits the shared defaults. A project shows only settings the plugin allows it to override. Choose **Use inherited value** and save to remove an override. Drafts stay separate as you switch projects.

Saved settings apply to future runs. A model chosen explicitly for a session or in **Edit project** takes precedence over the Agent default.

For a new sign-in, run `windline plugin localauth user attach asher alice` and enter a password at the hidden prompts. This links the username `alice` to Core user `asher`. Check `windline plugin codex status` and use `windline plugin codex login` if needed. The plugin has its own Codex home.

```sh
windline config validate
windline runtime start
```

Open [Windline](http://127.0.0.1:7418/), sign in and add a project. The composer indicates missing run permissions or configuration before sending. Select the model name to turn the composer into a model picker. Changes take effect as you choose them. Press Escape or close the picker to return to your draft and attachments. Reasoning levels and Fast mode appear when supported. Starred models are saved in this browser for your account and appear first the next time you open the picker. In large catalogues, the model list groups models under provider and family tabs (and splits compound names such as Fusion into their lead model), filters them as you type across every provider, and loads rows in batches as you scroll.

### Approval behavior

The composer shows the approval mode for a new session beside the model picker. It starts in Manual unless an operator changes **Default approval mode** in **Settings → Windline Agent → Tools and approvals**. That default applies to all users. Pick a different mode in the composer to override it for one session. Existing sessions keep their saved mode, and forks start in Manual. Only the owner can change a session's mode while it is idle.

- **Manual** asks about each tool approval request.
- **Auto** approves exact matches on the operator's allowlist and asks about everything else.
- **Bypass** approves every permitted tool request. This can allow commands to write files or access the network beyond the initial sandbox.
- **Restricted** declines tool approval requests.

Other writers use Manual unless the session is Restricted. Tool permissions still apply in all modes. Questions still need an answer, and some native tools can run without asking.

## Configuration

### Network access

All UI settings are optional. The default is `http://127.0.0.1:7418`. Loopback also accepts `localhost`. Port 0 picks an available port and logs it.

For LAN access, set `host` to a private IP assigned to this machine. The UI listens on **one address**. Switching addresses replaces the loopback listener. On a trusted network you can enable HTTP explicitly by setting the host alone.

```sh
windline config set windline-ui host '"10.10.1.5"'
windline config validate
windline service restart
```

In this example, open `http://10.10.1.5:7418` from a device on the LAN. **Plain HTTP leaves credentials and session cookies unencrypted.** Prefer HTTPS or an encrypted private network. Restrict firewall access to trusted devices and keep the port off the public internet. Some browser features such as clipboard access require a secure context.

For Tailscale, use the machine's Tailscale IP as `host`. Set `hostnames` to authorize additional exact DNS names such as the machine’s full MagicDNS name. DNS must already point to the bound address. The server accepts loopback, private IPv4, the shared IPv4 range used by Tailscale, and unique local IPv6 addresses. Wildcard and public binds are rejected.

### HTTPS

Use a PEM certificate chain trusted by your devices that covers the DNS name or IP you open. Keep the unencrypted PEM private key readable only by the service account, outside any shared workspace. Set both absolute file paths in the same `tls` table. This example uses the home's `config.toml`.

```toml
[windline-ui]
host = "100.75.1.1"
port = 7418
hostnames = ["box.example.ts.net"]
tls = { certFile = "/etc/windline/box.crt", keyFile = "/etc/windline/box.key" }
```

Restart the service and open `https://box.example.ts.net:7418`. Reload renewed certificates with `windline service restart`. A missing or invalid certificate or key prevents the UI from starting. Check the startup log after a restart. Use `windline config unset windline-ui host` to return to loopback. Remove `tls` and `hostnames` as well to restore the default HTTP origin.

The UI validates the request host, port and scheme and requires same-origin API submissions. Forwarded headers cannot override these checks. Public hosting and TLS termination at a reverse proxy are unsupported.

### Files in replies

With Windline Files installed and `attach` available to the model, ask for a file to be attached to the conversation. The reply shows images inline and provides a download button for each file. Select a filename to preview it or browse the other attachments. Editing a prompt restores only the files you sent.

In **Settings → Files**, **Maximum attachment size** controls the per-file limit for `attach`. It defaults to 20 MiB and can go up to the 50 MiB batch limit. Composer uploads have a separate limit.

Agent keeps a copy with the session. Downloads work without `ui.files.read` and survive changes to the workspace. A workspace link still opens the current file on disk.

### Project browser and file viewer

```toml
[windline-ui]
port = 7418
projectRoots = ["/srv/windline/workspaces"]
allowHardlinkedFiles = false
```

The project folder is the starting directory for relative paths. Absolute paths and parent paths work anywhere on the host. Grant `ui.files.read` only to people trusted to read the server account’s files, including configuration and secrets. The folder picker’s `projectRoots` setting only controls browsing. Hardlinked files require `allowHardlinkedFiles = true`.

When upgrading, remove `fileRoots` and `restrictFilesToWorkspace` from the UI configuration and `allowedWorkspaceRoots` from Agent. Review existing preview grants before restarting.

On Windows local drives and Linux with procfs, the viewer accepts regular files up to 1 MiB (UTF-8 text or PNG, JPEG, GIF, WebP and SVG images). The server checks the resolved path and the opened descriptor. Disk access is independent of the model’s tool permissions. The viewer shows transcript diffs even when disk reads are disabled. Disk contents reflect the current checkout, which can differ from the historical diff.

Click a workspace link in a reply to preview the file. Links such as `src/auth.ts:37` jump to the specified line. Web links open a preview card with the host and full URL. Choose **Open in browser** to visit the site. Remote images are treated as web links.

## Operation and recovery

- Sign-in uses provider forms, additional challenges, redirects, and device codes. Redirect providers must accept the callback at the browser’s origin under `/api/auth/callback` and return their parameters by GET. The UI server keeps the Core token in memory. The browser sends an opaque session ID in the HttpOnly `wl_session` cookie. The UI ignores session IDs in URLs and removes the obsolete `_wl_auth` reload marker from old links. Expiry, revocation, logout and plugin shutdown invalidate access. Restarting the UI requires signing in again.
- Select the project name in the sidebar to search, switch, add, or edit projects. Select **Choose folder** to browse without leaving the sidebar. **Use this folder** confirms the selection. The back arrow returns to the form without changing it. Select the pencil to type a path, or enter one directly if you lack browsing permission.
- In **Add project** or **Edit project**, choose a project icon or use the image button to upload a picture. The browser makes a 96 × 96 PNG thumbnail. Select the folder to clear a custom icon. Saving updates the project for everyone through `agent@1`.
- Drag an idle session onto another session in the same project to nest it. Drag a child to **Move to top level** to detach it. The session menu also offers **Set parent**, **Change parent**, and **Remove parent**. The original source of a fork stays linked.
- Ctrl/⌘ K opens search, Ctrl/⌘ B toggles the sidebar, Alt ↑ goes to a parent session, and Shift Enter inserts a line break. Use the history filters to restore an archived session. Editing brings a prompt and its attachments back to the composer. Rewinding changes conversation history and leaves workspace files alone.
- Text drafts and project selection are saved per account in tab session storage. Preferences are local to the browser. Draft file bytes are memory-only and disappear on reload. Sending uploads up to 10 files, 20 MiB each and 50 MiB total. Provider limits may be lower. Sent files load from Agent by session, message, and blob ID.
- A fetch event stream carries coalesced direct deltas to the submitting owner. On reconnect the UI reconciles Agent history, run status, queue, and pending interactions. A running turn can replay up to four million serialized characters while the same UI process is alive. Other surfaces and shared sessions rely on Agent’s committed messages and events. Agent cancels pending interactions when it restarts.
- Approval behavior is stored per session. The owner can change it while the session is idle; runs started by other users remain Manual or Restricted. Bypass takes effect as soon as you select it and remains subject to Agent permissions.
- History pages contain 50 messages. With forward-only Agent versions the server scans in bounded pages to find the tail. Long histories can take longer there. Older child sessions without verified parent run IDs are grouped as linked children. Context counts depend on provider usage reports.
- Turn off **Settings → Chat → Collapse the agent’s work** to see progress updates and tool groups inline. With this setting on, **Working** opens during the run and folds into **Worked** when the reply finishes. In either view, expand a group to inspect individual steps.
- Turn on **Settings → Chat → Show token usage** to see provider-reported counts beneath each reply’s model name. This preference defaults to off and stays in this browser.
- **Settings → Chat → Auto-scroll** follows replies at the bottom of the conversation. Turn it off to hold your position while a reply arrives. You can still jump to the latest message.
- **Settings → Chat → Notifications** offers sounds and desktop alerts for completed or failed replies and requests for input. Both default to off and require an open Windline tab. Desktop alerts require browser permission and appear only while you’re away from that chat. They omit conversation text. After a reload, click or press a key to enable sound playback.
- **Settings → Appearance → Reading** changes chat and code font sizes and the width of the conversation and composer. These preferences stay in this browser.
- In **Settings → Windline Agent**, search for a model by name, ID, or provider. Favorites are shared with the composer. Choose effort and Fast mode separately when available. **Default** in the effort menu leaves reasoning effort up to the provider. **Hidden models** and **Hidden tools** group searchable checkboxes by provider. Use **Save changes** to apply the draft. These controls need Core and Agent with the SDK 0.3.1 picker metadata.
- Plugin configuration fields appear only when their schema marks them editable. Make changes in the browser draft and use the floating bar to save or discard them. Dynamic choices update from the current draft. Fields that are not live take effect after restart; a stale page offers a reload before saving. Reset a value with **Use default**. Actions use the provider’s current description, ask for confirmation when required, and keep write-only inputs transient.

## Development and verification

The HTTPS test generates a temporary certificate with the OpenSSL CLI. The integration suite expects sibling `core`, `agent`, `codex`, and `localauth` checkouts with dependencies installed. Build the sibling SDK first. Browser checks also use Node and Chromium.

```sh
(cd ../agent && bun install)
(cd ../codex && bun install)
(cd ../localauth && bun install)
bun run typecheck
bun test
bun test/installation.ts
bunx playwright install chromium
bun run browser
bun run browser --hot-reload
bun run browser --project-settings
```

Set `CHROMIUM` for an existing executable, `SCREENSHOTS` for a different output folder, and `REFERENCE_URL` for a running local prototype. The browser journey compares the main panel, header, composer, input, and toolbar geometry with that reference at desktop and mobile sizes. It writes PNGs to the ignored screenshots directory. The tests create temporary homes and accounts, exercise real Core, Agent and localauth, and remove the homes on shutdown. The browser journey uses deterministic test inference. The Codex integration suite runs the real Windline Codex plugin against its local test app-server. No paid model, provider credentials or existing user data are needed.

The server entry and lifecycle are in `src/index.ts`. The typed scope adapters, session store, asset builder, file checks, and event stream are separate modules under `src`. The browser transport, state reconciliation, user actions, and presentation live in `web`. The transcript mapper is TypeScript. The interactive shell retains the prototype’s classic scripts and keyed DOM updates. Type checking covers the TypeScript modules, and browser tests cover the JavaScript integration.

## License

AGPL-3.0-only. Font and Lucide notices are included alongside the bundled assets.
