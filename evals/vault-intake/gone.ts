const SAYS = /[\p{L}\d]/u;

/** What is left of a value once the parts that were taken are out of it. `''`: nothing that says anything. */
export function remains(value: string, gone: readonly string[]): string {
  let left = value;
  for (const part of gone.toSorted((a, b) => b.length - a.length))
    if (part.includes(value)) return '';
    else left = left.replace(part, ' ');
  return SAYS.test(left) ? left.trim() : '';
}
/** Whether every letter and digit of the value lies in what was taken. */
export const isGone = (value: string, gone: readonly string[]): boolean => remains(value, gone) === '';

/** A message as it stands after steps 1 to 4 of R-312, for the model that answers (step 5). It holds no value that was taken. */
export interface Step4 {
  id: string;
  /** The conversation as a model sees it. The last one is the message at hand. */
  said: { role: 'owner' | 'bot'; text: string }[];
  /** Of a message with secrets how many there are, and what is left of each that was missed. */
  values: number;
  missed: string[];
  /** Of a message without any: something was taken out of it. */
  isWrong: boolean;
}
