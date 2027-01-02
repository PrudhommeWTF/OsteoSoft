import { ChangeDetectionStrategy, Component, computed, model, signal } from '@angular/core';

import { ANTECEDENT_GROUPS, AntecedentGroup } from '../../core/antecedents';
import { BsTooltipDirective } from '../../core/bs-tooltip.directive';

const moved = <T>(items: readonly T[], from: number, to: number): T[] => {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

/** Paramètres du cabinet : groupes et lignes de la fenêtre « Ajouter des antécédents ». */
@Component({
  selector: 'app-antecedent-groups-field',
  imports: [BsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './antecedent-groups-field.component.html',
  styles: `
    .handle { flex-shrink: 0; padding: .15rem .3rem; border: 0; border-radius: .25rem; background: transparent; cursor: grab; }
  `
})
export class AntecedentGroupsFieldComponent {
  readonly groups = model.required<readonly AntecedentGroup[]>();
  readonly isOriginal = computed(() => JSON.stringify(this.groups()) === JSON.stringify(ANTECEDENT_GROUPS));
  /** Lu par les lecteurs d'écran après un déplacement. */
  readonly announcement = signal('');
  private dragged: { group: number; line: number } | null = null;

  rename(g: number, title: string): void {
    this.change(g, { title });
  }

  addGroup(): void {
    this.groups.update((groups) => [...groups, { title: '', labels: [''] }]);
    this.focus(`antecedent-groupe-${this.groups().length - 1}`);
  }

  removeGroup(g: number): void {
    const { title, labels } = this.groups()[g];
    const count = labels.filter((label) => label.trim()).length;
    if (count && !globalThis.confirm(
      `Supprimer le groupe « ${title || 'sans nom'} » et ${count > 1 ? `ses ${count} lignes` : 'sa ligne'}\u00a0?\n\nLes antécédents déjà saisis chez vos patients ne sont pas modifiés.`
    )) return;
    this.groups.update((groups) => groups.filter((_, index) => index !== g));
  }

  moveGroup(g: number, step: -1 | 1): void {
    const to = g + step;
    if (!this.groups()[to]) return;
    this.groups.update((groups) => moved(groups, g, to));
    this.announcement.set(`Groupe déplacé\u00a0: position ${to + 1} sur ${this.groups().length}.`);
    // Au bout de la liste, le bouton utilisé se désactive : le curseur passe à l'autre.
    const atEnd = !this.groups()[to + step];
    this.focus(`antecedent-groupe-${to}-${(step < 0) === atEnd ? 'apres' : 'avant'}`);
  }

  renameLine(g: number, l: number, label: string): void {
    this.change(g, { labels: this.groups()[g].labels.map((current, index) => (index === l ? label : current)) });
  }

  addLine(g: number): void {
    this.change(g, { labels: [...this.groups()[g].labels, ''] });
    this.focus(`antecedent-ligne-${g}-${this.groups()[g].labels.length - 1}`);
  }

  removeLine(g: number, l: number): void {
    this.change(g, { labels: this.groups()[g].labels.filter((_, index) => index !== l) });
  }

  moveLine(event: Event, g: number, l: number, step: -1 | 1): void {
    event.preventDefault();
    const { labels } = this.groups()[g];
    if (labels[l + step] === undefined) return;
    this.change(g, { labels: moved(labels, l, l + step) });
    this.announcement.set(`Ligne déplacée\u00a0: position ${l + step + 1} sur ${labels.length}.`);
    this.focus(`antecedent-poignee-${g}-${l + step}`);
  }

  startDrag(event: DragEvent, group: number, line: number): void {
    this.dragged = { group, line };
    event.dataTransfer?.setData('text/plain', this.groups()[group].labels[line]);
  }

  /** Ligne déposée sur une autre : elle prend sa place, dans ce groupe ou dans un autre. */
  drop(event: DragEvent, g: number, l: number): void {
    if (!this.dragged) return;
    event.preventDefault();
    event.stopPropagation();
    const from = this.dragged;
    this.dragged = null;
    const label = this.groups()[from.group].labels[from.line];
    this.groups.update((groups) => groups.map((group, index) => {
      const labels = [...group.labels];
      if (index === from.group) labels.splice(from.line, 1);
      if (index === g) labels.splice(l, 0, label);
      return { ...group, labels };
    }));
  }

  allowDrop(event: DragEvent): void {
    if (this.dragged) event.preventDefault();
  }

  endDrag(): void {
    this.dragged = null;
  }

  restoreOriginal(): void {
    if (globalThis.confirm('Revenir à la liste d\'origine\u00a0?\n\nLes groupes et les lignes de ce cabinet seront remplacés une fois le réglage enregistré. Les antécédents déjà saisis chez vos patients ne sont pas modifiés.')) {
      this.groups.set(ANTECEDENT_GROUPS);
    }
  }

  private change(g: number, change: Partial<AntecedentGroup>): void {
    this.groups.update((groups) => groups.map((group, index) => (index === g ? { ...group, ...change } : group)));
  }

  private focus(id: string): void {
    setTimeout(() => document.getElementById(id)?.focus());
  }
}
