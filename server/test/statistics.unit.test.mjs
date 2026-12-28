// Statistiques (server/lib/statistics.mjs) : fonctions pures. Les calculs sur la base sont vérifiés par
// statistics.test.mjs.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  STATISTICS_CATALOG,
  isValidChartDefinition,
  normalizeStatisticsText,
  parseStatisticsAntecedents,
  statisticsPeriods,
  stripStatisticsHtml,
  timeStepFor
} from '../lib/statistics.mjs';

describe('Texte', () => {
  test('espaces compactés, balises retirées', () => {
    assert.equal(normalizeStatisticsText('  a   b\tc '), 'a b c');
    assert.equal(normalizeStatisticsText(null), '');
    assert.equal(stripStatisticsHtml('<p>Bonjour <b>monde</b></p>'), 'Bonjour monde');
  });
});

describe('Périodes', () => {
  const day = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');

  test('comparée à la même durée, décalée d\'années entières', () => {
    const year = statisticsPeriods('2026-01-01', '2026-06-30');
    assert.deepEqual([year.previousStart, year.previousEnd].map(day), ['2025-1-1', '2025-7-1']);
    const fiveYears = statisticsPeriods('2022-01-01', '2026-12-28');
    assert.equal(fiveYears.years, 5);
    assert.deepEqual([fiveYears.previousStart, fiveYears.previousEnd].map(day), ['2017-1-1', '2021-12-29']);
  });

  test('découpage du temps selon la durée', () => {
    assert.deepEqual([31, 90, 365, 1826, 3650].map(timeStepFor), ['day', 'week', 'month', 'quarter', 'year']);
  });
});

describe('Catalogue', () => {
  test('tout ce que l\'assistant propose est accepté par le serveur', () => {
    for (const measure of STATISTICS_CATALOG.measures) {
      for (const dimension of measure.dimensions) {
        for (const display of dimension.displays) {
          for (const split of [null, ...dimension.splits]) {
            assert.ok(isValidChartDefinition({ measure: measure.id, dimension: dimension.id, split, display }), `${measure.id} ${dimension.id} ${split} ${display}`);
          }
        }
      }
    }
  });

  test('refuse ce qui n\'a pas de sens ou n\'existe pas', () => {
    const base = { measure: 'consultations', dimension: 'time', split: null, display: 'bar' };
    assert.ok(isValidChartDefinition({ ...base, compare: true }));
    for (const wrong of [{ measure: 'constructor' }, { dimension: 'paymentMethod' }, { dimension: '__proto__' }, { display: 'donut' }, { split: 'reason' },
      { split: 'sex', compare: true }, { dimension: 'year', compare: true }]) {
      assert.equal(isValidChartDefinition({ ...base, ...wrong }), false, JSON.stringify(wrong));
    }
    assert.equal(isValidChartDefinition(null), false);
  });
});

describe('parseStatisticsAntecedents', () => {
  test('lit un JSON d antécédents', () => {
    const items = parseStatisticsAntecedents(JSON.stringify([
      { category: 'Chirurgical', description: 'Appendicectomie' },
      { description: 'Sans catégorie' }
    ]));
    assert.equal(items.length, 2);
    assert.equal(items[0].category, 'Chirurgical');
    assert.equal(items[0].label, 'Appendicectomie');
    assert.equal(items[1].category, 'Antécédent');
  });

  test('renvoie une liste vide pour une entrée vide', () => {
    assert.deepEqual(parseStatisticsAntecedents(''), []);
    assert.deepEqual(parseStatisticsAntecedents(null), []);
  });

  test('traite un texte libre non-JSON comme un antécédent unique', () => {
    const items = parseStatisticsAntecedents('Diabète');
    assert.equal(items.length, 1);
    assert.equal(items[0].label, 'Diabète');
  });
});
