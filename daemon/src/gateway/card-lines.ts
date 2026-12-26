const MOST_NAMED = 5;

/** A list in one line of the card about a device that ended: the first few by name, and how many more there are. */
export const named = (all: readonly string[], between = ', '): string =>
  all.length <= MOST_NAMED
    ? all.join(between)
    : `${all.slice(0, MOST_NAMED).join(between)} and ${all.length - MOST_NAMED} more`;
