const CHECKS = {
  cpu: {
    title: "Investigate CPU usage",
    context: "CPU usage over one second",
    check: "Sample CPU use again over time and identify any processes sustaining high usage.",
  },
  memory: {
    title: "Investigate memory pressure",
    context: "memory pressure",
    check: "Check current pressure, swap activity, and which processes account for the most memory.",
  },
  disk: {
    title: "Investigate disk usage",
    context: "startup data volume use",
    check: "Verify free space and find the largest space consumers without modifying files.",
  },
};

export function healthPrompt(metric, value) {
  if (!Object.hasOwn(CHECKS, metric)) return null;
  const { title, context, check } = CHECKS[metric];
  const reading = value ?? "unavailable";
  return {
    title,
    text: `Fielddesk reported ${reading} for ${context} on this Mac. ${check} Start with read-only checks. If you confirm a problem, propose the smallest fix and how to verify it. Ask before stopping processes, deleting files, or changing settings.`,
  };
}
