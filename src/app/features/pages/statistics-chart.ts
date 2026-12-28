import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  ArcElement, BarController, BarElement, CategoryScale, Chart as ChartJs, DoughnutController, Filler, Legend, LinearScale,
  LineController, LineElement, PointElement, Tooltip
} from 'chart.js';

import { StatisticsChartDefinition, StatisticsChartResult, StatisticsMeasure } from '../../core/api.types';
import { ThemeService } from '../../core/theme.service';
import { formatStatistic } from './statistics-format';

ChartJs.register(LineController, DoughnutController, BarController, CategoryScale, LinearScale, PointElement, LineElement, ArcElement, BarElement, Tooltip, Legend, Filler);

// Une catégorie garde sa couleur d'un graphique à l'autre ; les autres suivent l'ordre de la palette.
const PALETTE = { light: ['#3a68a8', '#c77f2b', '#3c8f74', '#8a5fa8', '#b5524a', '#5f8fa3'], dark: ['#6f9ad6', '#e0a458', '#5cc0a0', '#b693d4', '#e07a72', '#8fc1d6'] };
const NAMED: Readonly<Record<string, { light: string; dark: string }>> = {
  Femme: { light: '#8a5fa8', dark: '#b693d4' },
  Homme: { light: '#3a68a8', dark: '#6f9ad6' },
  'Première visite': { light: '#3a68a8', dark: '#6f9ad6' },
  Suivi: { light: '#b9cbe3', dark: '#3b5374' },
  Venu: { light: '#3a68a8', dark: '#6f9ad6' },
  'Venu en retard': { light: '#b9cbe3', dark: '#3b5374' },
  Absent: { light: '#b5524a', dark: '#e07a72' },
  'Absent excusé': { light: '#c77f2b', dark: '#e0a458' },
  'Non renseigné': { light: '#a9b4c2', dark: '#5b6b7d' },
  Annulé: { light: '#a9b4c2', dark: '#5b6b7d' },
  'Présence non notée': { light: '#d5dbe3', dark: '#3a4654' },
  Autres: { light: '#a9b4c2', dark: '#5b6b7d' }
};

/** Dessine un graphique de statistiques : barres, courbe, classement ou anneau. Les valeurs sont aussi en tableau pour les lecteurs d'écran. */
@Component({
  selector: 'app-statistics-chart',
  imports: [RouterLink],
  templateUrl: './statistics-chart.html',
  styleUrl: './statistics-chart.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class StatisticsChart {
  readonly definition = input.required<StatisticsChartDefinition>();
  readonly result = input.required<StatisticsChartResult>();
  readonly measure = input.required<StatisticsMeasure>();
  readonly label = input.required<string>();
  /** Une ligne peut compter dans plusieurs catégories : pas de part du total. */
  readonly multi = input(false);
  readonly previousName = input('Un an plus tôt');
  readonly tall = input(false);

  private readonly theme = inject(ThemeService);
  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('canvas');

  readonly isEmpty = computed(() => this.result().count === 0 && !this.result().previous?.some((value) => value));
  readonly isList = computed(() => this.definition().display === 'list');
  readonly tone = computed(() => {
    if (this.measure().unit === 'euros') return 'money';
    return this.definition().measure.startsWith('missed') ? 'warn' : 'activity';
  });

  readonly rows = computed(() => {
    const { labels, series, total, patientIds } = this.result();
    const values = series[0]?.values ?? [];
    const top = Math.max(...values.map((value) => value ?? 0), 0);
    const withShare = this.measure().additive && !this.multi() && !!total && total > 0;
    return labels.map((name, index) => {
      const value = values[index] ?? null;
      return {
        name,
        patientId: patientIds?.[index] ?? null,
        value: this.format(value),
        share: withShare ? formatStatistic((value ?? 0) / total, 'percent') : '',
        width: top > 0 ? Math.max(0, ((value ?? 0) / top) * 100) : 0
      };
    });
  });
  /** Six lignes d'abord : une carte de classement garde la hauteur de ses voisines. */
  readonly expanded = signal(false);
  readonly shownRows = computed(() => (this.expanded() || this.rows().length <= 7 ? this.rows() : this.rows().slice(0, 6)));
  readonly hiddenCategories = computed(() => Math.max(0, (this.result().categoryCount ?? 0) - 10));

  /** Rien n'existait à l'époque : une ligne à zéro n'apprendrait rien. */
  private readonly previous = computed(() => (this.result().previousCount ? this.result().previous : null));
  readonly table = computed(() => {
    const { labels, series } = this.result();
    const previous = this.previous();
    const columns = [...series, ...(previous ? [{ name: this.previousName(), values: previous }] : [])];
    return { headers: columns.map(({ name }) => name), rows: labels.map((name, index) => ({ name, values: columns.map(({ values }) => this.format(values[index])) })) };
  });

  constructor() {
    effect((onCleanup) => {
      const canvas = this.canvas()?.nativeElement;
      const theme = this.theme.effectiveTheme();
      if (!canvas) return;
      const chart = this.draw(canvas, theme);
      onCleanup(() => chart.destroy());
    });
  }

  private format(value: number | null | undefined): string {
    return formatStatistic(value, this.measure().unit);
  }

  private draw(canvas: HTMLCanvasElement, theme: 'light' | 'dark'): ChartJs {
    const styles = getComputedStyle(document.documentElement);
    const token = (name: string) => styles.getPropertyValue(name).trim();
    const text = token('--text-soft');
    const main = token({ money: '--ok', warn: '--warn', activity: '--accent' }[this.tone()]);
    const { labels, series, unfinished } = this.result();
    const previous = this.previous();
    const { display, dimension, split } = this.definition();
    const colorOf = (name: string, index: number) => NAMED[name]?.[theme] ?? PALETTE[theme][index % PALETTE[theme].length];
    const last = labels.length - 1;
    // Points proportionnés à l'axe : les montants arrivent en centimes.
    const scale = (values: (number | null)[]) => values.map((value) => (value != null && this.measure().unit === 'euros' ? value / 100 : value));
    const back = (value: number) => this.format(this.measure().unit === 'euros' ? value * 100 : value);
    const font = { family: 'Manrope, system-ui, sans-serif', size: 12 };
    const legend = { position: 'bottom' as const, labels: { usePointStyle: true, pointStyle: 'circle', boxHeight: 7, color: text, font } };

    if (display === 'donut') {
      return new ChartJs(canvas, {
        type: 'doughnut',
        data: {
          labels,
          datasets: [{ data: scale(series[0].values) as number[], backgroundColor: labels.map(colorOf), borderColor: token('--surface'), borderWidth: 2 }]
        },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false, cutout: '64%',
          plugins: { legend: { ...legend, position: 'right' }, tooltip: { callbacks: { label: (item) => ` ${item.label} : ${back(item.parsed)}` } } }
        }
      });
    }

    const isLine = display === 'line';
    const datasets = series.map(({ name, values }, index) => {
      const color = split ? colorOf(name, index) : main;
      return {
        type: (isLine ? 'line' : 'bar') as 'bar' | 'line', label: name, data: scale(values), borderColor: color,
        // Période en cours : dernier point en pointillés, dernière barre plus claire.
        ...(isLine
          ? { backgroundColor: `${color}1f`, fill: !split, borderWidth: 2, pointRadius: labels.length === 1 ? 4 : 0, pointHoverRadius: 5, pointBackgroundColor: color, cubicInterpolationMode: 'monotone' as const, spanGaps: true,
              segment: { borderDash: (context: { p1DataIndex: number }) => (unfinished && context.p1DataIndex === last ? [4, 4] : undefined) } }
          : { backgroundColor: values.map((_, at) => (unfinished && at === last ? `${color}80` : color)), borderRadius: split ? 0 : 4, maxBarThickness: 44, stack: 'main' })
      };
    });
    if (previous) {
      datasets.push({
        type: 'line', label: this.previousName(), data: scale(previous), borderColor: token('--secondary'), backgroundColor: 'transparent', fill: false,
        borderWidth: 1.5, pointRadius: 0, pointHoverRadius: 4, pointBackgroundColor: token('--secondary'), cubicInterpolationMode: 'monotone', spanGaps: true, borderDash: [5, 4]
      } as unknown as (typeof datasets)[number]);
    }
    return new ChartJs(canvas, {
      type: isLine ? 'line' : 'bar',
      data: { labels, datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { ...legend, display: datasets.length > 1 },
          tooltip: { callbacks: { label: (item) => ` ${item.dataset.label} : ${back(Number(item.parsed.y))}` } }
        },
        scales: {
          x: { stacked: !isLine, grid: { display: false }, border: { color: token('--border') }, ticks: { color: text, font, maxRotation: dimension === 'time' ? 0 : 45, autoSkip: dimension === 'time' || dimension === 'hour', maxTicksLimit: 8 } },
          y: {
            stacked: !isLine, beginAtZero: true, grid: { color: token('--border') }, border: { display: false },
            ticks: { color: text, font, maxTicksLimit: 6, precision: this.measure().unit === 'count' ? 0 : undefined, callback: (value) => formatStatistic(Number(value) * (this.measure().unit === 'euros' ? 100 : 1), this.measure().unit, true) }
          }
        }
      }
    });
  }
}
