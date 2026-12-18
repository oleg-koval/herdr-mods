import { test } from "node:test";
import assert from "node:assert/strict";
import { readJsonFile, writeJsonAtomic, appendLine } from "./store.js";

test("readJsonFile returns null for missing and corrupt files", async () => {
  assert.equal(await readJsonFile("a", async () => null), null);
  assert.equal(await readJsonFile("a", async () => "{oops"), null);
  assert.equal(await readJsonFile("a", async () => { throw new Error("EACCES"); }), null);
  assert.deepEqual(await readJsonFile("a", async () => '{"x":1}'), { x: 1 });
});

test("writeJsonAtomic retries once after a stale snapshot, then reports the error", async () => {
  let n = 0;
  const io = { read: async () => "{}", write: async () => { n++; if (n < 2) throw new Error("stale"); } };
  assert.equal((await writeJsonAtomic("p", {}, io)).ok, true);
  assert.equal(n, 2);
  let m = 0;
  const bad = { read: async () => "{}", write: async () => { m++; throw new Error("stale"); } };
  const r = await writeJsonAtomic("p", {}, bad);
  assert.equal(r.ok, false);
  assert.match(r.error, /stale/);
  assert.equal(m, 2);
});

test("writeJsonAtomic writes the pretty JSON with the text it read as expected, re-reading on retry", async () => {
  const calls = [];
  const reads = ['{"v":1}', '{"v":2}'];
  const io = {
    read: async () => reads.shift() ?? null,
    write: async (path, text, expected) => {
      calls.push({ path, text, expected });
      if (calls.length === 1) throw new Error("stale");
    },
  };
  assert.deepEqual(await writeJsonAtomic("p.json", { a: 1 }, io), { ok: true });
  assert.deepEqual(calls.map((c) => c.expected), ['{"v":1}', '{"v":2}']);
  assert.equal(calls[0].path, "p.json");
  assert.deepEqual(JSON.parse(calls[0].text), { a: 1 });
});

test("writeJsonAtomic passes null as expected for a new file and reports a failing read", async () => {
  let seen = "unset";
  const ok = { read: async () => null, write: async (p, t, expected) => { seen = expected; } };
  assert.equal((await writeJsonAtomic("p", {}, ok)).ok, true);
  assert.equal(seen, null);
  const broken = { read: async () => { throw new Error("disk gone"); }, write: async () => {} };
  const r = await writeJsonAtomic("p", {}, broken);
  assert.equal(r.ok, false);
  assert.match(r.error, /disk gone/);
});

test("appendLine adds line + newline to the current text and retries once from a fresh read", async () => {
  let text = '{"a":1}\n';
  let n = 0;
  const io = {
    read: async () => text,
    write: async (p, next, expected) => {
      n++;
      if (n === 1) { text = text + '{"other":1}\n'; throw new Error("stale"); }
      assert.equal(expected, text);
      text = next;
    },
  };
  assert.deepEqual(await appendLine("log.jsonl", '{"b":2}', io), { ok: true });
  assert.equal(text, '{"a":1}\n{"other":1}\n{"b":2}\n');
});

test("appendLine starts a new file, repairs a missing final newline and reports a second failure", async () => {
  let out = null;
  await appendLine("l", "x", { read: async () => null, write: async (p, t) => { out = t; } });
  assert.equal(out, "x\n");
  await appendLine("l", "y", { read: async () => "x", write: async (p, t) => { out = t; } });
  assert.equal(out, "x\ny\n");
  const r = await appendLine("l", "z", { read: async () => "", write: async () => { throw new Error("nope"); } });
  assert.equal(r.ok, false);
  assert.match(r.error, /nope/);
});

test("writeJsonAtomic refuses a value JSON cannot encode and writes nothing", async () => {
  let writes = 0;
  const io = { read: async () => null, write: async () => { writes++; } };
  for (const bad of [undefined, () => 1]) {
    const r = await writeJsonAtomic("p", bad, io);
    assert.equal(r.ok, false);
    assert.equal(typeof r.error, "string");
  }
  assert.equal(writes, 0);
});

import { readJsonStrict, appendIfNew, updateJson } from "./store.js";
import { memio } from "./memio.helper.mjs";

test("readJsonStrict: missing only when the read gives null; corrupt for bad JSON, non-objects and read errors", async () => {
  assert.deepEqual(await readJsonStrict("a", async () => null), { status: "missing", value: null });
  assert.deepEqual(await readJsonStrict("a", async () => '{"x":1}'), { status: "ok", value: { x: 1 } });
  for (const bad of ['{"pinned":["g1"],', "[1,2]", "null", '"text"', "42", "", "true"]) {
    const r = await readJsonStrict("a", async () => bad);
    assert.equal(r.status, "corrupt", bad);
    assert.equal(r.value, null);
  }
  const failing = await readJsonStrict("a", async () => { throw new Error("EACCES"); });
  assert.deepEqual(failing, { status: "corrupt", value: null });
});

test("appendIfNew appends the line makeLine builds from the text it just read", async () => {
  const io = memio({ "l": '{"a":1}\n' });
  const seen = [];
  const r = await appendIfNew("l", (text) => { seen.push(text); return '{"b":2}'; }, io);
  assert.deepEqual(r, { ok: true, appended: true });
  assert.deepEqual(seen, ['{"a":1}\n']);
  assert.equal(io.files.get("l"), '{"a":1}\n{"b":2}\n');
});

test("appendIfNew writes nothing when makeLine returns null, and passes '' for a missing file", async () => {
  const io = memio();
  const seen = [];
  const r = await appendIfNew("l", (text) => { seen.push(text); return null; }, io);
  assert.deepEqual(r, { ok: true, appended: false });
  assert.deepEqual(seen, [""]);
  assert.equal(io.writes.length, 0);
  assert.equal(io.files.has("l"), false);
});

test("appendIfNew recomputes against the new text after a stale write and may then decide not to append", async () => {
  const io = memio({ "l": "" });
  const texts = [];
  let first = true;
  const racing = {
    read: io.read,
    write: async (p, t, expected) => {
      if (first) { first = false; io.files.set("l", '{"id":"other"}\n'); }
      return io.write(p, t, expected);
    },
  };
  const r = await appendIfNew("l", (text) => { texts.push(text); return text.includes("other") ? null : '{"id":"mine"}'; }, racing);
  assert.deepEqual(texts, ["", '{"id":"other"}\n']);
  assert.deepEqual(r, { ok: true, appended: false });
  assert.equal(io.files.get("l"), '{"id":"other"}\n');
});

test("appendIfNew reports a second failure and a makeLine that throws, without writing", async () => {
  const bad = { read: async () => "", write: async () => { throw new Error("nope"); } };
  const r = await appendIfNew("l", () => "x", bad);
  assert.equal(r.ok, false);
  assert.equal(r.appended, false);
  assert.match(r.error, /nope/);
  const io = memio();
  const t = await appendIfNew("l", () => { throw new Error("boom"); }, io);
  assert.equal(t.ok, false);
  assert.match(t.error, /boom/);
  assert.equal(io.writes.length, 0);
});

test("updateJson: a missing file starts from null, the result is written with every key update returns", async () => {
  const io = memio();
  assert.deepEqual(await updateJson("s.json", (cur) => ({ ...(cur ?? {}), a: 1 }), io), { ok: true, wrote: true });
  assert.deepEqual(JSON.parse(io.files.get("s.json")), { a: 1 });
});

test("updateJson refuses a corrupt file: nothing is written and corrupt is flagged", async () => {
  for (const bad of ['{"pinned":["g1"],', "[]", "null", '"s"']) {
    const io = memio({ "s.json": bad });
    const r = await updateJson("s.json", () => ({ x: 1 }), io);
    assert.equal(r.ok, false, bad);
    assert.equal(r.corrupt, true);
    assert.equal(io.writes.length, 0);
    assert.equal(io.files.get("s.json"), bad);
  }
});

test("updateJson re-reads after a stale write, recomputes from the new object and may skip with null", async () => {
  const io = memio({ "s.json": '{"v":1}' });
  let first = true;
  const racing = {
    read: io.read,
    write: async (p, t, expected) => {
      if (first) { first = false; io.files.set("s.json", '{"v":1,"other":true}'); }
      return io.write(p, t, expected);
    },
  };
  const r = await updateJson("s.json", (cur) => ({ ...cur, mine: true }), racing);
  assert.deepEqual(r, { ok: true, wrote: true });
  assert.deepEqual(JSON.parse(io.files.get("s.json")), { v: 1, other: true, mine: true });
  const skip = await updateJson("s.json", () => null, io);
  assert.deepEqual(skip, { ok: true, wrote: false });
});
