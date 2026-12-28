import { StatisticsChartResult, StatisticsUnit } from '../../core/api.types';

const count = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 1 });
const euros = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const roundEuros = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

/** Valeur lisible. Les montants arrivent en centimes ; round : sans les centimes, tronqué et jamais arrondi au-dessus. */
export function formatStatistic(value: number | null | undefined, unit: StatisticsUnit, round = false): string {
  if (value == null) return '—';
  if (unit === 'percent') return percent.format(value);
  if (unit === 'euros') return round ? roundEuros.format(Math.trunc(value / 100)) : euros.format(value / 100);
  return count.format(value);
}

export type StatisticDelta = { text: string; tone: 'good' | 'bad' | 'neutral' };

/**
 * Écart avec la période d'avant. Sur une base trop petite, un pourcentage ne veut rien dire : on montre
 * l'ancienne valeur, sans couleur. lowerIsBetter : une baisse est une bonne nouvelle.
 */
export function statisticDelta(result: StatisticsChartResult, unit: StatisticsUnit, lowerIsBetter = false): StatisticDelta | null {
  const { total, previousTotal, previousCount } = result;
  if (total == null || previousTotal == null || previousCount === 0) return null;
  if (previousCount < 5 || (unit !== 'percent' && previousTotal <= 0)) return { text: `${formatStatistic(previousTotal, unit, true)} avant`, tone: 'neutral' };
  const change = unit === 'percent' ? Math.round((total - previousTotal) * 1000) / 10 : Math.round(((total - previousTotal) / previousTotal) * 100);
  const size = unit === 'percent' ? `${count.format(Math.abs(change))} pt` : `${count.format(Math.abs(change))} %`;
  if (change === 0) return { text: 'stable', tone: 'neutral' };
  return { text: `${change > 0 ? '▲' : '▼'} ${size}`, tone: change > 0 === lowerIsBetter ? 'bad' : 'good' };
}
