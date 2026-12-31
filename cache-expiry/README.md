# Cache Expiry

See every Claude Code and Codex session in [Herdr Desktop](https://github.com/herdrdev/herdr-app) by prompt-cache temperature and context size, and act on it: compact, save a handover, clear, and apply the handover to the fresh conversation.

![Sessions list: each session's cache temperature, context size, and Compact, Handover, Apply and Restart buttons](screenshots/sessions.png)

| Toolbar dot (focused tab) | Settings |
| --- | --- |
| ![Cache icon with the focused tab's cache colour](screenshots/toolbar.png) | ![Settings tab](screenshots/settings.png) |

## Install

Requires macOS, Herdr Desktop with `hc` on your PATH, `jq`, and Python 3 for the optional Codex reader.

One line copies the mod into Herdr and adds its Claude hook to `~/.claude/settings.json` (backed up first; a hook already there is kept):

```sh
curl -fsSL https://raw.githubusercontent.com/oleg-koval/herdr-mods/main/install.sh | sh -s cache-expiry
```

Then restart running Claude sessions (or send each one a prompt) and click the cache icon in the toolbar. For Codex, add its hook as described under [Codex cache hits](#codex-cache-hits).

Or by hand:

1. Copy the mod into Herdr's app home:
   ```sh
   git clone https://github.com/oleg-koval/herdr-mods.git
   cp -R herdr-mods/cache-expiry/mods/cache-expiry ~/.config/herdr-app/mods/
   ```
2. Register the Claude hook. It labels each terminal with its conversation and records the transcript path the mod reads. Add it to `~/.claude/settings.json` under both `SessionStart` and `UserPromptSubmit`:
   ```json
   { "hooks": [{ "type": "command", "command": "bash \"$HOME/.config/herdr-app/mods/cache-expiry/claude-hook.sh\"" }] }
   ```
   It needs `jq`, does nothing outside Herdr terminals, and never blocks.
3. Optional, for Codex: register `codex-cache-hook.py` as described under [Codex cache hits](#codex-cache-hits).
4. Restart running Claude sessions (or send them one prompt) so the hook labels them. Click the cache icon in the toolbar.

Herdr mods run with your account's privileges. Read the files before installing.

## How it works

Tells you when a Claude terminal's prompt cache has gone cold. Each Claude agent's status circle cools from hot to cold as its cache ages, so you can see at a glance which conversations will be rewritten at the cache-write price on the next prompt. Switching to a cold conversation posts one toast that names its space and tab.

Copy [mods/cache-expiry](mods/cache-expiry/) into Herdr's `mods/` directory. It publishes the circle colours that [Agent Brief](../agent-brief/RECIPE.md) draws, posts the toast, and shows a cache icon with a status dot. The dot is the focused tab's own cache: its colour runs from your hot colour to your cold colour as that conversation idles towards its provider's cache lifetime (see [Cache lifetime](#cache-lifetime)). A Codex session whose hook or reader gave no request time falls back to its cache-hit rate (100% hot, 0% cold). It is muted when the focused tab has no Claude or Codex session or no sample yet. Hover for this tab's state plus the totals over every tracked cache.

Herdr runs a mod only while its block is in the layout, so the indicator keeps it working. The first time Herdr sees the folder it docks the indicator at the bottom of the shown layout. Move it anywhere you like, for example under Agent Brief:

```json
{ "type": "column", "size": { "px": 300 }, "children": [
  { "type": "block", "content": { "mod": "agent-brief" }, "size": { "weight": 1 } },
  { "type": "block", "content": { "mod": "cache-expiry" }, "size": { "px": 26 }, "resizable": false }
] }
```

If you remove the block, the circles stop cooling and the toast stops.

## Sessions

Click the cache icon (or run **Cache sessions** from the command palette) to open the dialog on **Sessions**: every Claude and Codex session, hottest first, each with its colour, a bar for the warmth left, and a line such as `warm · cold in 23m · 161k tokens`, `cold · idle 2h 5m`, or `97% of input cached on the last request`. Click a row to go to that tab.

Type in the search box to narrow the list to sessions whose space or tab name holds every word you type. **By space** groups the sessions under one header per space, hottest space first, with each space's warm and cold count; click a header to fold it. Searching keeps every matching group open. The choice between **List** and **By space** is remembered, and **Reset to defaults** leaves it alone.

**Clear** appears after the handover is saved. In an idle or done tab, click it and then **Confirm** to send `/clear` to Claude or `/new` to Codex. The conversation starts fresh in the same tab.

## Context and Compact

Each row shows the context the session's newest request carried (`258k ctx`): for Claude, input plus cache reads and writes from the transcript; for Codex, the input tokens of the last sampled request. From **Compact from** (default 200k, in Settings) the pill turns amber and the **Compact** button (arrows pointing in) lights up; it sends `/compact` to that session while it is idle or done.

## Handover

**Restart with handover** runs all three steps below in one click. The row stays locked for the whole operation, and the conversation continues in the same tab.

1. **Save handover** (down arrow) asks the session to write its goal, state, decisions and leftover tasks to `~/.local/state/herdr-handover/<terminal>.md`. The row is locked until the file is written and the agent is idle. If the save times out, check the tab and retry.
2. **Clear** starts the new conversation. Herdr verifies that the conversation ID changed in the same terminal. It reads the Claude SessionStart hook's `claude.session` label or uses Codex's `/status` panel. If it cannot verify the reset, Herdr keeps the saved handover and shows an error.
3. **Apply handover** (play) sends the archived note from `applied/<terminal>-<time>.md` to the fresh conversation. Once the agent starts its turn, Herdr closes the dialog and focuses the same tab. If the agent does not respond, Herdr keeps both copies so you can check the tab and retry.

A `<terminal>.json` beside each handover records when it was asked for and which conversation asked. A per-terminal lock serializes save, clear and apply. Text goes to the session with `hc send`, run without `HC_TERMINAL_ID` so the slash commands reach the composer directly.

## Settings

The dialog's **Settings** tab holds the settings. Every change applies at once.

| Setting | Default | What it does |
| --- | --- | --- |
| Cooling circles | on | Idle and done circles in Agent Brief cool from hot to cold. Off keeps the status colours. |
| Hot colour | Orange | A cache that was just used. |
| Cold colour | Blue | A cache that has expired. |
| Provider cache time | on | Each session counts against its provider's own cache lifetime (below). |
| Cold after | 55 min | Your own expiry time for every Claude and Codex session. Used only when Provider cache time is off. |
| Toast on a cold tab | on | When you switch to a cold Claude tab, one toast names its space and tab. |
| Toast stays | 12 s | How long the toast stays. |
| Warn from | 80k tokens | Smaller conversations get no toast and no cold mark. |
| Compact from | 200k tokens | Sessions with more context get a Compact button in the sessions list. |

The same settings are declared in `mod.json`, so a Settings screen with a Mods page lists them too. Values are stored with `setShared` under `cache-expiry.*`; **Reset to defaults** clears them. An older install's `config.json` is imported once on first run; anything already set in the dialog wins.

The mod reads the local transcript that `claude-hook.sh` records for each terminal in `~/.local/state/herdr-idle/<terminal>`, using `tail`. Without that hook state there is nothing to cool, and the mod does nothing.

## Cache lifetime

With **Provider cache time** on (the default), each session counts against the cache lifetime its provider actually gives it:

- **Claude**: every request's usage in the transcript says which cache it wrote, `cache_creation.ephemeral_1h_input_tokens` (1 hour) or `ephemeral_5m_input_tokens` (5 minutes). The newest write decides; a turn that only reads the cache keeps it. A session that has shown neither counts as 1 hour.
- **Codex**: 30 minutes after the last request, OpenAI's default minimum lifetime for GPT-5.6 and later and the typical one for GPT-5.5 ([prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)). The request time comes from the Codex hook or the local reader.

Turn it off to use **Cold after** for every session instead.

## Codex cache hits

The tooltip shows how many Codex sessions have reported usage and their aggregate cache-hit percentage. Agent Brief shows each sampled session's percentage. These percentages measure cached input tokens from the last reported request per session. A zero-hit request shows 0%. Codex sessions also cool with time once a sample carries its request time (see [Cache lifetime](#cache-lifetime)); the cold-tab toast is still Claude-only.

On macOS, the mod can read the last token counters from a local Codex session in `~/.codex/sessions` while its foreground process holds exactly one matching rollout open. Only the two counts are returned to Herdr. Detached, remote, and unmatched sessions stay unsampled until a hook report arrives.

Register the installed `codex-cache-hook.py` with Codex under both `SessionStart` and `PostModelRequest`. Use a Codex CLI with `PostModelRequest` support, Python 3, and `hc` on the terminal's PATH. For each event, add a group like this inside `hooks` in `~/.codex/hooks.json`. Substitute the actual Herdr app directory if yours differs:

```json
{ "hooks": [{ "type": "command", "command": "python3 \"$HOME/.config/herdr-app/mods/cache-expiry/codex-cache-hook.py\"", "timeout": 4 }] }
```

Review the hook entries in Codex with `/hooks`, then start or resume Codex in Herdr. The hook writes only the session ID and numeric usage to Herdr terminal labels. It does not read prompts or transcripts or make network requests.

Verify that a Claude terminal still cools as before and that a completed Codex request adds a percentage to Agent Brief and updates the tooltip. Run `npm test` and `python3 -B -m unittest discover -s cache-expiry/tests` for the logic and hook checks.
