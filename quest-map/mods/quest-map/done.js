// Pure: is a mission done, waiting for the checker, or open. A link's own state is the checker's
// word; a hand mark alone only counts for a mission the checker cannot see.
import { isDoneState } from "./status.js";

const linksOf = (m) => (Array.isArray(m?.links) ? m.links.filter((l) => typeof l === "object" && l !== null) : []);
const ofKinds = (links, kinds) => links.filter((l) => kinds.includes(l.t));

// pr and linear links decide when present; otherwise slack and email; anything else is by hand.
const checkedLinks = (m) => {
  const links = linksOf(m);
  return [ofKinds(links, ["pr", "linear"]), ofKinds(links, ["slack", "email"])].find((l) => l.length > 0);
};

export const hasCheck = (m) => checkedLinks(m) !== undefined;

/** @returns {"done" | "pending" | "open"} */
export function missionStatus(m) {
  const checked = checkedLinks(m);
  const marked = m?.markedDone === true;
  if (!checked) return marked ? "done" : "open";
  if (checked.some((l) => isDoneState(l, l.state))) return "done";
  return marked ? "pending" : "open";
}

export const doneSet = (missions) =>
  new Set((Array.isArray(missions) ? missions : []).filter((m) => missionStatus(m) === "done").map((m) => m.id));

export const confirmedByCheck = (m) => hasCheck(m) && missionStatus(m) === "done";
