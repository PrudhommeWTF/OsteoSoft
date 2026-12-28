import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { HtmlSanitizerService } from '../../core/html-sanitizer.service';
import {
  BODY_FIGURES, BodyModel, LEGACY_BACKGROUNDS, PAIN_LEVELS, PainLevel, ZONE_NAMES,
  describeZones, parseBodyChart, parseLegacyDrawing, serializeBodyChart
} from './body-chart';

@Component({
  selector: 'app-body-chart',
  imports: [NgTemplateOutlet],
  templateUrl: './body-chart.component.html',
  styleUrl: './body-chart.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class BodyChartComponent {
  readonly value = input('');
  readonly valueChange = output<string>();

  private readonly sanitizer = inject(HtmlSanitizerService);
  private readonly zoneInput = viewChild.required<ElementRef<HTMLInputElement>>('zoneInput');

  readonly levels = PAIN_LEVELS;
  readonly names = ZONE_NAMES;
  readonly model = signal<BodyModel>('adulte');
  readonly zones = signal<Record<string, PainLevel>>({});
  readonly hovered = signal('');
  /** Zones retirées par « Tout effacer », tant qu'on peut les rétablir. */
  readonly cleared = signal<Record<string, PainLevel> | null>(null);
  private readonly previous = signal('');
  private emitted: string | null = null;

  readonly figures = computed(() => BODY_FIGURES[this.model()]);
  readonly bodies = computed(() => this.figures().filter((figure) => figure.isBody));
  readonly skulls = computed(() => this.figures().filter((figure) => !figure.isBody));
  readonly selected = computed(() => Object.entries(this.zones()).map(([id, level]) => ({ id, level, name: ZONE_NAMES.get(id)! })));
  readonly summary = computed(() => describeZones(this.zones()) || 'Aucune zone indiquée.');
  readonly suggestions = computed(() => [...new Set(this.figures().flatMap((figure) => figure.shapes.map((shape) => shape.zone)))]
    .map((id) => ZONE_NAMES.get(id)!)
    .sort((a, b) => a.localeCompare(b, 'fr')));

  readonly legacyDrawing = computed(() => {
    const legacy = parseLegacyDrawing(this.previous());
    return legacy && { ...legacy, background: LEGACY_BACKGROUNDS[legacy.model] };
  });
  readonly legacyText = computed(() => {
    const previous = this.previous();
    return previous.startsWith('{') ? '' : this.sanitizer.sanitize(previous);
  });

  constructor() {
    effect(() => {
      const value = this.value();
      // Notre propre saisie qui revient du parent : rien à relire (le modèle choisi sans zone serait perdu).
      if (value === this.emitted) return;
      untracked(() => {
        this.emitted = null;
        const chart = parseBodyChart(value);
        this.model.set(chart.model);
        this.zones.set(chart.zones);
        this.previous.set(chart.previous);
        this.cleared.set(null);
      });
    });
  }

  setModel(model: BodyModel): void {
    this.model.set(model);
    if (this.selected().length) this.emit();
  }

  toggle(id: string): void {
    if (this.zones()[id]) this.remove(id);
    else this.setLevel(id, 2);
  }

  setLevel(id: string, level: PainLevel): void {
    this.update({ ...this.zones(), [id]: level });
  }

  remove(id: string): void {
    const { [id]: _removed, ...rest } = this.zones();
    this.update(rest);
  }

  removeFromList(id: string): void {
    this.remove(id);
    // Le bouton cliqué disparaît : le focus clavier ne doit pas se perdre.
    this.zoneInput().nativeElement.focus({ preventScroll: true });
  }

  addByName(field: HTMLInputElement): void {
    const typed = field.value.trim().toLowerCase();
    const name = this.suggestions().find((suggestion) => suggestion.toLowerCase() === typed);
    const id = name && [...ZONE_NAMES].find(([, zoneName]) => zoneName === name)?.[0];
    if (!id) return;
    field.value = '';
    if (!this.zones()[id]) this.setLevel(id, 2);
  }

  clear(): void {
    const zones = this.zones();
    this.update({});
    this.cleared.set(zones);
  }

  restore(): void {
    this.update(this.cleared() ?? {});
  }

  /** Un doigt n'a pas de survol : le nom resterait affiché après l'appui. */
  hover(event: PointerEvent, id: string): void {
    if (event.pointerType === 'mouse') this.hovered.set(id);
  }

  private update(zones: Record<string, PainLevel>): void {
    this.zones.set(zones);
    this.cleared.set(null);
    this.emit();
  }

  private emit(): void {
    this.emitted = serializeBodyChart({ model: this.model(), zones: this.zones(), previous: this.previous() });
    this.valueChange.emit(this.emitted);
  }
}
