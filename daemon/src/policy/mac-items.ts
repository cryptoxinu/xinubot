/** What the owner has signed of a bot's own Mac (contracts, 13.15). All are items of the kind `thing_setting`. */
export const MAC_KEYS = 'mac:';
export const MAC_LICENCE = `${MAC_KEYS}licence_confirmed`;
/** Names that the owner adds to the banks and mail services, which a bot's Mac never gets (R-586, point 14). */
export const MAC_KEPT_PLACES = `${MAC_KEYS}kept_places`;
export const macEnabledKey = (space: string): string => `${MAC_KEYS}${space}:enabled`;
/** `false`, or the size and the quiet hour of a guest that is always ready (R-586). */
export const macReadyKey = (space: string): string => `${MAC_KEYS}${space}:always_ready`;
/** The space that a key switches a Mac on or off for. Null: it is none of these keys. */
export const spaceOfMacKey = (key: string): string | null =>
  /^mac:([a-z0-9-]+):enabled$/.exec(key)?.[1] ?? null;
export const spaceOfReadyKey = (key: string): string | null =>
  /^mac:([a-z0-9-]+):always_ready$/.exec(key)?.[1] ?? null;
