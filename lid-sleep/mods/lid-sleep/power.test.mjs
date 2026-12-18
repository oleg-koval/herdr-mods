import { test } from "node:test";
import assert from "node:assert/strict";
import { awakeFor, awakeScript, badge, readSleep, remaining, sleepDisabled, sleepTimer, toggleSleep } from "./power.js";

test("reads only an explicit system-wide boolean, never treats unknown as On", () => {
  assert.equal(sleepDisabled("System-wide power settings:\n SleepDisabled\t1\n sleep 1\n"), true);
  assert.equal(sleepDisabled(" SleepDisabled 0\n"), false);
  for (const text of ["", "sleep 1", "SleepDisabled 2", "SleepDisabled 1\nSleepDisabled 0"]) {
    assert.throws(() => sleepDisabled(text));
  }
});

test("read failures are unavailable, not a sleep state", async () => {
  await assert.rejects(readSleep(async () => ({ code: 1, stdout: "SleepDisabled 1" })), /Could not read/);
});

for (const current of [0, 1]) {
  test(`toggles from ${current}, requests native authorization, then verifies`, async () => {
    const calls = [];
    const exec = async (command, args, options) => {
      calls.push({ command, args, options });
      return { code: 0, stdout: command === "/bin/ps" ? "" : `SleepDisabled ${calls.length === 1 ? current : 1 - current}`, stderr: "" };
    };
    assert.deepEqual(await toggleSleep(exec), { disabled: current === 0, until: null });
    assert.deepEqual(calls.map(c => c.command).slice(0, 3), ["/usr/bin/pmset", "/usr/bin/osascript", "/usr/bin/pmset"]);
    assert.match(calls[1].args[1], /pkill -f 'herdr-lid-sleep-unti\[l\]='/);
    assert.match(calls[1].args[1], new RegExp(`pmset -a disablesleep ${1 - current}`));
    assert.match(calls[1].args[1], /with administrator privileges$/);
  });
}

test("cancelled authorization and an unconfirmed write never report success", async () => {
  await assert.rejects(toggleSleep(async command => command.endsWith("pmset")
    ? { code: 0, stdout: "SleepDisabled 1" }
    : { code: 1, stderr: "User canceled. (-128)" }), /Cancelled/);
  await assert.rejects(toggleSleep(async () => ({ code: 0, stdout: "SleepDisabled 1" })), /did not confirm/);
});

test("a timer is a root process carrying the tag; anything else is ignored", () => {
  const ps = [
    "root  /bin/sh -c until ... herdr-lid-sleep-until=1800000000 1800000000",
    "alice /bin/sh -c spoof herdr-lid-sleep-until=1900000000 1900000000",
    "root  /bin/sh -c /usr/bin/pkill -f 'herdr-lid-sleep-unti[l]='; t=herdr-lid-sleep-unti; ${t}l=1700000000",
  ].join("\n");
  assert.equal(sleepTimer(ps), 1800000000);
  assert.equal(sleepTimer("root /usr/sbin/securityd -i\n"), null);
});

test("the timer script never carries its own kill pattern's target text", () => {
  const script = awakeScript(1800000000);
  assert.doesNotMatch(script, /herdr-lid-sleep-until=/);
  assert.match(script, /disablesleep 1 \|\| exit 1/);
  assert.match(script, /done; until \/usr\/bin\/pmset -a disablesleep 0; do \/bin\/sleep 30; done'/);
  assert.match(script, /defined\(my \$p = fork\) or exit 1/);
  assert.match(script, /F_SETFD, FD_CLOEXEC\); exec @ARGV; print W 1; exit 1' \/bin\/sh -c '/);
  assert.match(script, /\$\{t\}l=1800000000 1800000000 <\/dev\/null >\/dev\/null 2>&1 \|\| \{ \/usr\/bin\/pmset -a disablesleep 0; exit 1; \}$/);
});

test("remaining time reads in hours and minutes", () => {
  const until = 1800000000, at = s => until * 1000 - s * 1000;
  assert.equal(remaining(until, at(3 * 3600 + 120)), "3h 2m");
  assert.equal(remaining(until, at(45 * 60)), "45m");
  assert.equal(remaining(until, at(20)), "under a minute");
  assert.equal(remaining(until, at(-60)), "under a minute");
});

const stateExec = (calls, sleep, ps) => async (command, args) => {
  calls.push({ command, args });
  if (command === "/usr/bin/osascript") return { code: 0, stdout: "", stderr: "" };
  return { code: 0, stdout: command === "/bin/ps" ? ps : `SleepDisabled ${sleep}`, stderr: "" };
};

test("awake for N hours authorizes once, starts a timer, then verifies both", async () => {
  const now = 1700000000123, until = 1700000000 + 3 * 3600;
  const calls = [];
  const state = await awakeFor(stateExec(calls, 1, `root /bin/sh -c x herdr-lid-sleep-until=${until} ${until}`), 3, now);
  assert.deepEqual(state, { disabled: true, until });
  assert.deepEqual(calls.map(c => c.command), ["/usr/bin/osascript", "/usr/bin/pmset", "/bin/ps"]);
  assert.match(calls[0].args[1], new RegExp(`l=${until} ${until}`));
  assert.match(calls[0].args[1], /with administrator privileges$/);
});

test("a timer that did not start, or an unlisted duration, never reports success", async () => {
  await assert.rejects(awakeFor(stateExec([], 1, ""), 3, 1700000000000), /did not confirm the timer/);
  await assert.rejects(awakeFor(stateExec([], 0, ""), 3, 1700000000000), /did not confirm the timer/);
  await assert.rejects(awakeFor(stateExec([], 1, ""), 4, 1700000000000), /Unsupported/);
});

test("sleep off for good must leave no timer behind", async () => {
  const reads = ["SleepDisabled 0", "SleepDisabled 1"];
  await assert.rejects(toggleSleep(async command => command === "/usr/bin/pmset" ? { code: 0, stdout: reads.shift() }
    : { code: 0, stdout: command === "/bin/ps" ? "root sh herdr-lid-sleep-until=1800000000 1800000000" : "", stderr: "" }), /did not confirm/);
});

test("the toolbar badge stays short: hours rounded up, then minutes", () => {
  const until = 1800000000, at = s => until * 1000 - s * 1000;
  assert.equal(badge(until, at(8 * 3600)), "8h");
  assert.equal(badge(until, at(7 * 3600 + 60)), "8h");
  assert.equal(badge(until, at(3600)), "1h");
  assert.equal(badge(until, at(59 * 60)), "59m");
  assert.equal(badge(until, at(30)), "<1m");
});
