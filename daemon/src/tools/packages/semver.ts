// @ts-expect-error The package brings no types. What we use of it is said below.
import untyped from 'semver';

/** The rules by which npm reads versions and ranges. */
interface Semver {
  /** The version as npm writes it, or null for what is none. */
  valid(version: string): string | null;
  validRange(range: string): string | null;
  satisfies(version: string, range: string): boolean;
  rcompare(a: string, b: string): number;
  lte(a: string, b: string): boolean;
}
export const semver = untyped as Semver;
