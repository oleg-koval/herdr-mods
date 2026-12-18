import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { rules: [{ manipulators: [caps, ...digits] }] } = JSON.parse(
  readFileSync(new URL("./fielddesk-space-shortcuts.json", import.meta.url), "utf8"),
);

test("only Herdr receives the held Caps Lock shortcut commands", () => {
  assert.deepEqual(caps.conditions, [
    { type: "frontmost_application_if", bundle_identifiers: ["^dev\\.herdr\\.app$"] },
  ]);
  assert.equal(caps.from.key_code, "caps_lock");
  const [{ set_variable: held }, press] = caps.to;
  assert.equal(held.value, 1);
  assert.equal(held.key_up_value, 0);
  assert.ok(press.shell_command.endsWith(".jump-start"));
  assert.ok(caps.to_after_key_up[0].shell_command.endsWith(".jump-stop"));
  assert.deepEqual(digits.map(({ from }) => from.key_code), [..."1234567890"]);
  for (const { from, conditions, to } of digits) {
    assert.deepEqual(conditions, [...caps.conditions, { type: "variable_if", name: held.name, value: 1 }]);
    assert.ok(to[0].shell_command.endsWith(`.jump-${from.key_code}`));
  }
});
