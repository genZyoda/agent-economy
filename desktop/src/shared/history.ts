// Back and forward through the places the owner visits in the window, like a
// browser: an app in the rail, the item open in the detail pane, a brief,
// the calendar, Connections and Sessions. Visiting a new place after going
// back drops the places ahead, and the same place twice in a row is one
// entry. Pure, tested.

export interface Place {
  folder: string;
  sel?: string;
  calendar: boolean;
  settings: boolean;
  brief?: string;
  sessions: boolean;
  session?: string;
}

export interface Nav {
  stack: Place[];
  at: number;
}

/** How many places are kept; the oldest go first. */
export const NAV_MAX = 100;

const same = (a: Place | undefined, b: Place) =>
  !!a &&
  a.folder === b.folder &&
  a.sel === b.sel &&
  a.calendar === b.calendar &&
  a.settings === b.settings &&
  a.brief === b.brief &&
  a.sessions === b.sessions &&
  (!b.sessions || a.session === b.session);

export const startNav = (place: Place): Nav => ({ stack: [place], at: 0 });

export const here = (n: Nav): Place | undefined => n.stack[n.at];

/** The owner went somewhere: a new entry after the current one, or nothing when it's where they are. */
export function visit(n: Nav, place: Place): Nav {
  if (same(here(n), place)) return n;
  const stack = [...n.stack.slice(0, n.at + 1), place].slice(-NAV_MAX);
  return { stack, at: stack.length - 1 };
}

/** The current place changed without the owner going anywhere (its item finished, say): no new entry. */
export function settle(n: Nav, place: Place): Nav {
  if (same(here(n), place)) return n;
  const stack = [...n.stack];
  stack[n.at] = place;
  return { stack, at: n.at };
}

export const canBack = (n: Nav) => n.at > 0;
export const canForward = (n: Nav) => n.at < n.stack.length - 1;

export function back(n: Nav): Nav {
  return canBack(n) ? { stack: n.stack, at: n.at - 1 } : n;
}

export function forward(n: Nav): Nav {
  return canForward(n) ? { stack: n.stack, at: n.at + 1 } : n;
}
