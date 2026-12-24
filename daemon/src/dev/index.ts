import type { BuildKind } from '../build-info.ts';
import { devConsole, standIns } from './stand-ins.ts';

// Tested in place and not through `BUILD_KIND`: only so does the bundler see a constant and leave the stand-ins out.
declare const __XINU_BUILD_KIND__: BuildKind;

/** What only a development build has. Null in a release, whose bundle does not hold the code either. */
export const development =
  typeof __XINU_BUILD_KIND__ === 'undefined' || __XINU_BUILD_KIND__ === 'development'
    ? { standIns, devConsole }
    : null;
