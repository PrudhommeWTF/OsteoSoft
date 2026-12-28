import { ChangeDetectionStrategy, Component, OnInit, computed, effect, inject, input, output, signal } from '@angular/core';

import { StatisticsCatalog, StatisticsChartDefinition, StatisticsChartResult, StatisticsDisplay, StatisticsQuery, StatisticsSavedChart, StatisticsScope } from '../../core/api.types';
import { ApiService } from '../../core/api.service';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { apiErrorMessage } from '../../core/system-update.service';
import { StatisticsChart } from './statistics-chart';

const EXAMPLES: readonly { title: string; definition: StatisticsChartDefinition }[] = [
  { title: 'Patients venus le plus souvent', definition: { measure: 'consultations', dimension: 'patient', split: null, display: 'list' } },
  { title: 'Patients souvent absents', definition: { measure: 'missed', dimension: 'patient', split: null, display: 'list' } },
  { title: 'Antécédents les plus fréquents', definition: { measure: 'patients', dimension: 'antecedent', split: null, display: 'list' } },
  { title: 'Recettes par année', definition: { measure: 'collected', dimension: 'year', split: null, display: 'bar' } },
  { title: 'Heures les plus demandées', definition: { measure: 'appointments', dimension: 'hour', split: null, display: 'bar' } }
];

const DISPLAYS: Readonly<Record<StatisticsDisplay, { label: string; icon: string }>> = {
  bar: { label: 'Barres', icon: 'fa-solid fa-chart-column' },
  line: { label: 'Courbe', icon: 'fa-solid fa-chart-line' },
  list: { label: 'Classement', icon: 'fa-solid fa-bars-staggered' },
  donut: { label: 'Anneau', icon: 'fa-solid fa-chart-pie' }
};

/** Assistant « Créer un graphique » : trois questions, un aperçu calculé à chaque réponse. */
@Component({
  selector: 'app-statistics-assistant',
  imports: [DialogFocusDirective, StatisticsChart],
  templateUrl: './statistics-assistant.html',
  styleUrl: './statistics-assistant.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class StatisticsAssistant implements OnInit {
  readonly catalog = input.required<StatisticsCatalog>();
  readonly scope = input.required<StatisticsScope>();
  readonly query = input.required<StatisticsQuery>();
  /** Graphique à modifier, ou null pour en créer un. */
  readonly chart = input<StatisticsSavedChart | null>(null);
  readonly previousName = input('Un an plus tôt');
  readonly saved = output<string>();
  readonly closed = output<void>();

  private readonly api = inject(ApiService);
  private previewNumber = 0;
  private changed = false;

  readonly displayInfo = DISPLAYS;
  readonly definition = signal<StatisticsChartDefinition>({ measure: 'consultations', dimension: 'time', split: null, display: 'bar', compare: false });
  /** Titre écrit par la personne ; null tant que le titre proposé lui convient. */
  readonly typedTitle = signal<string | null>(null);
  readonly shared = signal(false);
  readonly officeId = signal<number | null>(null);
  /** L'aperçu garde la définition qu'il montre : la réponse arrive après le choix. */
  readonly preview = signal<{ definition: StatisticsChartDefinition; result: StatisticsChartResult } | null>(null);
  readonly isSaving = signal(false);
  readonly errorMessage = signal('');

  readonly groups = computed(() => {
    const measures = this.catalog().measures;
    return [...new Set(measures.map(({ group }) => group))].map((name) => ({ name, measures: measures.filter(({ group }) => group === name) }));
  });
  readonly measure = computed(() => this.catalog().measures.find(({ id }) => id === this.definition().measure)!);
  readonly dimensions = computed(() => this.measure().dimensions.filter(({ id }) => this.isUseful(id)).map(({ id }) => this.dimensionOf(id)));
  readonly choice = computed(() => this.measure().dimensions.find(({ id }) => id === this.definition().dimension)!);
  readonly splits = computed(() => this.choice().splits.filter((id) => this.isUseful(id)).map((id) => this.dimensionOf(id)));
  readonly examples = computed(() => EXAMPLES.filter(({ definition }) => this.isUseful(definition.dimension)));
  readonly suggestedTitle = computed(() => `${this.measure().label} ${this.dimensionOf(this.definition().dimension).by}`.slice(0, 80));
  readonly title = computed(() => this.typedTitle() ?? this.suggestedTitle());
  readonly previewMeasure = computed(() => this.catalog().measures.find(({ id }) => id === (this.preview()?.definition.measure ?? this.definition().measure))!);
  readonly previewMulti = computed(() => this.dimensionOf(this.preview()?.definition.dimension ?? 'time').multi);

  constructor() {
    effect(() => void this.loadPreview(this.definition(), this.query()));
  }

  ngOnInit(): void {
    const chart = this.chart();
    this.officeId.set(chart?.officeId ?? this.scope().officeId ?? this.scope().offices[0]?.id ?? null);
    if (!chart) return;
    this.definition.set({ ...chart.definition });
    this.typedTitle.set(chart.title);
    this.shared.set(chart.shared);
  }

  setMeasure(id: string): void {
    const measure = this.catalog().measures.find((item) => item.id === id)!;
    const { dimension } = this.definition();
    this.update({ measure: id, dimension: measure.dimensions.some((item) => item.id === dimension) ? dimension : 'time' });
  }

  /** Applique un choix, puis retire ce qui n'est plus possible avec lui. */
  update(change: Partial<StatisticsChartDefinition>): void {
    this.changed = true;
    this.definition.update((current) => {
      const next = { ...current, ...change };
      const choice = this.catalog().measures.find(({ id }) => id === next.measure)!.dimensions.find(({ id }) => id === next.dimension)!;
      if (next.split && !choice.splits.includes(next.split)) next.split = null;
      if (!choice.displays.includes(next.display)) next.display = choice.displays[0];
      if (next.dimension !== 'time' || next.split) next.compare = false;
      return next;
    });
  }

  useExample({ title, definition }: { title: string; definition: StatisticsChartDefinition }): void {
    this.typedTitle.set(title);
    this.update({ ...definition });
  }

  setTitle(value: string): void {
    this.changed = true;
    this.typedTitle.set(value);
  }

  close(): void {
    if (this.isSaving() || (this.changed && !window.confirm('Fermer sans enregistrer\u00a0?\n\nCe graphique sera perdu.'))) return;
    this.closed.emit();
  }

  async save(): Promise<void> {
    const title = this.title().trim();
    if (!title) {
      this.errorMessage.set('Donnez un titre à ce graphique.');
      document.getElementById('sa-title')?.focus();
      return;
    }
    this.isSaving.set(true);
    this.errorMessage.set('');
    try {
      await this.api.saveStatisticsChart(this.chart()?.id ?? null, { title, shared: this.shared(), officeId: this.officeId(), definition: this.definition() });
      this.saved.emit(title);
    } catch (error) {
      this.errorMessage.set(apiErrorMessage(error, 'Le graphique n’a pas pu être enregistré. Réessayez.'));
    } finally {
      this.isSaving.set(false);
    }
  }

  private dimensionOf(id: string) {
    return this.catalog().dimensions.find((dimension) => dimension.id === id)!;
  }

  /** Inutile de proposer « par praticien » quand on est seul, ni une liste de patients sans le droit de la voir. */
  private isUseful(dimension: string): boolean {
    if (dimension === 'patient') return this.scope().canListPatients;
    if (dimension === 'office') return this.scope().offices.length > 1;
    if (dimension === 'practitioner') return this.scope().practitioners.length > 1 || this.definition().dimension === 'practitioner';
    return true;
  }

  private async loadPreview(definition: StatisticsChartDefinition, query: StatisticsQuery): Promise<void> {
    const number = ++this.previewNumber;
    try {
      const { charts } = await this.api.queryStatistics(query, [definition]);
      if (number === this.previewNumber) this.preview.set({ definition, result: charts[0] });
    } catch (error) {
      if (number === this.previewNumber) this.errorMessage.set(apiErrorMessage(error, 'L’aperçu n’a pas pu se calculer.'));
    }
  }
}
