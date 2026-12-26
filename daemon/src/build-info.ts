import manifest from '../package.json' with { type: 'json' };

export type BuildKind = 'development' | 'release';

// The bundler replaces these names with constants (tools/src/build.ts). In unbundled code they do not exist.
declare const __XINU_BUILD_KIND__: BuildKind;
declare const __XINU_COMMIT__: string;
declare const __XINU_BUILT_AT__: number | null;

/** Never read from the environment or a file: software approval keys are refused by it in a release. */
export const BUILD_KIND: BuildKind =
  typeof __XINU_BUILD_KIND__ === 'undefined' ? 'development' : __XINU_BUILD_KIND__;

export const VERSION: string = manifest.version;

/** The full commit hash, or 'uncommitted'. */
export const COMMIT: string = typeof __XINU_COMMIT__ === 'undefined' ? 'uncommitted' : __XINU_COMMIT__;

/** When that commit was made; null for a build of somebody who is at work on it. */
export const BUILT_AT: number | null = typeof __XINU_BUILT_AT__ === 'undefined' ? null : __XINU_BUILT_AT__;

export function versionLine(program: string): string {
  return `${program} ${VERSION} ${BUILD_KIND} ${COMMIT}`;
}
