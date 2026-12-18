// One run at a time. A call while a run is in flight does not start another one beside it: it asks
// for exactly one more run after the current one ends, and every such caller waits for that run.
// Used for the reload, so two overlapping reloads never read and pay on the same stale snapshot.

/** @param {() => Promise<void>} task @returns {() => Promise<void>} */
export function singleFlight(task) {
  let chain = null;
  let again = false;
  const loop = async () => {
    let error = null;
    try {
      do {
        again = false;
        error = null;
        try {
          await task();
        } catch (e) {
          error = e;
        }
      } while (again);
    } finally {
      chain = null;
    }
    if (error !== null) throw error;
  };
  return () => {
    if (chain !== null) {
      again = true;
      return chain;
    }
    chain = loop();
    return chain;
  };
}
