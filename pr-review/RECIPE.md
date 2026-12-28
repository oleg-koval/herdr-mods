# PR Review

A review board with a queue, repository filters, retry actions and an optional macOS Dock badge. It requires a separate, compatible `pr-autoreview` engine with `panel --json` support. This pack includes only the Herdr interface.

![PR Review showing all five pull requests with their status and available actions](preview.png)

<details>
<summary>What the PR Review Guard shortcut opens</summary>

`pr-review-guard` runs in the background. Its shortcut selects the existing PR review tab or opens a new one on **Needs you**. The optional Dock badge uses the same count.

![Needs you view opened by the guard, with three pull requests requiring attention](screenshots/pr-review-guard.png)

</details>

Copy both folders under [mods](mods/) into Herdr's `mods/` directory. Open a tab using `mod: "pr-review"` and `props: { "role": "board" }`, or open `pr-review-guard` and bind a key to `pr-review-guard.open`. Set the board's `bin` prop to use a custom executable path.

**Repos** lists the repos the engine knows. Type an `owner/repo` (or paste its GitHub link) in the filter and an "Add" row appears on top; Enter adds it, and the engine then reviews every open PR in that repo, even ones nobody asked you to review. A repo added this way shows "added by you" and a Remove button; Ignore pauses it without forgetting it. It needs the engine commands `repos add` and `repos remove`; an older engine answers with its usage line.

**Review setup** (the last view in the sidebar) chooses what the engine runs: the default for every repo, plus an override per repo. Edit opens a form: a searchable list of the review skills found on the machine (user skills and installed plugins whose name or description mentions a review), a model, and the skill's optional parameters. Parameters come from the skill's `argument-hint`: `[a|b|c]` becomes choices, `[--flag]` a switch, `[--flag a|b]` choices for that flag and `[--flag <x>]` a text box. Flags the engine controls itself (`--post`, `--fix`, `--no-fix`, `--no-artifact`) are never offered. Only the engine's built-in skill is marked tested; any other skill may fail under the engine's tool guard. It needs the engine commands `review-config` and `skills`; an older engine shows "engine too old".

**Version** (in the Setup form) runs an unpublished version of a plugin skill: paste the PR link (or a GitHub stack link, which pins the stack's top PR) and press Pin. The engine resolves the PR to its head commit and the form shows the commit, its title, the stack below it down to the trunk, PRs stacked on top that it leaves out, and where it found the skill. Save stays off until the typed PR is pinned. Reviews then load that exact commit with `--plugin-dir`, so later pushes to the PR are not used; the form says when the PR has moved. Use installed goes back. It needs the engine commands `review-config preview-source` and `source-status`.

**Why** (a button on a failed, human-needed or colliding PR, and on a Run that errored; Ctrl-W) explains the recorded reasons in plain words with likely causes and next steps, then shows what the run's log says: how the run ended, guard denials, failed tool calls and the CLI's own error output. It can open the log and retry a failed PR. It needs the engine command `why`.

**Re-run** (a button on a ready, human-needed, colliding, done or new-commits PR) reviews it again with the current Review setup: at the same commit, or for a new-commits PR at its new head (by default only the commits since your review). The first press only arms it; the second deletes the auto-reviewer's own unsubmitted draft (never one you edited) and queues the PR. It needs the engine command `rerun`; on a new-commits PR it appears only when the engine lists that status in the panel's `rerunnable`.

**Design** (the leftmost button on a PR row; Ctrl-D on the selected row) asks the engine to run a design check, which posts its questions as draft comments. The engine decides each PR's state (`design_state` in `panel --json`) and the board only draws it: a pulsing accent-coloured button means a check is suggested; a grey button means one can run but is not suggested; a dim button that does nothing means it is blocked (queued or running, a review is running, the questions from the last check are still open, the PR is a draft with no change, or the last check failed), and hovering it shows the engine's reason. A blocked button ignores clicks, Tab and Ctrl-D, so a check never runs twice. It needs the engine command `design`; an engine that sends no `design_state` shows no Design button.

**Approve** (the check-mark button on a PR row) sends one approving review to GitHub at the PR's current commit, at the first press. **Approve all (N)** next to the filter, on Needs you only, approves every PR the list shows (filtered or not): the first press arms it and says how many, the second sends them; Esc, a filter change or another view cancels. The status line says what happened ("Approved 5 of 6 · 1 not approved, reason on its row"); an approved PR leaves Needs you, and one that was not keeps its reason on its row and in the button's tooltip. The engine refuses a PR whose review is queued or running, your own PR, a closed or draft PR, and a PR that holds your unsent draft review (GitHub allows one; send or delete it first). It needs the engine command `approve`; an older engine answers "engine too old".

The engine may read local review state and perform GitHub actions when you choose them. The board reads the engine's supported-command marker before invoking it. The optional guard refreshes the Dock count; close its overlay before removing it.

Verify that a missing engine is reported as unavailable and that an installed compatible engine yields the expected queue.
