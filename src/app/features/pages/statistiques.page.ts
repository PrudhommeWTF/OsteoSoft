import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { StatisticsCatalog, StatisticsChartDefinition, StatisticsChartResult, StatisticsPayload, StatisticsQuery, StatisticsSavedChart } from '../../core/api.types';
import { apiErrorMessage } from '../../core/system-update.service';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { DateRangePickerComponent, DateRangeValue } from '../../shared/date-range-picker/date-range-picker.component';
import { StatisticsAssistant } from './statistics-assistant';
import { StatisticsChart } from './statistics-chart';
import { formatStatistic, statisticDelta } from './statistics-format';

type Period = 'mois' | 'trimestre' | '12-mois' | 'annee' | 'annee-derniere' | 'annees' | 'perso';
const PERIODS: readonly Period[] = ['mois', 'trimestre', '12-mois', 'annee', 'annee-derniere', 'annees', 'perso'];

const chart = (measure: string, dimension: string, display: StatisticsChartDefinition['display'], extra: Partial<StatisticsChartDefinition> = {}): StatisticsChartDefinition =>
  ({ measure, dimension, display, split: null, ...extra });

// La question de la page : « mon activité va-t-elle bien ? ». Cinq chiffres, chacun ouvre sa courbe.
const INDICATORS = ['consultations', 'newPatients', 'collected', 'profit', 'missedRate'] as const;
const INDICATOR_CHARTS = INDICATORS.map((measure) => chart(measure, 'time', 'line', { compare: true }));

// Puis « qu'est-ce qui l'explique ? ».
const BREAKDOWNS: readonly { title: string; definition: StatisticsChartDefinition; severalPractitioners?: boolean }[] = [
  { title: 'Motifs de consultation', definition: chart('consultations', 'reason', 'list') },
  { title: 'Comment vos nouveaux patients vous ont connu', definition: chart('newPatients', 'referral', 'list') },
  { title: 'Premières visites et suivis', definition: chart('consultations', 'time', 'bar', { split: 'visitType' }) },
  { title: 'Jours les plus chargés', definition: chart('consultations', 'weekday', 'bar') },
  { title: 'Âge de vos patients', definition: chart('patients', 'age', 'bar', { split: 'sex' }) },
  { title: 'Recettes par moyen de paiement', definition: chart('collected', 'paymentMethod', 'list') },
  { title: 'Consultations par praticien', definition: chart('consultations', 'practitioner', 'list'), severalPractitioners: true },
  { title: 'Villes de vos patients', definition: chart('patients', 'city', 'list'), severalPractitioners: true }
];

const isoDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

@Component({
  selector: 'app-statistiques-page',
  imports: [DateRangePickerComponent, StatisticsAssistant, StatisticsChart],
  templateUrl: './statistiques.page.html',
  styleUrl: './statistiques.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class StatistiquesPage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly period = signal<Period>('12-mois');
  readonly customRange = signal<DateRangeValue>({ from: '', to: '' });
  readonly severalYears = signal(5);
  readonly allOffices = signal(false);
  readonly practitionerId = signal<number | null>(null);
  readonly selected = signal<(typeof INDICATORS)[number]>('consultations');

  readonly payload = signal<StatisticsPayload | null>(null);
  readonly savedCharts = signal<StatisticsSavedChart[]>([]);
  readonly isLoading = signal(true);
  readonly errorMessage = signal('');
  readonly notice = signal('');
  /** Fenêtre de l'assistant : fermée (null), nouveau graphique ('new') ou graphique à modifier. */
  readonly assistant = signal<StatisticsSavedChart | 'new' | null>(null);
  private loadNumber = 0;

  readonly range = computed<DateRangeValue>(() => {
    const now = new Date();
    const [year, month] = [now.getFullYear(), now.getMonth()];
    const until = (from: Date) => ({ from: isoDay(from), to: isoDay(now) });
    switch (this.period()) {
      case 'mois': return until(new Date(year, month, 1));
      case 'trimestre': return until(new Date(year, month - 2, 1));
      case '12-mois': return until(new Date(year, month - 11, 1));
      case 'annee': return until(new Date(year, 0, 1));
      case 'annee-derniere': return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
      case 'annees': return until(new Date(year - this.severalYears() + 1, 0, 1));
      case 'perso': return this.customRange();
    }
  });
  readonly query = computed<StatisticsQuery>(() => ({
    ...this.range(), officeId: this.allOffices() ? null : this.auth.activeOfficeId(), practitionerId: this.practitionerId()
  }));
  readonly rangeLabel = computed(() => {
    const format = (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
    const { from, to } = this.range();
    return from && to ? `${format(from)} – ${format(to)}` : '';
  });
  readonly previousName = computed(() => {
    const years = this.payload()?.comparedYears ?? 1;
    return years > 1 ? `${years} ans plus tôt` : 'Un an plus tôt';
  });

  readonly offices = computed(() => this.payload()?.scope.offices ?? []);
  readonly practitioners = computed(() => this.payload()?.scope.practitioners ?? []);
  readonly officeName = computed(() => this.offices().find(({ id }) => id === this.auth.activeOfficeId())?.name ?? 'Cabinet en cours');

  readonly tiles = computed(() => {
    const payload = this.payload();
    if (!payload) return [];
    return INDICATORS.map((id, index) => {
      const measure = this.measureOf(payload.catalog, id);
      const result = payload.charts[index];
      return {
        id, measure, result,
        value: formatStatistic(result.total, measure.unit, true),
        delta: statisticDelta(result, measure.unit, id === 'missedRate'),
        before: formatStatistic(result.previousTotal, measure.unit),
        spark: this.sparkline(result.series[0].values)
      };
    });
  });
  readonly main = computed(() => {
    const index = INDICATORS.indexOf(this.selected());
    return { definition: INDICATOR_CHARTS[index], ...this.tiles()[index] };
  });
  readonly breakdowns = computed(() => {
    const payload = this.payload();
    if (!payload) return [];
    const several = this.practitioners().length > 1;
    return BREAKDOWNS
      .map((item, index) => ({ ...item, measure: this.measureOf(payload.catalog, item.definition.measure), multi: this.isMulti(payload.catalog, item.definition), result: payload.charts[INDICATORS.length + index] }))
      .filter((item) => several || !item.severalPractitioners);
  });
  readonly personal = computed(() => {
    const payload = this.payload();
    if (!payload) return [];
    const offset = INDICATORS.length + BREAKDOWNS.length;
    // Un graphique tout juste enregistré attend le calcul suivant.
    return this.savedCharts().flatMap((saved, index) => {
      const result: StatisticsChartResult | undefined = payload.charts[offset + index];
      return result ? [{ saved, result, measure: this.measureOf(payload.catalog, saved.definition.measure), multi: this.isMulti(payload.catalog, saved.definition) }] : [];
    });
  });

  readonly onlyMine = computed(() => this.savedCharts().every(({ mine }) => mine));

  constructor() {
    const params = this.route.snapshot.queryParamMap;
    const period = PERIODS.find((id) => id === params.get('periode'));
    if (period && (period !== 'perso' || (params.get('du') && params.get('au')))) {
      this.customRange.set({ from: params.get('du') ?? '', to: params.get('au') ?? '' });
      this.period.set(period);
    }
    const indicator = INDICATORS.find((id) => id === params.get('indicateur'));
    if (indicator) this.selected.set(indicator);
    void this.api.getMyUserProfile()
      .then((profile) => this.severalYears.set(Math.min(Math.max(Number(profile?.defaultYearsForStatistics) || 5, 2), 10)))
      .catch(() => undefined);

    effect(() => {
      const { from, to } = this.query();
      if (from && to && from <= to) untracked(() => void this.load());
    });
    effect(() => {
      const [periode, { from, to }, indicateur] = [this.period(), this.customRange(), this.selected()];
      const custom = periode === 'perso';
      void this.router.navigate([], {
        relativeTo: this.route, replaceUrl: true, queryParamsHandling: 'merge',
        queryParams: { periode: periode === '12-mois' ? null : periode, du: custom ? from : null, au: custom ? to : null, indicateur: indicateur === 'consultations' ? null : indicateur }
      });
    });
  }

  async load(): Promise<void> {
    const number = ++this.loadNumber;
    const query = this.query();
    this.isLoading.set(true);
    this.errorMessage.set('');
    try {
      const saved = await this.api.getStatisticsCharts(query.officeId);
      const payload = await this.api.queryStatistics(query, [...INDICATOR_CHARTS, ...BREAKDOWNS.map(({ definition }) => definition), ...saved.map(({ definition }) => definition)]);
      if (number !== this.loadNumber) return; // une demande plus récente est partie entre-temps
      this.savedCharts.set(saved);
      this.payload.set(payload);
      if (payload.scope.practitionerId !== query.practitionerId) this.practitionerId.set(payload.scope.practitionerId);
    } catch {
      if (number === this.loadNumber) this.errorMessage.set('Les statistiques n’ont pas pu s’afficher. Vérifiez votre connexion puis réessayez.');
    } finally {
      if (number === this.loadNumber) this.isLoading.set(false);
    }
  }

  onPeriodChange(value: string): void {
    const period = PERIODS.find((id) => id === value) ?? '12-mois';
    if (period === 'perso') this.customRange.set(this.range());
    this.period.set(period);
  }

  onPractitionerChange(value: string): void {
    this.practitionerId.set(Number(value) || null);
  }

  async onChartSaved(title: string): Promise<void> {
    this.assistant.set(null);
    this.notice.set(`« ${title} » est enregistré.`);
    await this.load();
  }

  async removeChart({ id, title, shared }: StatisticsSavedChart): Promise<void> {
    const warning = shared ? '\n\nIl disparaîtra aussi pour les autres praticiens du cabinet.' : '';
    if (!window.confirm(`Supprimer « ${title} »\u00a0?${warning}`)) return;
    this.notice.set('');
    try {
      await this.api.deleteStatisticsChart(id);
      this.notice.set(`« ${title} » est supprimé.`);
      await this.load();
    } catch (error) {
      this.errorMessage.set(apiErrorMessage(error, 'Le graphique n’a pas pu être supprimé.'));
    }
  }

  private measureOf(catalog: StatisticsCatalog, id: string) {
    return catalog.measures.find((measure) => measure.id === id)!;
  }

  private isMulti(catalog: StatisticsCatalog, { dimension }: StatisticsChartDefinition): boolean {
    return catalog.dimensions.find(({ id }) => id === dimension)?.multi ?? false;
  }

  /** Tracé miniature, dans un cadre de 100 × 28, sur la même période que la grande courbe. */
  private sparkline(values: (number | null)[]): string {
    const known = values.map((value) => value ?? 0);
    const [low, high] = [Math.min(0, ...known), Math.max(...known, 0)];
    if (known.length < 2 || high === low) return '';
    return known.map((value, index) => `${((index / (known.length - 1)) * 100).toFixed(1)},${(27 - ((value - low) / (high - low)) * 26).toFixed(1)}`).join(' ');
  }
}
