// Test helper: an in-memory file system with the host's compare-and-swap write. Both read and
// write yield once, so two overlapping runs really interleave.
export function memio(files = {}) {
  const fs = new Map(Object.entries(files));
  const writes = [];
  return {
    files: fs,
    writes,
    read: async (path) => {
      await Promise.resolve();
      return fs.has(path) ? fs.get(path) : null;
    },
    write: async (path, text, expected) => {
      await Promise.resolve();
      const current = fs.has(path) ? fs.get(path) : null;
      if (current !== expected) throw new Error("stale snapshot");
      fs.set(path, text);
      writes.push(path);
      return null;
    },
  };
}
