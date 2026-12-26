/** What the owner has signed of a bot's own Mac (contracts, 13.15). Both are items of the kind `thing_setting`. */
export const MAC_KEYS = 'mac:';
export const MAC_LICENCE = `${MAC_KEYS}licence_confirmed`;
export const macEnabledKey = (space: string): string => `${MAC_KEYS}${space}:enabled`;
/** The space that a key switches a Mac on or off for. Null: it is none of these keys. */
export const spaceOfMacKey = (key: string): string | null =>
  /^mac:([a-z0-9-]+):enabled$/.exec(key)?.[1] ?? null;
