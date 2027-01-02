import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../../../../tools/src/lib.ts';
import type { Recipe } from '../recipe.ts';

const SOURCES = 'apps/shared/Packages/XinuFeatures/Sources';
const LIST = `${SOURCES}/Registry/Registrations.swift`;
const YOU = `${SOURCES}/You/YouPage.swift`;
/** A Mac has compiled it, and shown it from the list: `GuideTests.swift`. */
const PAGE = readFileSync(
  join(ROOT, 'apps/shared/Packages/XinuFeatures/Tests/XinuFeaturesTests/GuidePage.swift'),
  'utf8',
);

export const page: Recipe = {
  name: 'page',
  steps: [
    {
      says: `${SOURCES}/<part>/<Name>.swift`,
      does: (tree) => tree.put(`${SOURCES}/Days/DaysScreen.swift`, PAGE),
      ...{ check: 'guide.pages', red: /DaysSurface is registered and nowhere written/ },
    },
    {
      says: LIST,
      does: (tree) => tree.behind(LIST, /registrations: [^\n]*\[\n/, '  .surface(DaysSurface.self),\n'),
      ...{ check: 'guide.pages', red: /DaysSurface is not registered/ },
    },
    {
      says: YOU,
      does: (tree) =>
        tree.behind(
          YOU,
          'PageCards {\n',
          '          PageCard("calendar", "Days", line: "61 days", id: "you.days") {\n' +
            '            go(.surface(SurfaceRoute(surface: DaysSurface.id)))\n          }\n',
        ),
      ...{ check: 'guide.pages', red: /nothing opens DaysSurface/ },
    },
  ],
};
