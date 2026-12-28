/** Whether this names a Mac of the bots (`macId`), and no browser and no Mac of the owner's. */
export const isOwnMac = (computer: string): boolean => computer.startsWith('cmp_mac_');
