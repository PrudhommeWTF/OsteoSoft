import { StatisticsChartResult } from '../../core/api.types';
import { formatStatistic, statisticDelta } from './statistics-format';

const result = (total: number | null, previousTotal: number | null, previousCount = 50) =>
  ({ total, previousTotal, previousCount, count: 50 }) as StatisticsChartResult;

describe('chiffres des statistiques', () => {
  it('montre les montants sans jamais arrondir au-dessus, et un tiret sans donnée', () => {
    expect(formatStatistic(99_999, 'euros', true).replace(/\s/g, ' ')).toBe('999 €');
    expect(formatStatistic(null, 'percent')).toBe('—');
  });

  it('écart : couleur selon le sens, petite base et base nulle sans pourcentage', () => {
    expect(statisticDelta(result(110, 100), 'count')).toEqual({ text: '▲ 10 %', tone: 'good' });
    expect(statisticDelta(result(0.08, 0.05), 'percent', true)).toEqual({ text: '▲ 3 pt', tone: 'bad' });
    expect(statisticDelta(result(100, 100), 'count')).toEqual({ text: 'stable', tone: 'neutral' });
    expect(statisticDelta(result(9, 3, 3), 'count')).toEqual({ text: '3 avant', tone: 'neutral' });
    expect(statisticDelta(result(5000, -2000), 'euros')?.tone).toBe('neutral');
    expect(statisticDelta(result(12, 0, 0), 'count')).toBeNull();
  });
});
