/** A file keeps the names of newer functions with a mark that nobody types. */
export const typed = (formula: string): string =>
  formula
    .split(/("(?:[^"]|"")*")/)
    .map((part, i) => (i % 2 === 1 ? part : part.replaceAll(/_xl(?:fn|ws|pm|udf)\./gi, '')))
    .join('');

/**
 * One formula in the words that a file and Excel for the web have in common. A file writes marks before newer names, the
 * whole name of a column for "this row", and the number of a linked workbook in the place of its path.
 */
export const alike = (formula: string): string =>
  typed(formula)
    .split(/("(?:[^"]|"")*")/)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part
            .toUpperCase()
            .replaceAll(/\s+/g, '')
            .replaceAll(/'[^']*\[[^\]]+\][^']*'!|\[[^[\]]+\][\p{L}\p{N}_.]*!/gu, '[]!')
            .replaceAll(/\[\[#THISROW\],(\[[^[\]]*\](?::\[[^[\]]*\])?)\]/g, '[@$1]')
            .replaceAll(/\[@\[([^[\]]*)\]\]/g, '[@$1]')
            .replaceAll(/[\p{L}_][\p{L}\p{N}_.]*(?=\[@)/gu, '')
            .replaceAll(/\bANCHORARRAY\(([^()]*)\)/g, '$1#')
            .replaceAll(/\bSINGLE\(([^()]*)\)/g, '$1')
            .replaceAll('@', ''),
    )
    .join('');
