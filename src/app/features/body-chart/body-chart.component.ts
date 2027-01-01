import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { HtmlSanitizerService } from '../../core/html-sanitizer.service';
import {
  BODY_FIGURES, BodyModel, LEGACY_BACKGROUNDS, PAIN_LEVELS, PainLevel, ZONE_NAMES,
  describeStrokes, describeZones, parseBodyChart, parseLegacyDrawing, serializeBodyChart
} from './body-chart';
import { ERASER_RADIUS, INKS, Ink, PEN_WIDTH, Point, Stroke, erase, simplify, steady, strokePath } from './strokes';

type Tool = 'zones' | 'crayon' | 'gomme';

/** Le serveur refuse un schéma de plus de 500 000 caractères, et toute la consultation avec. */
const MAX_LENGTH = 450_000;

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
  readonly model = signal<BodyModel>('adulte');
  readonly zones = signal<Record<string, PainLevel>>({});
  readonly strokes = signal<Stroke[]>([]);
  readonly tool = signal<Tool>('zones');
  readonly tools: { id: Tool; label: string; icon: string }[] = [
    { id: 'zones', label: 'Zones', icon: 'fa-hand-pointer' },
    { id: 'crayon', label: 'Crayon', icon: 'fa-pen' },
    { id: 'gomme', label: 'Gomme', icon: 'fa-eraser' }
  ];
  readonly inks = INKS;
  readonly ink = signal<Ink>('noir');
  readonly penWidth = PEN_WIDTH;
  readonly eraserRadius = ERASER_RADIUS;
  /** Trait en cours, pas encore enregistré. */
  readonly draft = signal<{ figure: string; points: Point[] } | null>(null);
  readonly eraser = signal<{ figure: string; at: Point } | null>(null);
  readonly isFull = signal(false);
  /** Tracés d'avant chaque geste, pour « Annuler ». */
  readonly undoSteps = signal<Stroke[][]>([]);
  private gesture: { pointerId: number; pointerType: string; erasing: boolean; last: Point | null; before: Stroke[] } | null = null;
  /** Un stylet a servi : la main posée sur l'écran ne doit plus rien tracer. */
  private penSeen = false;

  readonly hovered = signal('');
  /** Zones retirées par « Effacer les zones », tant qu'on peut les rétablir. */
  readonly cleared = signal<Record<string, PainLevel> | null>(null);
  private readonly previous = signal('');
  private emitted: string | null = null;

  readonly figures = computed(() => BODY_FIGURES[this.model()]);
  readonly bodies = computed(() => this.figures().filter((figure) => figure.isBody));
  readonly skulls = computed(() => this.figures().filter((figure) => !figure.isBody));
  readonly selected = computed(() => Object.entries(this.zones()).map(([id, level]) => ({ id, level, name: ZONE_NAMES.get(id)! })));
  readonly summary = computed(() => [describeZones(this.zones()), describeStrokes(this.strokes())].filter(Boolean).join(' ') || 'Rien d\'indiqué.');
  readonly hint = computed(() => {
    if (this.isFull()) return 'Le schéma est plein : gommez une partie du tracé pour continuer.';
    if (this.tool() === 'gomme') return 'Passez la gomme sur le tracé';
    return ZONE_NAMES.get(this.hovered()) ?? 'Cliquez une zone pour l\'ajouter ou la retirer';
  });
  /** Tracés à afficher, par silhouette du modèle choisi. */
  readonly paths = computed(() => {
    const paths: Record<string, { d: string; ink: Ink }[]> = {};
    for (const { model, figure, ink, points } of this.strokes()) {
      if (model === this.model()) (paths[figure] ??= []).push({ d: strokePath(points), ink });
    }
    const draft = this.draft();
    if (draft?.points.length) (paths[draft.figure] ??= []).push({ d: strokePath(steady(draft.points)), ink: this.ink() });
    return paths;
  });
  readonly hasDrawing = computed(() => this.strokes().some((stroke) => stroke.model === this.model()));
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
        this.strokes.set(chart.strokes);
        this.undoSteps.set([]);
        this.isFull.set(false);
        this.stopGesture();
        this.previous.set(chart.previous);
        this.cleared.set(null);
      });
    });
  }

  setModel(model: BodyModel): void {
    this.model.set(model);
    if (this.selected().length || this.strokes().length) this.emit();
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

  // ── Tracé à main levée ──────────────────────────────────────────────────────

  selectTool(tool: Tool): void {
    this.tool.set(tool);
    this.hovered.set('');
    this.eraser.set(null);
    this.penSeen = false;
  }

  startStroke(event: PointerEvent, figure: string): void {
    if (this.tool() === 'zones' || event.button > 0 && !this.isEraserTip(event)) return;
    if (event.pointerType === 'pen') {
      // La paume touche souvent l'écran avant la pointe : son trait est abandonné.
      if (this.gesture?.pointerType === 'touch') this.cancelStroke();
      this.penSeen = true;
    }
    if (this.gesture || (event.pointerType === 'touch' && this.penSeen)) return;
    const svg = event.currentTarget as SVGSVGElement;
    svg.setPointerCapture(event.pointerId);
    const erasing = this.tool() === 'gomme' || this.isEraserTip(event);
    this.gesture = { pointerId: event.pointerId, pointerType: event.pointerType, erasing, last: null, before: this.strokes() };
    this.draft.set({ figure, points: [] });
    this.follow(event, svg, figure);
  }

  moveStroke(event: PointerEvent, figure: string): void {
    const svg = event.currentTarget as SVGSVGElement;
    if (this.gesture?.pointerId === event.pointerId) {
      // Entre deux affichages, un stylet rapide donne plusieurs points : sans eux, les courbes sont anguleuses.
      const steps = event.getCoalescedEvents?.() ?? [];
      for (const step of steps.length ? steps : [event]) this.follow(step, svg, figure);
    } else if (!this.gesture && this.tool() === 'gomme' && event.pointerType !== 'touch') {
      const at = this.locate(event, svg);
      this.eraser.set(at && { figure, at });
    }
  }

  endStroke(event: PointerEvent): void {
    if (this.gesture?.pointerId !== event.pointerId) return;
    const { before } = this.gesture;
    this.finishLine();
    this.stopGesture();
    this.commitStrokes(before);
  }

  /** Geste repris par le système (défilement, paume) : rien n'en reste. */
  abortStroke(event: PointerEvent): void {
    if (this.gesture?.pointerId === event.pointerId) this.cancelStroke();
  }

  undo(): void {
    const steps = this.undoSteps();
    if (!steps.length) return;
    this.strokes.set(steps[steps.length - 1]);
    this.undoSteps.set(steps.slice(0, -1));
    this.isFull.set(false);
    this.emit();
  }

  clearStrokes(): void {
    if (!this.hasDrawing()) return;
    const before = this.strokes();
    this.strokes.set(before.filter((stroke) => stroke.model !== this.model()));
    this.commitStrokes(before);
  }

  /** Bout gomme d'un stylet : il efface même quand le crayon est choisi. */
  private isEraserTip(event: PointerEvent): boolean {
    return event.pointerType === 'pen' && (event.buttons & 32) !== 0;
  }

  /** Position dans le dessin de la silhouette ; hors du cadre, rien. */
  private locate(event: PointerEvent, svg: SVGSVGElement): Point | null {
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const box = svg.viewBox.baseVal;
    return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height ? [x, y] : null;
  }

  private follow(event: PointerEvent, svg: SVGSVGElement, figure: string): void {
    const gesture = this.gesture!;
    const at = this.locate(event, svg);
    if (gesture.erasing) {
      this.eraser.set(at && { figure, at });
      if (at) this.strokes.set(erase(this.strokes(), this.model(), figure, gesture.last ?? at, at));
    } else if (at) {
      this.draft.update((draft) => ({ figure, points: [...(draft?.points ?? []), at] }));
    } else {
      // Sorti du cadre : le trait s'arrête au bord, un autre commence au retour.
      this.finishLine();
      this.draft.set({ figure, points: [] });
    }
    gesture.last = at;
  }

  private finishLine(): void {
    const draft = this.draft();
    if (!draft?.points.length) return;
    this.strokes.update((strokes) => [...strokes, { model: this.model(), figure: draft.figure, ink: this.ink(), points: simplify(steady(draft.points)) }]);
  }

  private cancelStroke(): void {
    if (this.gesture) this.strokes.set(this.gesture.before);
    this.stopGesture();
  }

  private stopGesture(): void {
    this.gesture = null;
    this.draft.set(null);
    this.eraser.set(null);
  }

  private commitStrokes(before: Stroke[]): void {
    const strokes = this.strokes();
    if (strokes === before) return;
    const isTooLong = this.serialize().length > MAX_LENGTH;
    this.isFull.set(isTooLong);
    if (isTooLong && strokes.length > before.length) {
      this.strokes.set(before);
      return;
    }
    this.undoSteps.update((steps) => [...steps, before]);
    this.emit();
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
    this.emitted = this.serialize();
    this.valueChange.emit(this.emitted);
  }

  private serialize(): string {
    return serializeBodyChart({ model: this.model(), zones: this.zones(), strokes: this.strokes(), previous: this.previous() });
  }
}
