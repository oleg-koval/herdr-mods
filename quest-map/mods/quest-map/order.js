// Pure: step order, soft locks, undo cascade and "next up". Feeds may carry explicit nulls, so
// optional fields are read with Array.isArray and `=== true` rather than destructuring defaults.
// In `tiers`, `after` ids that are not in the missions list are ignored.

const afterOf = (m) => (Array.isArray(m?.after) ? m.after : []);

// Strongly connected groups of the `after` graph (iterative Tarjan, so a long chain cannot
// overflow the stack). Edges point from a mission to the missions it waits on, so a group is
// completed only after every group it depends on. `cyclic` holds every mission that sits in a
// group of two or more, or that lists itself in `after`.
function analyse(list) {
  const byId = new Map(list.map((m) => [m.id, m]));
  const depsOf = (id) => afterOf(byId.get(id)).filter((d) => byId.has(d));
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const group = new Map();
  const cyclic = new Set();
  const tier = new Map();
  let counter = 0;
  let groups = 0;

  const open = (id) => {
    index.set(id, counter);
    low.set(id, counter++);
    stack.push(id);
    onStack.add(id);
    return { id, deps: depsOf(id), next: 0 };
  };

  const close = (id) => {
    const members = [];
    do members.push(stack.pop());
    while (members[members.length - 1] !== id);
    const deps = depsOf(id);
    const loops = members.length > 1 || deps.includes(id);
    for (const member of members) {
      onStack.delete(member);
      group.set(member, groups);
      if (loops) cyclic.add(member);
    }
    groups++;
    // Dependencies lie in groups already closed, so their tiers are known.
    tier.set(id, loops ? 0 : 1 + deps.reduce((hi, d) => Math.max(hi, tier.get(d)), 0));
    for (const member of members) tier.set(member, tier.get(id));
  };

  for (const root of byId.keys()) {
    if (index.has(root)) continue;
    const work = [open(root)];
    while (work.length) {
      const frame = work[work.length - 1];
      if (frame.next < frame.deps.length) {
        const dep = frame.deps[frame.next++];
        if (!index.has(dep)) work.push(open(dep));
        else if (onStack.has(dep)) low.set(frame.id, Math.min(low.get(frame.id), index.get(dep)));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].id;
        low.set(parent, Math.min(low.get(parent), low.get(frame.id)));
      }
      if (low.get(frame.id) === index.get(frame.id)) close(frame.id);
    }
  }
  return { tier, group, cyclic };
}

// Tier = 1 + the highest tier among its `after` missions. Every mission in a cycle gets tier 0
// ("any order") and `cycle` is true, whatever the list order; missions that depend on a cyclic one
// are tiered normally, counting it as 0.
export function tiers(missions, opts) {
  const list = Array.isArray(missions) ? missions : [];
  if (opts?.free) return { tier: Object.fromEntries(list.map((m) => [m.id, 0])), cycle: false };
  const { tier, cyclic } = analyse(list);
  return { tier: Object.fromEntries(tier), cycle: cyclic.size > 0 };
}

// Copies of the missions with every `after` entry removed that points inside the mission's own
// cycle (self-loops included), so a cycle behaves as "any order". Other `after` entries stay.
export function breakCycles(missions) {
  const list = Array.isArray(missions) ? missions : [];
  const { group, cyclic } = analyse(list);
  const out = list.map((m) =>
    cyclic.has(m.id) ? { ...m, after: afterOf(m).filter((d) => group.get(d) !== group.get(m.id)) } : { ...m },
  );
  return { missions: out, cycle: cyclic.size > 0 };
}

// `after` ids that are not done. A caller may pass `known` (a Set of mission ids) to ignore ids
// that do not exist; without it every `after` id counts, so exact answers stay the default. The
// merge layer drops unknown blockers before missions reach the UI anyway.
export function blockers(m, done, known) {
  return afterOf(m).filter((id) => !done.has(id) && (!known || known.has(id)));
}

// Ids to reopen when `id` is undone: itself first, then every done mission that depends on it,
// directly or through another mission, in discovery order.
export function undoCascade(id, missions, done) {
  const list = Array.isArray(missions) ? missions : [];
  const seen = new Set([id]);
  const out = [id];
  for (let i = 0; i < out.length; i++) {
    for (const m of list) {
      if (seen.has(m.id) || !afterOf(m).includes(out[i])) continue;
      seen.add(m.id);
      if (done.has(m.id)) out.push(m.id);
    }
  }
  return out;
}

const party = (m) => (Array.isArray(m?.party) ? m.party : []);

function waitsOnYou(m) {
  const you = party(m).find((p) => p?.you === true);
  if (!you || you.done === true) return false;
  return party(m).some((p) => p !== you && p?.done === true);
}

// Ready (not done, not locked) missions ranked: waits on you, today, lowest tier, list order.
// Cycles count as any order: locks come from the cycle-broken missions, tiers from the original.
export function nextUp(missions, done, view) {
  const list = Array.isArray(missions) ? missions : [];
  const known = new Set(list.map((m) => m.id));
  const { tier } = tiers(list);
  const ranked = breakCycles(list)
    .missions.map((m, index) => ({ m, index }))
    .filter(({ m }) => !done.has(m.id) && blockers(m, done, known).length === 0)
    .filter(({ m }) => view !== "day" || m.today === true)
    .map(({ m, index }) => ({ id: m.id, index, wait: waitsOnYou(m), today: m.today === true, tier: tier[m.id] }));
  ranked.sort((a, b) => Number(b.wait) - Number(a.wait) || Number(b.today) - Number(a.today) || a.tier - b.tier || a.index - b.index);
  return ranked.length ? ranked[0].id : null;
}
