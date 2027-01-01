import type { BodyModel } from './body-chart';

/** Tracé à main levée sur une silhouette, dans les unités de son dessin : indépendant de la taille de l'écran. */

export type Point = [number, number];
export interface Stroke { model: BodyModel; figure: string; points: Point[] }

export const PEN_WIDTH = 2.2;
export const ERASER_RADIUS = 6;
/** Écart toléré en allégeant un trait : invisible à l'écran. */
const TOLERANCE = 0.3;
/** Pas de découpe d'un trait gommé. */
const STEP = 1;

/** Distance d'un point au segment [a, b]. */
function distance([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const [dx, dy] = [bx - ax, by - ay];
  const length = dx * dx + dy * dy;
  const t = length ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

const round = (n: number): number => Math.round(n * 10) / 10;

/** Allège un trait (Douglas-Peucker) : une souris ou un stylet donne des centaines de points. */
export function simplify(points: Point[]): Point[] {
  const reduce = (from: number, to: number): Point[] => {
    let [index, widest] = [0, TOLERANCE];
    for (let i = from + 1; i < to; i++) {
      const gap = distance(points[i], points[from], points[to]);
      if (gap > widest) [index, widest] = [i, gap];
    }
    return index ? [...reduce(from, index), ...reduce(index, to)] : [points[from]];
  };
  const kept = points.length > 2 ? [...reduce(0, points.length - 1), points[points.length - 1]] : points;
  return kept.map(([x, y]) => [round(x), round(y)]);
}

function resample(points: Point[]): Point[] {
  return points.flatMap((to, i) => {
    if (!i) return [to];
    const from = points[i - 1];
    const count = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / STEP));
    return Array.from({ length: count }, (_, k): Point => [
      from[0] + ((to[0] - from[0]) * (k + 1)) / count,
      from[1] + ((to[1] - from[1]) * (k + 1)) / count
    ]);
  });
}

/** Passe la gomme de `from` à `to` sur une silhouette : seule la partie touchée d'un trait disparaît. */
export function erase(strokes: Stroke[], model: BodyModel, figure: string, from: Point, to: Point): Stroke[] {
  const reach = ERASER_RADIUS + PEN_WIDTH / 2;
  let touched = false;
  const result = strokes.flatMap((stroke) => {
    if (stroke.model !== model || stroke.figure !== figure) return [stroke];
    const points = resample(stroke.points);
    if (!points.some((point) => distance(point, from, to) <= reach)) return [stroke];
    touched = true;
    const pieces: Point[][] = [[]];
    for (const point of points) {
      if (distance(point, from, to) > reach) pieces[pieces.length - 1].push(point);
      else if (pieces[pieces.length - 1].length) pieces.push([]);
    }
    return pieces.filter((piece) => piece.length > 1).map((piece) => ({ ...stroke, points: simplify(piece) }));
  });
  return touched ? result : strokes;
}

/** Un simple point est un trait de longueur nulle : le bout arrondi le rend visible. */
export function strokePath(points: Point[]): string {
  const [first, ...rest] = points.map((point) => point.join(','));
  return `M${first}L${(rest.length ? rest : [first]).join('L')}`;
}

// ── Valeur enregistrée ────────────────────────────────────────────────────────

export const packStrokes = (strokes: Stroke[]): unknown[] => strokes.map(({ model, figure, points }) => ({ m: model, f: figure, p: points.flat() }));

/** Écarte ce qui n'est pas un tracé lisible : silhouette inconnue, coordonnées absentes ou impaires. */
export function unpackStrokes(value: unknown, isFigure: (model: BodyModel, figure: string) => boolean): Stroke[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: { m?: BodyModel; f?: string; p?: number[] } | null): Stroke[] => {
    const [model, figure, flat] = [item?.m === 'bb' ? 'bb' as const : 'adulte' as const, String(item?.f), item?.p];
    if (!Array.isArray(flat) || flat.length < 2 || flat.length % 2 || !flat.every(Number.isFinite) || !isFigure(model, figure)) return [];
    return [{ model, figure, points: Array.from({ length: flat.length / 2 }, (_, i): Point => [flat[2 * i], flat[2 * i + 1]]) }];
  });
}
