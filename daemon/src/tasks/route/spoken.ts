const FILLERS =
  /(?<![\p{L}\p{N}'])(?:u+h+m*|umm+|um(?! (?:\d|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf|halb|zu|den|die|das|es)(?![\p{L}]))|e+r+m*|hm+|ä+h+m*|you know|(?<!(?:^|[ ,])(?:by|with) [^,.]{2,40} )i mean|sort of|kind of(?= (?:like|just))|like(?=,)|basically|actually|honestly|(?<!as )well(?=,)|right(?=,)|so(?=,)|okay so|ok so|listen|look(?=,)|ok(?:ay)?(?=[, ])|hey|hi|hello|yeah|yep|please|(?<!dich )bitte|por favor|s'il te plaît)(?![\p{L}\p{N}'])/gu;
/** A sentence in small letters, with plain quotes and spaces, and without what a person says while thinking. */
export const spokenPlainly = (sentence: string): string =>
  sentence
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(FILLERS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/ (?=[,;:.!?])/g, '')
    .replace(/([,;])(?:[,;])+/g, '$1')
    .replace(/^[\s,;:.–—-]+/, '')
    .replace(/[.!…,;:\s]+$/, '')
    .trim();
/** What stands in a message in the place of a value of the vault. */
export const STAND_IN = /\[vault: ([^\][\n]{0,400})\]/gu;
