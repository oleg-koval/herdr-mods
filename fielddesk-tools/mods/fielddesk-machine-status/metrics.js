export function cpuUsage(stdout) {
  const rows = [...stdout.matchAll(/^\s*(\d+)[ \t]+(\d+)[ \t]+(\d+)[ \t]+\d+\.\d+[ \t]+\d+\.\d+[ \t]+\d+\.\d+\s*$/gm)];
  // iostat's first sample is averaged since boot.
  const sample = rows[1];
  if (!sample || sample.slice(1).some((field) => Number(field) > 100)) return null;
  return 100 - Number(sample[3]);
}

export function memoryPressure(stdout) {
  // The sysctl returns the userspace NOTE_MEMORYSTATUS_PRESSURE flags.
  return new Map([["1", "Normal"], ["2", "High"], ["4", "Critical"]]).get(stdout.trim()) ?? null;
}

export function diskUsage(stdout) {
  const value = /^\S+[ \t]+\d+[ \t]+\d+[ \t]+-?\d+[ \t]+(\d+)%[ \t]+\/System\/Volumes\/Data[ \t]*$/m.exec(stdout);
  return value ? Number(value[1]) : null;
}

export const localTime = (date) => [date.getHours(), date.getMinutes()]
  .map((part) => String(part).padStart(2, "0")).join(":");
