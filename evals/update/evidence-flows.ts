/** Which program checks a release in its workflows, held against the workflows themselves. */
import { isDeepStrictEqual } from 'node:util';
import { type Fields, fieldsOf, listOf } from './evidence-record.ts';
import type { Flow } from './evidence-tree.ts';

/** The trials by hand need the signed draft, so the workflow that makes it asks what stands without them. */
export const BEFORE = '--before-trials';
/** What the last step of the check has to be, letter by letter: another program there would answer for this one. */
export const CHECK =
  'scripts/release-check.sh "$RUNNER_TEMP/out" "$RUNNER_TEMP/evidence" "$GITHUB_REF_NAME" "$GITHUB_SHA" "$GITHUB_REPOSITORY"';
const CHECKS: Readonly<Record<Flow, string | null>> = {
  'release-mac.yml': `${CHECK} ${BEFORE}`,
  'release-offer.yml': CHECK,
  'testflight.yml': null,
};
/** The one job that may make a draft public. */
const OFFER: Readonly<Partial<Record<Flow, string>>> = { 'release-offer.yml': 'offer' };
const ON_TAG = "startsWith(github.ref, 'refs/tags/mac-v')";
const PUBLISHES = /draft\\?["']?\s*[=:]\s*\\?["']?false/i;

const only = (part: Fields, ...known: string[]): boolean =>
  Object.keys(part).every((key) => known.includes(key));

/** Why this workflow could let a release out without the check, or undefined. */
export function checksWrong(flow: Flow, doc: Fields): string | undefined {
  const jobs = Object.entries(fieldsOf(doc['jobs'])).map(([name, job]) => ({ name, job: fieldsOf(job) }));
  const command = CHECKS[flow];
  if (command !== null) {
    const check = jobs.find((j) => j.name === 'release_check')?.job;
    if (check === undefined) return 'it has no job "release_check"';
    const steps = listOf(check['steps']).map(fieldsOf);
    // A variable, a shell or a condition of its own could each make another answer of it.
    const isPlain =
      doc['env'] === undefined &&
      doc['defaults'] === undefined &&
      check['if'] === ON_TAG &&
      only(check, 'if', 'needs', 'runs-on', 'timeout-minutes', 'permissions', 'steps') &&
      steps.every((s) => s['continue-on-error'] === undefined);
    if (!isPlain || !isDeepStrictEqual({ ...steps.at(-1) }, { run: command }))
      return 'its check does not end with scripts/release-check.sh, as it has to be asked';
  }
  for (const { name, job } of jobs.filter((j) => PUBLISHES.test(JSON.stringify(j.job)))) {
    const isRight =
      name === OFFER[flow] &&
      job['environment'] === 'offer' &&
      job['if'] === ON_TAG &&
      [job['needs']].flat().includes('release_check');
    if (!isRight) return `${name} publishes without this check or without an approval`;
  }
  return undefined;
}
