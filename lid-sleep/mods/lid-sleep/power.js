export const AWAKE_HOURS = [1, 2, 3, 5, 8, 13];

// pkill -f also sees the shell that runs it; the bracket keeps the pattern from matching itself.
const STOP_TIMER = "/usr/bin/pkill -f 'herdr-lid-sleep-unti[l]='";

export function sleepDisabled(output) {
  const values = [...output.matchAll(/^\s*SleepDisabled\s+([01])\s*$/gm)];
  if (values.length !== 1) throw new Error("macOS did not report a valid sleep setting.");
  return values[0][1] === "1";
}

// Only a root process can restore sleep, so a tagged process owned by anyone else is not a timer.
export function sleepTimer(psOutput) {
  const ends = [...psOutput.matchAll(/^\s*root\s+.*herdr-lid-sleep-until=(\d+)\b/gm)].map(m => Number(m[1]));
  return ends.length ? Math.max(...ends) : null;
}

export function remaining(until, now) {
  const minutes = Math.ceil((until * 1000 - now) / 60000);
  if (minutes <= 1) return "under a minute";
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

// Fits on the toolbar icon: whole hours rounded up, minutes under an hour.
export function badge(until, now) {
  const minutes = Math.ceil((until * 1000 - now) / 60000);
  if (minutes >= 60) return `${Math.ceil(minutes / 60)}h`;
  return minutes <= 1 ? "<1m" : `${minutes}m`;
}

export function setSleepScript(disabled) {
  return `${STOP_TIMER}; /usr/bin/pmset -a disablesleep ${disabled ? 1 : 0}`;
}

// Polls the wall clock instead of one long sleep, so time the Mac spends asleep still counts.
// The tag is assembled at run time so this script's own command line never carries it.
// A plain `&` child did not outlive the call when Herdr ran it. This returns only once the
// child has exec'd in a session of its own (the close-on-exec pipe hits EOF), so killing the
// caller's process group or tree spares it and `ps` already shows it; a failed fork or exec
// exits nonzero instead.
const DETACH = "/usr/bin/perl -MPOSIX -MFcntl -e 'pipe(R, W) or exit 1; defined(my $p = fork) or exit 1; "
  + "if ($p) { close W; exit(<R> ? 1 : 0) } close R; POSIX::setsid(); fcntl(W, F_SETFD, FD_CLOEXEC); "
  + "exec @ARGV; print W 1; exit 1'";
export function awakeScript(until) {
  // Keeps retrying the restore, so a failed pmset never leaves sleep off with no timer.
  const loop = "until [ $(/bin/date +%s) -ge $1 ]; do /bin/sleep 30; done; "
    + "until /usr/bin/pmset -a disablesleep 0; do /bin/sleep 30; done";
  return `${STOP_TIMER}; /usr/bin/pmset -a disablesleep 1 || exit 1; t=herdr-lid-sleep-unti; `
    + `${DETACH} /bin/sh -c '${loop}' \${t}l=${until} ${until} </dev/null >/dev/null 2>&1 `
    + `|| { /usr/bin/pmset -a disablesleep 0; exit 1; }`;
}

const appleString = s => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export async function readSleep(exec) {
  const result = await exec("/usr/bin/pmset", ["-g"], { timeout: 5000 });
  if (result.code !== 0) throw new Error("Could not read macOS sleep settings.");
  return sleepDisabled(result.stdout);
}

async function readTimer(exec) {
  const result = await exec("/bin/ps", ["-axww", "-o", "user=,command="], { timeout: 5000 });
  if (result.code !== 0) throw new Error("Could not read the sleep timer.");
  return sleepTimer(result.stdout);
}

export async function readState(exec) {
  const disabled = await readSleep(exec);
  return { disabled, until: disabled ? await readTimer(exec) : null };
}

async function runAsAdmin(exec, shell) {
  const script = `do shell script ${appleString(shell)} with administrator privileges`;
  const result = await exec("/usr/bin/osascript", ["-e", script], { timeout: 120000 });
  if (result.code !== 0) {
    const cancelled = /-128|cancell?ed/i.test(result.stderr);
    throw new Error(cancelled ? "Cancelled. Sleep setting was not changed." : "macOS could not change sleep. Try again and authorize the change.");
  }
}

export async function toggleSleep(exec) {
  const target = !(await readSleep(exec));
  await runAsAdmin(exec, setSleepScript(target));
  const state = await readState(exec);
  if (state.disabled !== target || state.until !== null) throw new Error("macOS did not confirm the change. Try again.");
  return state;
}

export async function awakeFor(exec, hours, now) {
  if (!AWAKE_HOURS.includes(hours)) throw new Error(`Unsupported timer: ${hours} hours.`);
  const until = Math.floor(now / 1000) + hours * 3600;
  await runAsAdmin(exec, awakeScript(until));
  const state = await readState(exec);
  if (!state.disabled || state.until !== until) throw new Error("macOS did not confirm the timer. Try again.");
  return state;
}
