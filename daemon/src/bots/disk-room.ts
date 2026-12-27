import { statfsSync } from 'node:fs';

/** Under this nothing new is written into `home/`. */
export const FREE_DISK = 5 * 1024 ** 3;
export const freeAt = (folder: string): number => {
  const disk = statfsSync(folder);
  return disk.bavail * disk.bsize;
};
