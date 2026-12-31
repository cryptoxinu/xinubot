/** Text of a step or a site is shown as it is: it makes no link, no picture and no heading of its own. */
export const plain = (s: string): string =>
  s.replace(/[\\`*_[\]<>|~]/g, (c) => `\\${c}`).replace(/^(\s*)([#+-]|\d+\.)(?=\s)/gm, '$1\\$2');
