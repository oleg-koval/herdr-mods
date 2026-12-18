import assert from "node:assert/strict";
import { test } from "node:test";
import { packRows } from "./mods/fielddesk-mod-manager/packs.mjs";

const pack = (name, needs) => ({
  id: `test/${name}`, title: name, members: [`mod:${name}`],
  requires: needs ? { [`test/${needs}`]: {} } : {},
});
const item = (name, enabled) => ({
  id: `mod:${name}`, present: enabled, enabled, canEnable: !enabled, canDisable: enabled,
});

test("enabling a member requires a complete dependency chain", () => {
  const rows = [item("desk", false), item("tools", true), item("base", false)];
  const packs = [pack("desk", "tools"), pack("tools", "base"), pack("base")];
  const result = packRows(rows, packs, []);
  const desk = result.find((row) => row.id === "mod:desk");
  assert.equal(desk.canEnable, false);
  assert.equal(desk.reason, "Needs test/tools");
});

test("dependency cycles and unresolved declarations block pack actions", () => {
  const rows = [item("desk", false), item("tools", true)];
  const cycle = packRows(rows, [pack("desk", "tools"), pack("tools", "desk")], []);
  assert.equal(cycle.find((row) => row.id === "mod:desk").canEnable, false);
  const unreadable = packRows(rows, [pack("tools")], ["another publisher could not be read"]);
  const tools = unreadable.find((row) => row.id === "mod:tools");
  assert.equal(tools.canDisable, false);
  assert.equal(tools.reason, "Pack dependencies unchecked");
});
