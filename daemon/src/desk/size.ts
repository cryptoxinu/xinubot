import type { MacSize } from './types.ts';

/** Under this a host has no room for a guest beside its other work. */
export const HOST_LEAST_MB = 24 * 1024;
/** From here on a guest may have twice as much, where the owner keeps it always ready. */
const LARGE_FROM_MB = 32 * 1024;

/**
 * 3 GB is under the minimum that Apple states for the image, and 8 GB finds no room beside other work when it is wanted
 * (E11), so that size is for a guest that keeps its place. The disk is the same for both, a sparse file of 50 GiB
 * at least: with less, macOS inside is full after some days. On a volume with more room Xinu Host makes a longer one, and says
 * so (`sizeOn`).
 */
const DISK = 53_687_091_200;
const SMALL: Readonly<MacSize> = { memoryMb: 4096, cpus: 2, diskBytes: DISK };
const LARGE: Readonly<MacSize> = { memoryMb: 8192, cpus: 4, diskBytes: DISK };
/** What the owner can choose for "always ready" (R-586, point 2), the largest first. */
export const SIZES: readonly Readonly<MacSize>[] = [LARGE, SMALL];

/** The most that a guest of this size and `xinu-vm` may hold of the host's memory together. */
export const mostMemory = ({ memoryMb }: Pick<MacSize, 'memoryMb'>): number => (memoryMb + 512) * 1024 ** 2;
/** Of the size that every guest has unless the owner chose another. */
export const MOST_MEMORY_BYTES = mostMemory(SMALL);

/** Those that a host of this memory may have, the largest first. */
export const sizesOf = (hostMemoryMb: number): readonly Readonly<MacSize>[] =>
  SIZES.filter((s) => sizeFor(hostMemoryMb, s.memoryMb)?.memoryMb === s.memoryMb);

/** The size that is wanted, or the largest that a host of this memory may have. Null: it is too small for a guest. */
export function sizeFor(hostMemoryMb: number, wantedMb = SMALL.memoryMb): MacSize | null {
  if (hostMemoryMb < HOST_LEAST_MB) return null;
  const most = hostMemoryMb >= LARGE_FROM_MB ? LARGE.memoryMb : SMALL.memoryMb;
  return { ...(SIZES.find((s) => s.memoryMb <= Math.min(wantedMb, most)) ?? SMALL) };
}
