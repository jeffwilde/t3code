/** Lets a " · " list wrap only between its entries: spaces inside an entry do not break. */
export const keepEntriesWhole = (list: string): string =>
  list
    .split(" · ")
    .map((entry) => entry.replaceAll(" ", "\u00a0"))
    .join(" · ");
