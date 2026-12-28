import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, input, model } from '@angular/core';

import { SeriesOccurrence } from '../../core/api.types';

const DATE_FORMATTER = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit'
});

/** Aperçu des dates d'une série (création ou déplacement groupé), à cocher une par une. */
@Component({
  selector: 'app-occurrence-list',
  standalone: true,
  template: `
    <h3 id="occurrence-list-title" class="occ-title" tabindex="-1">Vérifiez les dates</h3>
    <p class="occ-summary" role="status">
      {{ selectedCount() }} sur {{ occurrences().length }} cochées.
      @if (flaggedCount() > 0) {
        {{ flaggedCount() }} à vérifier&nbsp;: décochées, elles seront laissées de côté. Vous pouvez les recocher.
      }
    </p>
    <ul class="occ-list" aria-labelledby="occurrence-list-title">
      @for (row of occurrences(); track row.id ?? row.startsAt; let index = $index) {
        <li>
          <label class="occ-row" [class.occ-row--flagged]="row.closed || row.conflictIds.length > 0">
            <input type="checkbox" [checked]="row.selected" [disabled]="disabled()" (change)="toggle(index)" />
            <span class="occ-text">
              <span class="tabular-nums">{{ format(row.startsAt) }}</span>
              @if (row.previousStartsAt) {
                <span class="occ-previous tabular-nums">au lieu du {{ format(row.previousStartsAt) }}</span>
              }
              @if (row.conflictIds.length > 0) {
                <span class="occ-flag"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>Créneau déjà occupé</span>
              }
              @if (row.closed) {
                <span class="occ-flag"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>Cabinet fermé ce jour-là</span>
              }
            </span>
          </label>
        </li>
      }
    </ul>
  `,
  styles: `
    :host { display: block; }
    .occ-title { margin: 0 0 4px; font-size: 14.5px; font-weight: 700; color: var(--text); outline: none; }
    .occ-summary { margin: 0 0 10px; font-size: 13px; color: var(--text-soft); }
    .occ-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--border); border-radius: var(--radius-sm); overflow: hidden; }
    li + li { border-top: 1px solid var(--border); }
    .occ-row { display: flex; align-items: flex-start; gap: 10px; min-height: 44px; padding: 11px 12px; font-size: 13.5px; color: var(--text); cursor: pointer; }
    .occ-row--flagged { background: var(--warn-soft); }
    input { width: 18px; height: 18px; margin-top: 1px; accent-color: var(--accent); flex-shrink: 0; }
    .occ-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .occ-previous { font-size: 12.5px; color: var(--text-soft); }
    .occ-flag { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600; color: var(--warn); }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class OccurrenceList {
  readonly occurrences = model.required<SeriesOccurrence[]>();
  readonly disabled = input(false);
  readonly selectedCount = computed(() => this.occurrences().filter((row) => row.selected).length);
  readonly flaggedCount = computed(() => this.occurrences().filter((row) => row.closed || row.conflictIds.length > 0).length);

  constructor() {
    // L'aperçu remplace le formulaire : le focus y va, pour le clavier et les lecteurs d'écran.
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender(() => host.querySelector<HTMLElement>('.occ-title')?.focus());
  }

  toggle(index: number): void {
    this.occurrences.update((rows) => rows.map((row, i) => (i === index ? { ...row, selected: !row.selected } : row)));
  }

  format(iso: string): string {
    return DATE_FORMATTER.format(new Date(iso));
  }
}
