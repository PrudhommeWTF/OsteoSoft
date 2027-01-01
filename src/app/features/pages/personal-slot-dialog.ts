import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { ApiService } from '../../core/api.service';
import { AbsencePreview, DashboardEvent, PersonalAbsence, PersonalSlotScope } from '../../core/api.types';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { apiErrorMessage } from '../../core/system-update.service';
import { DatePickerComponent } from '../../shared/date-picker/date-picker.component';

const LONG_DATE = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const pad = (value: number): string => String(value).padStart(2, '0');
const dateOf = (iso: string): string => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const timeOf = (iso: string): string => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** Créneau personnel : le modifier avec toute son absence, ou le supprimer pour de bon. */
@Component({
  selector: 'app-personal-slot-dialog',
  standalone: true,
  imports: [FormsModule, DialogFocusDirective, DatePickerComponent],
  templateUrl: './personal-slot-dialog.html',
  styleUrl: './week-calendar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PersonalSlotDialog implements OnInit {
  private readonly api = inject(ApiService);

  readonly event = input.required<DashboardEvent>();
  readonly mode = input.required<'edit' | 'delete'>();
  readonly closed = output<void>();
  readonly saved = output<void>();

  /** Ce que le serveur connaît de l'absence ; null pendant la lecture. */
  readonly absence = signal<PersonalAbsence | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');

  readonly timeOf = timeOf;
  readonly dayLabel = (iso: string): string => LONG_DATE.format(new Date(iso));

  // --- Modifier ---
  readonly label = signal('');
  readonly date = signal('');
  readonly start = signal('');
  readonly end = signal('');
  readonly preview = signal<AbsencePreview | null>(null);
  private previewTimer: ReturnType<typeof setTimeout> | null = null;
  private previewRequest = 0;

  /** Plage saisie, ou null si elle est incomplète. Une fin à 00:00 est celle de la journée. */
  private readonly range = computed(() => {
    if (!this.date() || !this.start()) return null;
    const startsAt = new Date(`${this.date()}T${this.start()}`);
    if (Number.isNaN(startsAt.getTime())) return null;
    if (!this.end()) return { startsAt: startsAt.toISOString(), endsAt: null };
    const endsAt = new Date(`${this.date()}T${this.end()}`);
    if (this.end() === '00:00') endsAt.setDate(endsAt.getDate() + 1);
    return { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() };
  });
  readonly conflictTimes = computed(() => (this.preview()?.conflicts ?? []).map((conflict) => timeOf(conflict.startsAt)).join(', '));

  // --- Supprimer ---
  readonly scope = signal<PersonalSlotScope>('one');
  /** Créneaux que la suppression toucherait ; null tant que la série n'est pas lue. */
  readonly targetIds = signal<number[] | null>(null);
  readonly kept = signal(0);
  readonly scopeOptions = computed(() => {
    const absence = this.absence();
    const options: Array<{ value: PersonalSlotScope; label: string }> = [{ value: 'one', label: `Ce créneau, à ${timeOf(this.event().start)}` }];
    if (absence && absence.ids.length > 1) {
      options.push({
        value: 'absence',
        label: `Toute l'absence${this.event().isRecurring ? ' de ce jour' : ''}, de ${timeOf(absence.startsAt)} à ${timeOf(absence.endsAt)} (${absence.ids.length} créneaux)`
      });
    }
    if (this.event().isRecurring) {
      options.push({ value: 'following', label: 'Celui-ci et les suivants de la répétition' }, { value: 'upcoming', label: 'Toute la répétition à venir' });
    }
    return options;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => { if (this.previewTimer) clearTimeout(this.previewTimer); });
  }

  async ngOnInit(): Promise<void> {
    this.targetIds.set([this.event().id]);
    try {
      const absence = await this.api.getPersonalAbsence(this.event().id);
      this.label.set(absence.label);
      this.date.set(dateOf(absence.startsAt));
      this.start.set(timeOf(absence.startsAt));
      this.end.set(timeOf(absence.endsAt));
      this.absence.set(absence);
      if (this.mode() === 'edit') await this.loadPreview();
    } catch (error) {
      this.error.set(apiErrorMessage(error, 'Impossible de lire ce créneau. Fermez cette fenêtre et réessayez.'));
    }
  }

  close(): void {
    if (this.busy()) return;
    if (this.isDirty() && !window.confirm('Fermer sans enregistrer ?\n\nCe que vous avez saisi sera perdu.')) return;
    this.closed.emit();
  }

  private isDirty(): boolean {
    const absence = this.absence();
    return this.mode() === 'edit' && absence !== null && (this.label() !== absence.label || this.date() !== dateOf(absence.startsAt)
      || this.start() !== timeOf(absence.startsAt) || this.end() !== timeOf(absence.endsAt));
  }

  changeRange(field: 'date' | 'start' | 'end', value: string | null): void {
    this[field].set(value ?? '');
    this.error.set('');
    this.preview.set(null);
    this.previewRequest += 1;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = setTimeout(() => void this.loadPreview(), 250);
  }

  /** Nombre de créneaux et horaires déjà pris, montrés avant l'enregistrement. */
  private async loadPreview(): Promise<void> {
    const request = ++this.previewRequest;
    const range = this.range();
    if (!range) return;
    try {
      const preview = await this.api.previewPersonalAbsence(this.event().id, range);
      if (request === this.previewRequest) this.preview.set(preview);
    } catch (error) {
      if (request === this.previewRequest) this.error.set(apiErrorMessage(error, 'Les horaires n\'ont pas pu être vérifiés. Réessayez.'));
    }
  }

  async save(): Promise<void> {
    const range = this.range();
    const preview = this.preview();
    if (this.busy()) return;
    if (!this.label().trim()) {
      this.error.set('Donnez un intitulé au créneau (congé, réunion, déjeuner…).');
      return;
    }
    if (!range) {
      this.error.set('Choisissez la date et l\'heure de début.');
      return;
    }
    if (!preview || preview.count === 0) return;
    await this.run(async () => {
      await this.api.updatePersonalAbsence(this.event().id, {
        ...range, label: this.label().trim(), ids: preview.ids, conflictIds: preview.conflicts.map((conflict) => conflict.id)
      });
    }, 'Le créneau n\'a pas pu être modifié. Rien n\'a été enregistré.');
  }

  async setScope(scope: PersonalSlotScope): Promise<void> {
    this.scope.set(scope);
    this.error.set('');
    this.kept.set(0);
    if (scope === 'one' || scope === 'absence') {
      this.targetIds.set(scope === 'one' ? [this.event().id] : this.absence()?.ids ?? null);
      return;
    }
    this.targetIds.set(null);
    try {
      const { ids, kept } = await this.api.previewSeriesCancel(this.event().id, scope);
      if (this.scope() !== scope) return;
      this.targetIds.set(ids);
      this.kept.set(kept);
    } catch (error) {
      if (this.scope() === scope) this.error.set(apiErrorMessage(error, 'Impossible de lire la répétition.'));
    }
  }

  async remove(): Promise<void> {
    const ids = this.targetIds();
    if (this.busy() || !ids?.length) return;
    await this.run(() => this.api.deletePersonalSlots(this.event().id, this.scope(), ids), 'Le créneau n\'a pas pu être supprimé.');
  }

  private async run(action: () => Promise<void>, fallback: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await action();
      this.saved.emit();
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.error?.code === 'ABSENCE_CHANGED') await this.refresh();
      this.error.set(apiErrorMessage(error, fallback));
    } finally {
      this.busy.set(false);
    }
  }

  /** L'agenda a changé pendant la saisie : l'état à jour est montré, la saisie est gardée. */
  private async refresh(): Promise<void> {
    if (this.mode() === 'edit') {
      this.preview.set(null);
      await this.loadPreview();
      return;
    }
    this.absence.set(await this.api.getPersonalAbsence(this.event().id).catch(() => this.absence()));
    await this.setScope(this.scope());
  }
}
