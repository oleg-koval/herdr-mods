# herdr-mods

Native add-on packs for Herdr Desktop. Each top-level folder except `docs/`, `schemas/` and
`tests/` is one pack: `<pack>/mods/<mod>/` holds the mods it installs, `RECIPE.md` or `README.md`
explains it, and its tests sit beside the code (`*.test.mjs`) or in `<pack>/tests/` (Python).
`install.sh` copies a pack's mods into `~/.config/herdr-app/mods` and may add Claude Code hooks.

## Verify

Run all of these before a pull request; CI runs the same set on Node 24.

```sh
npm test                                                   # node --test, every *.test.mjs
python3 -B -m unittest discover -s cache-expiry/tests
python3 -B -m unittest discover -s fielddesk-tools/tests
uvx ruff@0.17.6 check .                                    # Python lint
```

## Boundaries

- Never run `install.sh` against the real Herdr home or `~/.claude/settings.json` to test a
  change. Set `HOME` (or `HERDR_APP_HOME` and `CLAUDE_SETTINGS`) to a temporary folder and
  `HERDR_MODS_SRC` to the checkout, as `tests/install.test.mjs` does.
- Tests, PR bodies and screenshots use made-up names, paths and session data, never real ones.
- A UI change needs before/after screenshots of the changed mod on the same PR.
- Do not weaken or delete a test to get CI green; fix the code or say the test is wrong and why.
