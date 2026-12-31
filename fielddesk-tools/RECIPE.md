# Fielddesk Tools

Follow agents from a queue, inspect their session tree and copy a handoff without leaving the terminal. The toolbar shows the repository, offers quick actions and opens local Jev routing activity from its status dot.

## Screenshots

**Project toolbar** (`fielddesk-repo`)

![Atlas project toolbar with a branch, quick actions and a green Jev indicator](preview.png)

| Machine status (`fielddesk-machine-status`) | Weekly quota (`fielddesk-quota`) |
| --- | --- |
| ![CPU use, memory pressure, disk use and local time](screenshots/fielddesk-machine-status.png) | ![Codex and Claude with 64% and 32% of weekly quota remaining](screenshots/fielddesk-quota.png) |

| Spaces (`fielddesk-spaces`) | Agent queue (`fielddesk-queue`) |
| --- | --- |
| ![Atlas expanded to show tabs and their agents](screenshots/fielddesk-spaces.png) | ![Queue grouped by agents needing input, running, idle and done](screenshots/fielddesk-queue.png) |
| **Session tree** (`fielddesk-attention`) | **Handoff** (`fielddesk-handoff`) |
| ![Search filters session with live and idle workers](screenshots/fielddesk-attention.png) | ![Session context and Copy resume note button](screenshots/fielddesk-handoff.png) |
| **New task** (`fielddesk-task`) | **Tab menu** (`fielddesk-tab-menu`) |
| ![New task dialog with a name for the worktree and tab](screenshots/fielddesk-task.png) | ![Tab actions including fork session, copy session ID, pin and close](screenshots/fielddesk-tab-menu.png) |

**Mods and Layouts** (`fielddesk-mod-manager`)

![Installed mods with their sources, sync status, Required checkboxes and controls](screenshots/fielddesk-mod-manager.png)

## Setup

Copy each folder under [mods](mods/) into your Herdr app's `mods/` directory. For the complete arrangement, use [Fielddesk](https://github.com/oleg-koval/herdr-layouts/tree/main/fielddesk).

- `fielddesk-machine-status` fits in a 250 × 28 px footer block beside the quota bars. It shows local time in 24-hour format and, on macOS, CPU use, memory pressure and data-volume use from the computer running Herdr. Health readings refresh about every 15 seconds while the window is visible. Hover a reading for its meaning or click to open a troubleshooting prompt with the current reading. Copy it into an agent running on this Mac. For key bindings, use `fielddesk-machine-status.cpu`, `fielddesk-machine-status.memory`, or `fielddesk-machine-status.disk`. A dash marks a reading that is unavailable.

- `fielddesk-quota` shows weekly subscription quota remaining in a 304 × 28 px block for a status strip. The gear or **Weekly quota settings** in the command palette toggles either provider independently and switches between Classic, Arcade HP, Segments and Loader. **Bar size** offers Small, Medium, Large and Extra Large for both providers. **Bar color** lets you choose Automatic, a solid color, or a gradient separately for Codex and Claude. Green means current, amber means last known, and a gray dot with a dash means unavailable. A failed refresh dims the last reading immediately. Readings also dim after 3 minutes for Codex or 15 for Claude and disappear at reset.
  - Hover for age, reset countdown and a short account fingerprint when available. After six hours, current readings project the weekly average pace to reset. This assumes a seven-day window and steady usage.
  - Click Codex to query the signed-in local App Server (requires Python 3). While visible it checks about every minute, retries the first failure after 15 seconds and checks again on resume.
  - Click Claude to reread the local [Surplus](https://github.com/oleg-koval/surplus) sample at `~/.local/state/surplus/claude-usage.json`. Herdr also checks that file every five seconds. Only the Claude Code status line can publish a newer observation.

- `fielddesk-repo` is a 36 px toolbar. It offers New task, Copy path and Toggle desk panel. The checkmark sends `$wrap-up` to the focused Codex pane or `/wrap-up` to the focused Claude Code pane through `hc` when the session is idle. Install the corresponding skill on the machine running the agent. For Claude Code, register the bare `/wrap-up` command as a personal skill under `~/.claude/skills/wrap-up/SKILL.md`. The Jev icon has two parts: the outer ring is the TypeSafe API key (green when TypeSafe accepts it) and the inner dot is the Jev routing dashboard (green when it answers). When both are green the icon becomes one solid green circle; hover it for both states. Click it or choose **Jev routing** in the command palette. The top section takes a TypeSafe API key in a masked field: **Save** first tests the key with `jev doctor` and stores it in the macOS Keychain (the item `jev setup-key` uses) only if TypeSafe accepts it, and **Test connection** rechecks the key Jev would use now. Like `jev setup-key`, both briefly pass the key as a process argument. A `TYPESAFE_API_KEY` environment variable visible to Herdr wins over the saved key; the panel says so. Each key test is one tiny paid request, so the toolbar reuses a result for 10 minutes. The rest of the panel is a read-only view of current profile modes, actual first-request model switches, model counts, and classifier latency. It refreshes every 10 seconds while open, reports the dashboard’s recent event window and latency sample sizes, and reads only `127.0.0.1:8791` using curl. A **Requests** tab lists every Jev call logged on this Mac, newest first: the last 500 lines of the jevkit ledger (`~/.hermes/logs/jev-ledger.jsonl`: the feature, the result and the latency, and on hover the policy, model, cost and error, never the question text), and under **Older shadow logs** the Claude and Codex shadow logs in `~/.claude/delegation-metrics/` and `~/.codex/delegation-metrics/`. The Codex prompt log includes prompt text, which stays on this Mac. A fuzzy search box filters both lists; every word must match some field. **Refresh** rereads the logs. If the layout's side panel stack (`panel-body`) has a block with id `prs` (a pull-request list) or `review` (for example the [PR Review](../pr-review/RECIPE.md) board with `props: { "role": "board" }`), the toolbar adds a Pull requests or Review queue button that opens and closes it.
- `fielddesk-mod-manager` opens from the gear beside the Jev icon or **Mods and Layouts** in the command palette. The summary compares Harness-managed files on this computer with the last sync manifest, explains that built-ins follow Herdr updates, and reports Marketplace availability. **Check updates** rechecks the manifest and refreshes the Marketplace catalog when configured: a remote catalog through `claude plugin marketplace update <name>`, with the name from `"fielddesk_marketplace"` in Herdr's `settings.json` (without it the installed catalog is checked as it is). A local Git catalog is checked at its current revision. **Fielddesk status** opens the checker for approved managed revisions from an active Fielddesk sidebar. The table shows each item's source and status, the active layout and mods in use, and a personal **Required** checklist. Enable and Disable restore or park eligible items, and **Update** applies an available Marketplace update.
- `fielddesk-task` creates or reopens a Git worktree for a named task. It runs Git in the selected workspace and opens a terminal there after creation.
- `fielddesk-queue` orders agents by attention status. Running starts expanded and Idle, Done, and Stopped start collapsed. The queue remembers which groups you expand or collapse. A layout can add a `fielddesk-urgent` block using this mod with props `{"urgent": true}` above Spaces to separate Needs input from the rest of the queue. Selecting an agent focuses its pane or previews its terminal. Under each name it shows the space and the session's one-line context (the `herdr_context_label` label, `herdr.context` by default). With [Cache Expiry](../cache-expiry/README.md) installed, idle and done agents get a small dot that cools from hot to cold with their prompt cache; hover it for the idle time.
- `fielddesk-attention` shows the selected Space’s session tree and worker status. Only sessions with worker lineage appear. It reads Herdr's reported state and never starts workers.
- `fielddesk-tab-menu` gives the top strip and Spaces tabs the same right-click actions, including Rename, New tab, Copy session id, Pin tab and the close actions. Fork session uses the agent's own CLI to open a Codex or Claude Code conversation in a new tab in the same space, leaving the original open. Fork and Copy session id require a session ID reported by the agent's hook (see [Cache Expiry](../cache-expiry/README.md) for Codex). Pinning moves the tab to the front of its space and stores its id in `fielddesk.pinned-tabs`. Bulk close skips pinned tabs and uses Herdr's prompts for live agents.
- `patches/fielddesk-tabs.patch` makes a tab strip that uses that menu and shows pinned tabs (a pin icon, no close button, a divider after the group, drags kept inside their group). Herdr's tab strip always opens its own `menu` and knows nothing of pins, so this is a patch on a copy of Herdr's `tabs` mod, not a mod of its own; it carries only our changes and works on whichever `tabs` version you have. Make the copy and apply it:

  ```sh
  herdr-app do mod.clone '{"name":"tabs","as":"fielddesk-tabs"}'
  cd ~/.config/herdr-app/mods/fielddesk-tabs
  patch -p1 < /path/to/herdr-mods/fielddesk-tools/patches/fielddesk-tabs.patch
  cp /path/to/herdr-mods/fielddesk-tools/mods/fielddesk-spaces/tab-title.js ./tab-title.js
  ```

  Then set `"mod": "fielddesk-tabs"` for the tab strip block in your layout (the published [Fielddesk](https://github.com/oleg-koval/herdr-layouts/tree/main/fielddesk) layout uses Herdr's own `tabs` there). The copied helper gives both locations the same tab names. If `patch` rejects a hunk after a Herdr update, re-clone `tabs` and reapply the changes to the fresh copy.
- `fielddesk-handoff` shows session context and copies a handoff note on request. It reads the `herdr.context` terminal label by default. Set `herdr_context_label` in Herdr's `settings.json` to use an existing label.
- `fielddesk-spaces` replaces Herdr's built-in `spaces` block (`"content": { "mod": "fielddesk-spaces" }` in the layout). Spaces are grouped under collapsible machine headings in local-then-name order; spaces without a remote machine appear under “This computer.” Each space shows its agent count and expands to its tabs and individually selectable agents; the header has a select-all box and one Expand all / Collapse all button, and a box appears on a row's avatar on hover. With spaces selected, a bar offers Rename (prefix and suffix), Merge (every tab of the other spaces moves into the first selected one, by parking each terminal and labelling it into that space, so programs keep running but split layouts are not kept) and Close. Merge and Close ask first through Herdr's `confirm` mod with space, tab and live-agent counts. It leaves out worktree nesting, drag reordering and rail mode.
- On macOS with Karabiner-Elements, the [Fielddesk space shortcut rule](karabiner/fielddesk-space-shortcuts.json) turns Caps Lock into a momentary space switcher in Herdr. Hold it to see digits on the space avatars. Press **1–9** or **0** for the tenth space, then release Caps Lock to restore the avatars. A tap sends Escape. Copy the rule to `~/.config/karabiner/assets/complex_modifications/`, enable it in Karabiner and place it above any other Caps Lock rule. It uses `~/.local/bin/herdr-app` and applies only while Herdr is in front.
- **Check mod status** in the Spaces header, or in the command palette, compares installed Fielddesk files on reachable machines with the herdr-mods pin in dotfiles. It uses GitHub CLI on the desktop and Python 3 on each checked machine. Click a machine's status for the approved and upstream revisions and the last verified result.

- **Goose Owner**: with `goose-owner` on your login PATH, merge `"goose": {"name":"Goose Owner","icon":"icons/goose.svg","run":["goose-owner","session"]}` into the `programs` object in Herdr Desktop's `programs.json`. Pick its goose icon in New space. A blank starter opens a fresh interactive session; a message or files use `goose-owner run --interactive --text=…` so the conversation stays open. Starter text is a process argument; do not include secrets. Other goose launchers keep their configured behavior.
- The spaces header's `+` opens New space (right-click it for a blank space; `fielddesk-spaces.new` opens it from a key). Type a name, search your GitHub repos through `gh` (cached 6 hours in `~/.cache/fielddesk/repos.json`), type or paste a first message and drop or paste files, then pick the agent by its logo. Create opens the space in the repo's checkout, or clones it first; with no repo it starts in `~/.herdr/threads`. Start in plan mode is checked on each new dialog for Codex, Claude Code, Gemini CLI, OpenCode, and GitHub Copilot. Uncheck it to start normally. Codex uses Python 3 and Herdr Core to enter Plan mode before sending the starter. Terminal starts a plain shell and sends nothing. Which repos and folders is set in Herdr's `settings.json`; without it you get your own repos, found in and cloned to `~/code`:

  ```json
  "fielddesk_repos": {
    "owners": ["my-org", "my-user"],
    "scan": ["~/code", "~/work"],
    "cloneDir": "~/code",
    "roots": { "my-org": "~/work" },
    "tailnets": { "example.com": ["work-org"] }
  }
  ```

  `owners`: users or orgs to list. `scan`: folders whose subfolders are checked for a clone. `cloneDir`: where a missing repo is cloned, as `<cloneDir>/<repo>`. `roots`: a clone folder per owner. `tailnets`: more owners to list while this computer is connected to that Tailscale tailnet (its name as `tailscale status --json` gives it in `CurrentTailnet.Name`), added to `owners`, or to your own repos when `owners` is empty. When Tailscale is missing or stopped they are left out.

Verify a live agent can be reached from the queue, a named task opens the expected worktree, and the Jev icon opens the routing view.

**Codex in Jev routing.** The panel shows the latest local launch decision written by the `codex-jev` launcher from [dotfiles](https://github.com/oleg-koval/dotfiles). This is the model and effort chosen for the opening prompt, or an indication that Codex defaults were kept. The row reads local state independently of the Hermes dashboard.

**Consolidate a space.** Use the layers icon in the repository strip or **Consolidate space** in the
command palette to collect handoffs from a local space's ready single-pane
Codex and Claude tabs. Fielddesk opens one new Codex session with the handoff
index and keeps the notes in a private folder under
`~/.local/state/herdr-consolidation/`. Once the new session saves its summary
and finishes its turn, Fielddesk closes the original tabs automatically.
Keep the dialog open while the action runs. If the summary takes more than
four minutes, the originals stay open. Once it finishes, reopen the action
and choose **Close original tabs**. Fielddesk uses Herdr Core's
guarded send for idle and finished sessions. If Core lacks `hc send --if done`,
acknowledge the finished sessions listed in the dialog before retrying. In
Codex, pressing Left Arrow at an empty prompt acknowledges the finished turn.
A source may report done after writing its handoff.
Pinned tabs and unsupported tabs stay open. If a source has advanced
since its handoff, reset the action and consolidate again before closing it.

For development against Herdr Core v0.1.22, the optional
[guarded-done patch](patches/herdr-core-0.1.22-guarded-done.patch) adds the
`done` value to the exact-status guard. Apply it in the Core source checkout
and build with the [Core build instructions](https://github.com/herdrdev/herdr-core/tree/v0.1.22#build-from-source).
Fielddesk checks the installed CLI's schema before using the option.
