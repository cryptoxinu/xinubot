const FORM = /^\d{1,9}(?:\.\d{1,9}){0,3}$/;
/** `1.4.0`, as `MARKETING_VERSION` has it. Nothing with a word in it is a release. */
export const isVersion = (text: string): boolean => FORM.test(text);

/** Below zero when `a` is older. What is missing at the end counts as nought. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const d = (left[i] ?? 0) - (right[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
/** Newer than the build that runs. A build that is not a release, as in development, is older than any. */
export const isNewer = (version: string, than: string): boolean =>
  isVersion(version) && (!isVersion(than) || compareVersions(version, than) > 0);
