/** Loaded before the daemon, or before a test of its parts, when one of `CUTS` is planted. */
import { cutSource } from '../../../daemon/test/support/cut-source.ts';
import { CUTS, type CutName } from './cuts.ts';

cutSource(CUTS[new URL(import.meta.url).searchParams.get('name') as CutName]);
