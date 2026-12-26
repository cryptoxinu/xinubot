import type { MacSize } from './types.ts';

/** Under this a host has no room for a guest beside its other work. */
export const HOST_LEAST_MB = 24 * 1024;

/**
 * One size for every host. 3 GB is under the minimum that Apple states for the image, and 8 GB finds no room beside other
 * work (E11). The disk is a sparse file of 50 GiB: with less, macOS inside is full after some days.
 */
const GUEST: Readonly<MacSize> = { memoryMb: 4096, cpus: 2, diskBytes: 53_687_091_200 };

/** The most that the guest and `xinu-vm` may hold of the host's memory together. */
export const MOST_MEMORY_BYTES = (GUEST.memoryMb + 512) * 1024 ** 2;

/** Null: this host is too small for a guest. */
export const sizeFor = (hostMemoryMb: number): MacSize | null =>
  hostMemoryMb >= HOST_LEAST_MB ? { ...GUEST } : null;
