import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';

const redactor = new PatternRedactor();
/** The redactor as the parts of the daemon ask it. A made-up one hides what the real one does to our own words (MC-16). */
export const clean = (text: string): string => redactor.redact(text).text;
export const isSecret = (text: string): boolean => clean(text) !== text;
/** Has the form of a key that the redactor knows, and nothing behind it. */
export const KNOWN_KEY = `ghp_${'ab12'.repeat(9)}`;
