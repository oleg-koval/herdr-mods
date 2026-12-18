export function wrapUpTarget(focus, panes) {
  if (!focus?.pane || !focus.terminal) return null;
  const pane = panes.find((entry) => entry.pane === focus.pane && entry.terminal === focus.terminal);
  const command = pane?.app === "codex" ? "$wrap-up" : pane?.app === "claude-code" ? "/wrap-up" : null;
  return command ? { address: pane.terminal, command, idle: pane.status === "idle" } : null;
}

export async function sendWrapUp(exec, { address, command }) {
  // hc marks messages sent from another terminal. Slash commands need the original text.
  const result = await exec("env", ["-u", "HC_TERMINAL_ID", "hc", "send", "--if", "idle", address, command],
    { timeout: 70_000 });
  if (result.code !== 0) throw new Error("hc send failed");
}
