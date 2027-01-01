import { ConsultationReportData, PdfBuilderService } from '../../core/pdf-builder.service';
import { Stroke, erase, simplify, steady } from './strokes';
import { BODY_FIGURES, ZONE_NAMES, bodyChartReport, parseBodyChart, serializeBodyChart } from './body-chart';

const plain = (html: string) => html.replace(/<[^>]+>/g, '');

describe('schéma corporel', () => {
  it('nomme chaque zone cliquable, côté accordé', () => {
    for (const figure of [...BODY_FIGURES.adulte, ...BODY_FIGURES.bb]) {
      for (const shape of figure.shapes) expect(ZONE_NAMES.has(shape.zone)).withContext(shape.zone).toBeTrue();
    }
    expect(ZONE_NAMES.get('ischio-d')).toBe('Cuisse droite (arrière)');
    expect(ZONE_NAMES.get('cotesdos-g')).toBe('Côtes gauches (dos)');
  });

  it('écrit les zones dans le compte rendu, la plus forte en premier', () => {
    const value = serializeBodyChart({ model: 'bb', zones: { 'fesse-d': 2, lombaires: 3 }, strokes: [], previous: '' });
    expect(parseBodyChart(value)).toEqual({ model: 'bb', zones: { 'fesse-d': 2, lombaires: 3 }, strokes: [], previous: '' });
    expect(bodyChartReport(value, plain).schema).toBe('Zones douloureuses : lombaires (forte), fesse droite (moyenne).');
  });

  it('ne perd jamais un ancien dessin ni un texte repris', () => {
    for (const [previous, text] of [
      ['{"v":1,"bg":"bb","drawing":"data:image/png;base64,AAAA"}', '[Schéma dessiné]'],
      ['<p>Bassin en torsion</p>', 'Bassin en torsion']
    ]) {
      const chart = parseBodyChart(previous);
      expect(serializeBodyChart(chart)).toBe(previous);
      expect(bodyChartReport(previous, plain).schema).toBe(text);
      const withZone = parseBodyChart(serializeBodyChart({ ...chart, zones: { sacrum: 1 } }));
      expect(withZone.previous).toBe(previous);
      expect(serializeBodyChart({ ...withZone, zones: {} })).toBe(previous);
    }
  });

  it('écarte les zones et intensités inconnues', () => {
    expect(parseBodyChart('{"v":2,"zones":{"inconnue":2,"sacrum":9,"front":1}}').zones).toEqual({ front: 1 });
    expect(bodyChartReport('', plain).schema).toBe('');
  });

  const line: Stroke = { model: 'adulte', figure: 'dos', ink: 'rouge', points: [[50, 100], [150, 100]] };

  it('garde le tracé, avec ou sans zone, et le montre dans le compte rendu', () => {
    const previous = '<p>Bassin en torsion</p>';
    const value = serializeBodyChart({ model: 'bb', zones: {}, strokes: [line, { ...line, model: 'bb', figure: 'dessus' }], previous });
    expect(parseBodyChart(value).strokes).toEqual([line, { ...line, model: 'bb', figure: 'dessus' }]);
    const report = bodyChartReport(value, plain);
    expect(report.schema).toBe('Tracé à main levée : dos, vue du dessus (nourrisson).\n\nBassin en torsion');
    expect(report.schemaFigures.map((drawn) => drawn.figure.id)).toEqual(['dos', 'dessus']);
    expect(serializeBodyChart({ ...parseBodyChart(value), strokes: [] })).toBe(previous);
  });

  it('écarte un tracé illisible', () => {
    const strokes = [{ f: 'dos', p: [1, 2, 3] }, { f: 'inconnue', p: [1, 2] }, { f: 'dos', p: ['1"', 2] }, { f: 'dos' }, null, { m: 'adulte', f: 'dessus', p: [1, 2] }];
    expect(parseBodyChart(JSON.stringify({ v: 2, zones: {}, strokes })).strokes).toEqual([]);
  });

  it('gomme seulement la partie touchée, sur la bonne silhouette', () => {
    // Un seul passage rapide en travers du trait : aucun point relevé ne tombe dessus.
    const cut = erase([line], 'adulte', 'dos', [100, 60], [100, 140]);
    expect(cut.length).toBe(2);
    expect(cut[0].points[0]).toEqual([50, 100]);
    expect(cut[0].points.at(-1)![0]).toBeCloseTo(92, 0);
    expect(cut[1].points[0][0]).toBeCloseTo(108, 0);
    for (const [model, figure] of [['adulte', 'face'], ['bb', 'dos']] as const) {
      expect(erase([line], model, figure, [100, 60], [100, 140])).toEqual([line]);
    }
    expect(erase([{ ...line, points: [[10, 10]] }], 'adulte', 'dos', [12, 10], [12, 10])).toEqual([]);
  });

  it('garde la couleur, et lit en noir un tracé sans couleur connue', () => {
    expect(erase([line], 'adulte', 'dos', [100, 60], [100, 140]).map((piece) => piece.ink)).toEqual(['rouge', 'rouge']);
    const strokes = [{ f: 'dos', p: [1, 2] }, { f: 'dos', c: 'fluo', p: [1, 2] }, { f: 'dos', c: 'bleu', p: [1, 2] }];
    expect(parseBodyChart(JSON.stringify({ v: 2, zones: {}, strokes })).strokes.map((stroke) => stroke.ink)).toEqual(['noir', 'noir', 'bleu']);
  });

  it('atténue les tremblements de la souris sans déplacer les extrémités', () => {
    const shaky = Array.from({ length: 101 }, (_, i): [number, number] => [i, i % 10 < 5 ? 0 : 1]);
    const calm = steady(shaky);
    const turns = (points: [number, number][]) => points.slice(1).reduce((sum, [, y], i) => sum + Math.abs(y - points[i][1]), 0);
    expect(calm[0]).toEqual(shaky[0]);
    expect(calm.at(-1)).toEqual(shaky[100]);
    expect(turns(calm)).toBeLessThan(turns(shaky) * 0.85);
    expect(steady([[5, 5]])).toEqual([[5, 5]]);
  });

  it('allège un trait sans le déformer', () => {
    const points = Array.from({ length: 200 }, (_, i): [number, number] => [i / 2, i < 100 ? 0 : i - 100]);
    expect(simplify(points).length).toBeLessThan(6);
    expect(simplify(points).at(-1)).toEqual([99.5, 99]);
  });

  it('dessine les silhouettes tracées dans le compte rendu PDF', () => {
    const build = (chart: string) => new PdfBuilderService().buildConsultationReportPdf({
      patientName: 'Alix Roux', startedAt: '2026-01-15T10:00:00.000Z', practitioner: '', title: '', profile: '', heightCm: null, weightKg: null,
      evaBefore: 0, evaAfter: 0, occupationOrSchool: null, hobbies: null, reasons: [], motifMain: '', tests: '', dysfunction: '', treatments: '', remarks: '',
      ...bodyChartReport(chart, plain)
    } as ConsultationReportData, null, null, 'Cabinet');
    const text = (chart: string) => new TextDecoder('latin1').decode(build(chart).output('arraybuffer'));
    const zones = { lombaires: 3 };
    expect(text(JSON.stringify({ v: 2, zones }))).not.toContain('(Dos)');
    const strokes = ['face', 'dos', 'profil-d', 'profil-g'].map((f) => ({ f, c: 'bleu', p: [20, 30, 80, 90] }));
    expect(text(JSON.stringify({ v: 2, zones, strokes }))).toMatch(/\(Face\)[^]*\(Dos\)[^]*\(Profil droit\)[^]*\(Profil gauche\)/);
    expect(text(JSON.stringify({ v: 2, zones, strokes }))).toMatch(/0?\.04\d* 0?\.37\d* 1\.? RG/);
    // Les deux modèles dessinés : la suite passe à la page suivante.
    const both = [...strokes, ...strokes.map((stroke) => ({ ...stroke, m: 'bb' }))];
    expect(build(JSON.stringify({ v: 2, zones, strokes: both })).getNumberOfPages()).toBe(2);
  });
});
