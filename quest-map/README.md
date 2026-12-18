# Quest Map

A Herdr Desktop mod that turns the day's work into a quest map: goals with missions, what is
unlocked next, and simple XP for finishing things. It reads a daily feed file, checks link status
(for example whether a pull request has merged), and keeps its own marks in a small state file.

Status: under construction. Only the pure logic modules (mission ids, feed shape checks and more to
follow) exist so far; there is no view yet and no screenshots.

Tests: `npm test` from the repo root.

Preview: the command palette entry "Quest map: preview with sample data" opens the map as a tab with
the bundled invented sample (`fixtures/quest-fixture.json`) instead of your quest files, for demos
and theme previews. The setting "Developer: use sample data" does the same for the overlay.

Cards: click a step to open its card on the right (why it is next, order, links with their state,
Mark done / Do it anyway / Undo). Marks go to `state.json` and XP lines to `xp-log-<year>.jsonl` in
`~/Documents/start-of-day/quests/`; with the sample data nothing is written (marks stay in memory).

Keyboard: arrows move between markers (a ring shows where you are), Enter opens the card, Esc closes
the card and then the map, W / T switch This week / Today, N opens the next-up step. The setting "Key
that closes the map" adds M (default), Tab, or nothing besides Esc. Zoom keys come with the viewport.

Status check: opening the map and the Refresh button run the check (at most once per 10 minutes; the
Retry button on a source ignores that). `gh` reads pull requests; Linear, Slack and Gmail are read by
short headless Claude runs started in a fresh empty folder outside your home. Only the checker writes
`status.json`. The header button "Sources · Checked 11:22 · 1 needs attention" opens the sources panel (ok, not
connected with how to Connect it in Claude, or didn't answer with Retry). A check older than 30
minutes is marked stale and every link shows its "as of" time. The sample data never runs a check:
the developer setting "Developer: sample status check" picks the sample result (ok, GitHub did not
answer, Gmail not connected) from `fixtures/status-<ok|fail|off>.json`; `preview.json` may carry
`"status":"fail"` and `"sources":true` (open the panel) for pointer-free screenshots.

Visual checks without a pointer (developer only): a file `fixtures/preview.json` in the installed
mod folder (never shipped) turns the sample data on and steers it, for example
`{"open":"<mission id>","focus":"<mission id>","do":"mark"}` or `{"view":"day","emptyDay":true}`.
The same file can point the map at a scratch folder instead of the sample data:
`{"root":"/abs/scratch","open":"<id>","script":[{"action":"mark","id":"<id>"},{"action":"force","id":"<id>"},{"action":"undo","id":"<id>"}]}`.
The mod then reads and writes `feed.json`, `status.json`, `state.json` and the `xp-*` files under that
folder (real file IO), runs the script once through the normal action path and writes `dev-result.json`
there (each step's status and toast). Without that file the switch is inert.

## Known limits

- In a later year, undoing a manual payment made in an earlier year clears the mark but keeps the XP:
  the year rollup stores no payment source, so the old payment cannot be told apart from a checked one.
- A year log over 1 MiB may roll up short: the host reads files up to 1 MiB and what it does with a
  larger one is not documented. It would take thousands of events in one year.
