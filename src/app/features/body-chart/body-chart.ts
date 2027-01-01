/** Schéma corporel : zones cliquables, format enregistré et texte du compte rendu. Toutes les silhouettes sont tracées ici. */

import { Point, Stroke, packStrokes, unpackStrokes } from './strokes';

export type BodyModel = 'adulte' | 'bb';
export type PainLevel = 1 | 2 | 3;

export const PAIN_LEVELS: { value: PainLevel; label: string }[] = [
  { value: 1, label: 'Légère' },
  { value: 2, label: 'Moyenne' },
  { value: 3, label: 'Forte' }
];

export interface BodyChart {
  model: BodyModel;
  zones: Record<string, PainLevel>;
  strokes: Stroke[];
  /** Contenu d'avant les zones (dessin à main levée ou texte repris de WebOsteo), gardé tel quel. */
  previous: string;
}

export interface BodyFigure {
  id: string;
  caption: string;
  viewBox: string;
  outline: string;
  shapes: { zone: string; d: string }[];
  isBody: boolean;
  /** Côtés du patient, de gauche à droite de l'image. */
  sides?: [string, string];
  ear?: string;
}

type Side = 'd' | 'g';
type Agreement = 'm' | 'f' | 'mp' | 'fp';
/** Accord absent : zone centrale, sans côté. */
interface ZoneShape { id: string; name: string; agreement?: Agreement; points: Point[] }

const zone = (id: string, name: string, agreement: Agreement | undefined, points: Point[]): ZoneShape => ({ id, name, agreement, points });
const rect = (x1: number, y1: number, x2: number, y2: number): Point[] => [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];

/** Demi-silhouette adulte, du sommet du crâne à l'entrejambe : [distance à l'axe du corps, hauteur]. */
const HALF_BODY: Point[] = [
  [0, 9], [13, 12], [20.5, 24], [20.5, 39], [17, 52], [10, 61], [10, 72], [17, 81], [34, 86], [46, 93], [53, 110], [57, 135],
  [63, 158], [70, 184], [76, 210], [82, 224], [82, 240], [77, 254], [71, 252], [70, 238], [67, 226], [67, 212], [57, 186],
  [49, 163], [42, 140], [35.5, 118], [33.5, 134], [29, 158], [29.5, 176], [35, 200], [38, 224], [36.5, 256], [30, 298],
  [29, 318], [30.5, 344], [26, 376], [20, 404], [23, 418], [24, 427], [13, 430], [7, 425], [8.5, 404], [8, 372], [8.5, 340],
  [9, 312], [6, 268], [2.5, 230], [0, 225]
];

/** Point du bras : distance le long de l'axe épaule-main, puis écart perpendiculaire. */
const arm = (along: number, across: number): Point => [42 + 0.246 * along + 0.969 * across, 98 + 0.969 * along - 0.246 * across];

// Les zones débordent volontairement : la silhouette les découpe, et les suivantes recouvrent les précédentes.
const ARM_ZONES = [
  zone('epaule', 'Épaule', 'f', [[30, 76], [78, 76], arm(26, 24), arm(26, -14), [33, 118]]),
  zone('bras', 'Bras', 'm', [arm(26, 24), arm(54, 24), arm(54, -18), arm(26, -14)]),
  zone('coude', 'Coude', 'm', [arm(54, 24), arm(74, 24), arm(74, -22), arm(54, -18)]),
  zone('avantbras', 'Avant-bras', 'm', [arm(74, 24), arm(108, 24), arm(108, -24), arm(74, -22)]),
  zone('poignet', 'Poignet', 'm', [arm(108, 24), arm(122, 24), arm(122, -24), arm(108, -24)]),
  zone('main', 'Main', 'f', [arm(122, 28), arm(178, 28), arm(178, -26), arm(122, -24)])
];

const FRONT_ZONES = [
  ...ARM_ZONES,
  zone('pectoral', 'Pectoral', 'm', [[0, 76], [30, 76], [33, 118], [0, 122]]),
  zone('cotes', 'Côtes', 'fp', [[0, 118], [36, 114], [36, 146], [0, 152]]),
  zone('flanc', 'Flanc', 'm', [[0, 146], [36, 146], [38, 186], [0, 186]]),
  zone('hanche', 'Aine et hanche', 'fp', [[0, 186], [38, 186], [44, 224], [0, 228]]),
  zone('cuisse', 'Cuisse (avant)', 'f', [[0, 238], [17, 214], [44, 222], [44, 292], [0, 292]]),
  zone('genou', 'Genou', 'm', rect(0, 292, 44, 328)),
  zone('jambe', 'Jambe (avant)', 'f', rect(0, 328, 44, 394)),
  zone('pied', 'Cheville et pied', 'mp', rect(0, 394, 44, 440)),
  zone('front', 'Front', undefined, rect(0, 0, 30, 29)),
  zone('visage', 'Visage', undefined, rect(0, 29, 30, 64)),
  zone('gorge', 'Gorge', undefined, [[0, 62], [14, 62], [13, 80], [0, 88]]),
  zone('sternum', 'Sternum', undefined, [[0, 88], [7, 85], [6, 122], [0, 126]]),
  zone('epigastre', 'Épigastre', undefined, [[0, 126], [6, 122], [17, 150], [0, 150]]),
  zone('ventre', 'Ventre', undefined, rect(0, 150, 17, 184)),
  zone('basventre', 'Bas-ventre', undefined, [[0, 184], [17, 184], [17, 206], [0, 240]])
];

const BACK_ZONES = [
  ...ARM_ZONES,
  zone('trapeze', 'Trapèze', 'm', [[0, 62], [30, 76], [31, 98], [0, 102]]),
  zone('omoplate', 'Omoplate', 'f', [[0, 100], [31, 98], [36, 120], [36, 130], [0, 134]]),
  zone('cotesdos', 'Côtes (dos)', 'fp', [[0, 132], [36, 129], [36, 154], [0, 154]]),
  zone('lombes', 'Lombes', 'fp', rect(0, 154, 38, 186)),
  zone('fesse', 'Fesse', 'f', [[0, 186], [38, 186], [44, 226], [0, 234]]),
  zone('ischio', 'Cuisse (arrière)', 'f', [[0, 234], [44, 226], [44, 294], [0, 294]]),
  zone('poplite', 'Creux du genou', 'm', rect(0, 294, 44, 324)),
  zone('mollet', 'Mollet', 'm', rect(0, 324, 44, 392)),
  zone('pied', 'Cheville et pied', 'mp', rect(0, 392, 44, 440)),
  zone('occiput', 'Occiput', undefined, rect(0, 0, 30, 58)),
  zone('cervicales', 'Cervicales', undefined, [[0, 58], [12, 58], [8, 84], [0, 84]]),
  zone('dorsales', 'Dorsales', undefined, rect(0, 84, 7, 150)),
  zone('lombaires', 'Lombaires', undefined, [[0, 150], [7, 150], [12, 184], [0, 184]]),
  zone('sacrum', 'Sacrum', undefined, [[0, 184], [14, 184], [4, 214], [0, 218]])
];

/** Tête de profil, tournée vers la droite : c'est le côté droit du patient. */
const PROFILE_OUTLINE: Point[] = [
  [54, 5], [76, 9], [92, 25], [96, 42], [93, 52], [104, 67], [97, 72], [99, 78], [95, 83], [96, 92], [88, 99], [72, 97],
  [66, 104], [69, 124], [31, 124], [30, 104], [19, 86], [8, 64], [9, 38], [26, 14]
];
const EAR: Point[] = [[50, 56], [56, 58], [56, 65], [51, 72], [48, 66]];
const PROFILE_ZONES = [
  zone('parietal', 'Pariétal', 'm', [[0, 0], [58, 0], [68, 42], [42, 45], [20, 58], [0, 48]]),
  zone('front', 'Front', undefined, [[58, 0], [120, 0], [120, 47], [84, 47], [67, 40]]),
  zone('occiput', 'Occiput', undefined, [[0, 46], [20, 57], [36, 70], [36, 90], [0, 104]]),
  zone('temporal', 'Temporal', 'm', [[20, 57], [42, 45], [67, 40], [70, 63], [56, 74], [36, 72]]),
  zone('sphenoide', 'Sphénoïde', 'm', [[67, 40], [84, 47], [80, 62], [70, 63]]),
  zone('visage', 'Visage', undefined, [[84, 47], [120, 47], [120, 77], [84, 77], [70, 63], [80, 62]]),
  zone('machoire', 'Mâchoire', 'f', [[56, 74], [70, 63], [84, 77], [120, 77], [120, 110], [66, 104]]),
  zone('cervicales', 'Cervicales', undefined, [[0, 100], [36, 86], [36, 72], [56, 74], [66, 104], [75, 130], [0, 130]])
];

/** Crâne du nourrisson vu du dessus, front en haut. */
const TOP_OUTLINE: Point[] = [[50, 4], [72, 12], [84, 34], [88, 66], [78, 98], [50, 114], [22, 98], [12, 66], [16, 34], [28, 12]];

/** Proportions du nourrisson : le corps adulte est déformé par paliers de hauteur. */
const INFANT_HEIGHTS: Point[] = [[0, 2], [9, 10], [61, 102], [82, 114], [225, 252], [430, 392]];
const INFANT_WIDTHS: Point[] = [[0, 1.95], [50, 1.95], [64, 1.5], [84, 1.12], [130, 1.2], [225, 1.28], [300, 1.5], [430, 1.4]];

function interpolate(steps: Point[], value: number): number {
  let i = 1;
  while (i < steps.length - 1 && value > steps[i][0]) i++;
  const [x1, y1] = steps[i - 1];
  const [x2, y2] = steps[i];
  return y1 + ((y2 - y1) * (value - x1)) / (x2 - x1);
}

const coords = (point: Point): string => point.map((n) => n.toFixed(1)).join(',');
const polygon = (points: Point[]): string => `M${points.map(coords).join('L')}Z`;

/** Courbe fermée passant par tous les points (Catmull-Rom convertie en Bézier). */
function smooth(points: Point[]): string {
  const at = (i: number) => points[(i + points.length) % points.length];
  const curves = points.map((from, i) => {
    const [before, to, after] = [at(i - 1), at(i + 1), at(i + 2)];
    return `C${coords([from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6])} `
      + `${coords([to[0] - (after[0] - from[0]) / 6, to[1] - (after[1] - from[1]) / 6])} ${coords(to)}`;
  });
  return `M${coords(points[0])}${curves.join('')}Z`;
}

/** Place une demi-figure d'un côté (1 : droite de l'image, -1 : gauche), axe du corps à x = 100. */
const place = (points: Point[], direction: 1 | -1, model: BodyModel): Point[] => points.map(([x, y]) => model === 'bb'
  ? [100 + direction * x * interpolate(INFANT_WIDTHS, y), interpolate(INFANT_HEIGHTS, y)]
  : [100 + direction * x, y]);

/** Contour complet à partir de deux moitiés symétriques. */
const mirrored = (points: Point[], model: BodyModel): Point[] => [...place(points, 1, model), ...place(points, -1, model).reverse()];

function bodyFigure(id: string, caption: string, zones: ZoneShape[], model: BodyModel, [left, right]: [Side, Side]): BodyFigure {
  return {
    id, caption, isBody: true,
    viewBox: model === 'bb' ? '-12 0 224 404' : '6 0 188 436',
    outline: smooth([...place(HALF_BODY, 1, model), ...place(HALF_BODY.slice(1, -1), -1, model).reverse()]),
    sides: [left.toUpperCase(), right.toUpperCase()],
    shapes: zones.flatMap((z) => z.agreement
      ? [
          { zone: `${z.id}-${left}`, d: polygon(place(z.points, -1, model)) },
          { zone: `${z.id}-${right}`, d: polygon(place(z.points, 1, model)) }
        ]
      : [{ zone: z.id, d: polygon(mirrored(z.points, model)) }])
  };
}

function profileFigure(side: Side): BodyFigure {
  const turn = (points: Point[]): Point[] => side === 'd' ? points : points.map(([x, y]) => [112 - x, y]);
  return {
    id: `profil-${side}`, caption: side === 'd' ? 'Profil droit' : 'Profil gauche', isBody: false,
    viewBox: '0 0 112 124',
    outline: smooth(turn(PROFILE_OUTLINE)),
    ear: smooth(turn(EAR)),
    shapes: PROFILE_ZONES.map((z) => ({ zone: z.agreement ? `${z.id}-${side}` : z.id, d: polygon(turn(z.points)) }))
  };
}

const TOP_FIGURE: BodyFigure = {
  id: 'dessus', caption: 'Vue du dessus', isBody: false,
  viewBox: '0 0 100 118',
  outline: smooth(TOP_OUTLINE),
  shapes: [
    { zone: 'front', d: polygon(rect(0, 0, 100, 42)) },
    { zone: 'parietal-g', d: polygon([[0, 38], [50, 42], [50, 90], [0, 100]]) },
    { zone: 'parietal-d', d: polygon([[100, 38], [50, 42], [50, 90], [100, 100]]) },
    { zone: 'occiput', d: polygon([[0, 100], [50, 88], [100, 100], [100, 120], [0, 120]]) },
    { zone: 'fontanelle-ant', d: polygon([[50, 24], [63, 41], [50, 56], [37, 41]]) },
    { zone: 'fontanelle-post', d: polygon([[50, 80], [59, 92], [41, 92]]) }
  ]
};

const figures = (model: BodyModel): BodyFigure[] => [
  bodyFigure('face', 'Face', FRONT_ZONES, model, ['d', 'g']),
  bodyFigure('dos', 'Dos', BACK_ZONES, model, ['g', 'd']),
  profileFigure('d'),
  profileFigure('g'),
  ...(model === 'bb' ? [TOP_FIGURE] : [])
];

export const BODY_FIGURES: Record<BodyModel, BodyFigure[]> = { adulte: figures('adulte'), bb: figures('bb') };

const SIDE_WORDS: Record<Side, Record<Agreement, string>> = {
  d: { m: 'droit', f: 'droite', mp: 'droits', fp: 'droites' },
  g: { m: 'gauche', f: 'gauche', mp: 'gauches', fp: 'gauches' }
};

/** Nom de chaque zone, côté compris : « Cuisse droite (avant) ». Les identifiants sont enregistrés : ne pas les renommer. */
export const ZONE_NAMES: ReadonlyMap<string, string> = new Map([
  ...[...FRONT_ZONES, ...BACK_ZONES, ...PROFILE_ZONES].flatMap(({ id, name, agreement }): [string, string][] => {
    if (!agreement) return [[id, name]];
    const [base, detail] = name.split(' (');
    return (['d', 'g'] as const).map((side) => [`${id}-${side}`, `${base} ${SIDE_WORDS[side][agreement]}${detail ? ` (${detail}` : ''}`]);
  }),
  ['fontanelle-ant', 'Fontanelle antérieure'],
  ['fontanelle-post', 'Fontanelle postérieure']
]);

// ── Anciens dessins ───────────────────────────────────────────────────────────

/** Silhouettes neutres placées là où se trouvaient les anciens fonds (845 × 450), pour que les traits gardent leur sens. */
export const LEGACY_BACKGROUNDS: Record<BodyModel, { d: string; transform: string }[]> = (() => {
  const body = BODY_FIGURES.adulte[0].outline;
  const right = smooth(PROFILE_OUTLINE);
  const top = TOP_FIGURE.outline;
  return {
    adulte: [
      { d: body, transform: 'translate(18 18) scale(.97)' },
      { d: body, transform: 'translate(211 16) scale(.97)' },
      { d: right, transform: 'translate(447 14) scale(1.65 1.56)' },
      { d: right, transform: 'translate(639 230) scale(-1.65 1.56)' },
      { d: top, transform: 'translate(645 210) scale(1.65 -1.68)' },
      { d: top, transform: 'translate(651 417) scale(1.65 -1.68)' }
    ],
    bb: [
      { d: body, transform: 'translate(75 11) scale(.9 .986)' },
      { d: right, transform: 'translate(658 11) scale(-1.9 1.84)' },
      { d: right, transform: 'translate(440 234) scale(1.9 1.84)' },
      { d: top, transform: 'translate(632 105) scale(2.2 1.91)' }
    ]
  };
})();

export function parseLegacyDrawing(value: string): { model: BodyModel; drawing: string } | null {
  const parsed = parseJson(value);
  return parsed?.['v'] === 1 && typeof parsed['drawing'] === 'string'
    ? { model: parsed['bg'] === 'bb' ? 'bb' : 'adulte', drawing: parsed['drawing'] }
    : null;
}

// ── Valeur enregistrée ────────────────────────────────────────────────────────

function parseJson(value: string): Record<string, unknown> | null {
  if (!value.startsWith('{')) return null;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function parseBodyChart(value: string): BodyChart {
  const parsed = parseJson(value);
  if (parsed?.['v'] !== 2) {
    return { model: parseLegacyDrawing(value)?.model ?? 'adulte', zones: {}, strokes: [], previous: value.trim() ? value : '' };
  }
  const zones = Object.entries(parsed['zones'] ?? {}).filter(([id, level]) => ZONE_NAMES.has(id) && [1, 2, 3].includes(level));
  return {
    model: parsed['model'] === 'bb' ? 'bb' : 'adulte',
    zones: Object.fromEntries(zones),
    strokes: unpackStrokes(parsed['strokes'], (model, id) => BODY_FIGURES[model].some((figure) => figure.id === id)),
    previous: typeof parsed['previous'] === 'string' ? parsed['previous'] : ''
  };
}

/** Sans zone ni tracé, le contenu d'origine est rendu tel quel. */
export function serializeBodyChart({ model, zones, strokes, previous }: BodyChart): string {
  if (!Object.keys(zones).length && !strokes.length) return previous;
  return JSON.stringify({ v: 2, model, zones, ...(strokes.length ? { strokes: packStrokes(strokes) } : {}), ...(previous ? { previous } : {}) });
}

/** « Zones douloureuses : lombaires (forte), fesse droite (moyenne). », de la plus forte à la plus légère. */
export function describeZones(zones: Record<string, PainLevel>): string {
  const parts = Object.entries(zones)
    .sort(([, a], [, b]) => b - a)
    .map(([id, level]) => `${ZONE_NAMES.get(id)!.toLowerCase()} (${PAIN_LEVELS[level - 1].label.toLowerCase()})`);
  return parts.length ? `Zones douloureuses : ${parts.join(', ')}.` : '';
}

export interface DrawnFigure { caption: string; figure: BodyFigure; zones: Record<string, PainLevel>; strokes: Stroke[] }

/** Silhouettes qui portent un tracé, avec leurs zones : celles à montrer dans le compte rendu. */
export function drawnFigures({ zones, strokes }: Pick<BodyChart, 'zones' | 'strokes'>): DrawnFigure[] {
  return (['adulte', 'bb'] as const).flatMap((model) => BODY_FIGURES[model].flatMap((figure) => {
    const own = strokes.filter((stroke) => stroke.model === model && stroke.figure === figure.id);
    return own.length ? [{ caption: `${figure.caption}${model === 'bb' ? ' (nourrisson)' : ''}`, figure, zones, strokes: own }] : [];
  }));
}

/** « Tracé à main levée : face, profil droit. » */
export function describeStrokes(strokes: Stroke[]): string {
  const captions = drawnFigures({ zones: {}, strokes }).map((drawn) => drawn.caption.toLowerCase());
  return captions.length ? `Tracé à main levée : ${captions.join(', ')}.` : '';
}

/** Schéma pour le compte rendu PDF : le texte, et les silhouettes dessinées. */
export function bodyChartReport(value: string, htmlToPlain: (html: string) => string): { schema: string; schemaFigures: DrawnFigure[] } {
  const chart = parseBodyChart(value ?? '');
  const before = chart.previous.startsWith('{') ? '[Schéma dessiné]' : chart.previous && htmlToPlain(chart.previous);
  return {
    schema: [describeZones(chart.zones), describeStrokes(chart.strokes), before].filter(Boolean).join('\n\n'),
    schemaFigures: drawnFigures(chart)
  };
}
