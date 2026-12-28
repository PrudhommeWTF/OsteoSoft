import { BODY_FIGURES, ZONE_NAMES, bodyChartToText, parseBodyChart, serializeBodyChart } from './body-chart';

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
    const value = serializeBodyChart({ model: 'bb', zones: { 'fesse-d': 2, lombaires: 3 }, previous: '' });
    expect(parseBodyChart(value)).toEqual({ model: 'bb', zones: { 'fesse-d': 2, lombaires: 3 }, previous: '' });
    expect(bodyChartToText(value, plain)).toBe('Zones douloureuses : lombaires (forte), fesse droite (moyenne).');
  });

  it('ne perd jamais un ancien dessin ni un texte repris', () => {
    for (const [previous, text] of [
      ['{"v":1,"bg":"bb","drawing":"data:image/png;base64,AAAA"}', '[Schéma dessiné]'],
      ['<p>Bassin en torsion</p>', 'Bassin en torsion']
    ]) {
      const chart = parseBodyChart(previous);
      expect(serializeBodyChart(chart)).toBe(previous);
      expect(bodyChartToText(previous, plain)).toBe(text);
      const withZone = parseBodyChart(serializeBodyChart({ ...chart, zones: { sacrum: 1 } }));
      expect(withZone.previous).toBe(previous);
      expect(serializeBodyChart({ ...withZone, zones: {} })).toBe(previous);
    }
  });

  it('écarte les zones et intensités inconnues', () => {
    expect(parseBodyChart('{"v":2,"zones":{"inconnue":2,"sacrum":9,"front":1}}').zones).toEqual({ front: 1 });
    expect(bodyChartToText('', plain)).toBe('');
  });
});
