import { partsOf } from './signed-office.ts';

const [C, MAIN, C15] = [
  'http://schemas.openxmlformats.org/drawingml/2006/chart',
  'http://schemas.openxmlformats.org/drawingml/2006/main',
  'http://schemas.microsoft.com/office/drawing/2012/chart',
];
type Points = readonly (string | number)[];
const list = (points: Points): string =>
  `<c:ptCount val="${points.length}"/>${points.map((p, i) => `<c:pt idx="${i}"><c:v>${p}</c:v></c:pt>`).join('')}`;
const read = (kind: 'str' | 'num', f: string, points: Points): string =>
  `<c:${kind}Ref><c:f>${f}</c:f><c:${kind}Cache>${list(points)}</c:${kind}Cache></c:${kind}Ref>`;
export interface Series {
  name?: [f: string, points: Points];
  names?: [f: string, points: Points];
  values: [f: string, points: Points];
  /** Labels out of cells, as they are written since 2013. */
  labels?: [f: string, points: Points];
  /** More of the series, before its names. */
  more?: string;
}
/** A chart with bars, each series with the references and points that are given. */
export const chartOf = (all: readonly Series[]): string =>
  `<c:chartSpace xmlns:c="${C}" xmlns:a="${MAIN}"><c:chart><c:plotArea><c:barChart>${all
    .map(({ name, names, values, labels, more = '' }, i) =>
      [
        `<c:ser><c:idx val="${i}"/>`,
        name === undefined ? '' : `<c:tx>${read('str', ...name)}</c:tx>`,
        more,
        names === undefined ? '' : `<c:cat>${read('str', ...names)}</c:cat>`,
        `<c:val>${read('num', ...values)}</c:val>`,
        labels === undefined
          ? ''
          : `<c:extLst><c:ext uri="{x}" xmlns:c15="${C15}"><c15:datalabelsRange><c15:f>${labels[0]}</c15:f><c15:dlblRangeCache>${list(labels[1])}</c15:dlblRangeCache></c15:datalabelsRange></c:ext></c:extLst>`,
        '</c:ser>',
      ].join(''),
    )
    .join('')}</c:barChart></c:plotArea></c:chart></c:chartSpace>`;

/** Each reference of a chart with the points that it keeps: `Data!$B$2:$B$3: 4, 2`, or `none`. */
export const readIn = (chart: string): string[] =>
  [
    ...chart.matchAll(/<(?:\w+:)?f>([^<]*)<\/(?:\w+:)?f>(?:<(?:\w+:)?(\w+Cache)>([^]*?)<\/(?:\w+:)?\2>)?/g),
  ].map(([, f = '', , held]) => {
    const points = [...(held ?? '').matchAll(/<(?:\w+:)?v>([^<]*)</g)].map(([, v = '']) => v);
    return `${f}: ${held === undefined ? 'none' : points.join(', ')}`;
  });
export const chartIn = (bytes: Buffer, part = 'xl/charts/chart1.xml'): string[] =>
  readIn(partsOf(bytes).get(part) ?? '');
