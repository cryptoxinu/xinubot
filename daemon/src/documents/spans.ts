/** Stand in a table for a cell that is joined with the one to its left, or with the one above it. */
export const LEFT = '←';
export const ABOVE = '↑';

/** What a reader of a table with joined cells is told. `cells`: how many marks there are. */
export const joinedNote = (cells: number): string =>
  `${cells} places in tables belong to a joined cell: ${LEFT} goes with the cell to its left, ${ABOVE} with the one above. A number stands under the name of its own column.`;

const MOST = 200;
/** Fields of a file say how many places a cell takes. */
export const spanOf = (text: string | undefined): number => {
  const n = Number(text ?? 1);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MOST) : 1;
};
/** The text of a cell, and the marks for the other places that it takes. */
export const spread = (text: string, span: number): string[] => [
  text,
  ...Array.from({ length: span - 1 }, () => LEFT),
];
