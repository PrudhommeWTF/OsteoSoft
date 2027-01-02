import { ChangeDetectionStrategy, Component, OnInit, computed, input, output, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { AntecedentGroup, NewAntecedent, antecedentDate, antecedentKey } from '../../core/antecedents';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { DateBound, DatePickerComponent } from '../date-picker/date-picker.component';

type Row = { id: string; label: string; free: boolean; checked: boolean; text: string; date: string | null; important: boolean };

const emptyRow = (id: string, label: string, free = false): Row =>
  ({ id, label, free, checked: false, text: '', date: null, important: false });

/** Fenêtre d'ajout : les antécédents se cochent par groupe, plusieurs à la fois, puis s'ajoutent d'un coup. */
@Component({
  selector: 'app-antecedent-checklist',
  imports: [NgTemplateOutlet, FormsModule, DatePickerComponent, DialogFocusDirective],
  templateUrl: './antecedent-checklist.component.html',
  styleUrl: './antecedent-checklist.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AntecedentChecklistComponent implements OnInit {
  /** Groupes et lignes du cabinet, lus à l'ouverture : la saisie en cours ne bouge plus ensuite. */
  readonly groupList = input.required<readonly AntecedentGroup[]>();
  /** Antécédents déjà sur la fiche, rappelés sous leur ligne. */
  readonly existing = input<ReadonlyArray<{ category: string; dateDisplay: string; description: string }>>([]);
  /** Types proposés pour la ligne libre. */
  readonly typeOptions = input<readonly string[]>([]);
  readonly saving = input(false);
  readonly error = input('');
  readonly add = output<NewAntecedent[]>();
  readonly closed = output<void>();

  groups: Array<{ title: string; ids: string[] }> = [];
  readonly rows = signal<Record<string, Row>>({});
  readonly freeIds = computed(() => Object.values(this.rows()).filter((row) => row.free).map((row) => row.id));
  readonly checkedRows = computed(() => Object.values(this.rows()).filter((row) => row.checked));
  private readonly submitted = signal(false);
  /** Ligne libre remplie sans type, signalée après un essai d'ajout et jusqu'à ce que le type soit écrit. */
  readonly untypedRow = computed(() => (this.submitted() ? this.checkedRows().find((row) => !row.label.trim()) : undefined));

  readonly maxDate: DateBound = (() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
  })();

  private readonly existingByKey = computed(() => {
    const byKey = new Map<string, string[]>();
    for (const item of this.existing()) {
      const key = antecedentKey(item.category);
      // Sans précision, la fiche porte « Détail non renseigné », ou le type lui-même (reprise WebOsteo).
      const detail = [key, 'detail non renseigne'].includes(antecedentKey(item.description)) ? '' : item.description;
      const text = [item.dateDisplay, detail].filter(Boolean).join(' · ') || 'sans précision';
      byKey.set(key, [...(byKey.get(key) ?? []), text]);
    }
    return byKey;
  });

  ngOnInit(): void {
    const groups = this.groupList();
    this.groups = groups.map((group, g) => ({ title: group.title, ids: group.labels.map((_, r) => `${g}-${r}`) }));
    this.rows.set(Object.fromEntries([
      ...groups.flatMap((group, g) => group.labels.map((label, r) => emptyRow(`${g}-${r}`, label))),
      emptyRow('libre-0', '', true)
    ].map((row) => [row.id, row])));
  }

  alreadyNoted(row: Row): string {
    return (this.existingByKey().get(antecedentKey(row.label)) ?? []).join(' ; ');
  }

  update(id: string, change: Partial<Row>): void {
    this.rows.update((rows) => ({ ...rows, [id]: { ...rows[id], ...change } }));
  }

  /** Écrire dans une ligne la coche ; la vider ne la décoche pas, elle peut rester sans précision. */
  type(id: string, change: Partial<Row>): void {
    this.update(id, { ...change, checked: this.rows()[id].checked || Object.values(change).some((value) => String(value).trim()) });
  }

  addFreeRow(): void {
    const id = `libre-${this.freeIds().length}`;
    this.rows.update((rows) => ({ ...rows, [id]: emptyRow(id, '', true) }));
    setTimeout(() => document.getElementById(`antecedent-type-${id}`)?.focus());
  }

  /** Entrée dans un champ ne ferme pas la fenêtre : la liste se remplit ligne après ligne. */
  onEnter(event: Event): void {
    if ((event.target as HTMLElement).matches('input')) event.preventDefault();
  }

  submit(): void {
    if (this.saving()) return;
    this.submitted.set(true);
    const untyped = this.untypedRow();
    if (untyped) {
      document.getElementById(`antecedent-type-${untyped.id}`)?.focus();
      return;
    }
    this.add.emit(this.checkedRows().map((row) => ({
      ...antecedentDate(row.date),
      category: row.label.trim(),
      description: row.text.trim(),
      important: row.important
    })));
  }

  close(): void {
    if (this.checkedRows().length && !window.confirm('Fermer sans enregistrer ?\n\nCe que vous avez saisi sera perdu.')) return;
    this.closed.emit();
  }
}
