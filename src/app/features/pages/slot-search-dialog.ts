import { ChangeDetectionStrategy, Component, ElementRef, Injector, OnInit, afterNextRender, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { ApiService } from '../../core/api.service';
import { FreeSlot, FreeSlotSearch, FreeSlotsResult, OfficeOption } from '../../core/api.types';
import { AuthService } from '../../core/auth.service';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { apiErrorMessage } from '../../core/system-update.service';
import { DateBound, DatePickerComponent } from '../../shared/date-picker/date-picker.component';

/** Créneau choisi, avec la recherche qui l'a trouvé (pour proposer le suivant s'il est pris entre-temps). */
export type PickedSlot = { slot: FreeSlot; search: FreeSlotSearch };

const PAGE = 5;
/** Même plafond que le serveur. */
const MAX_SLOTS = 200;
const LONG_DATE = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/** « Lundi 4 janvier 2027 à 9 h 00 » : date et heure du cabinet, telles que le serveur les donne. */
export function freeSlotLabel(slot: FreeSlot): string {
  const day = LONG_DATE.format(new Date(`${slot.date}T00:00`));
  return `${day.charAt(0).toUpperCase()}${day.slice(1)} à ${slot.time.replace(':', '\u00a0h\u00a0')}`;
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** « Trouver un créneau » : les prochains créneaux libres d'un cabinet. Ne crée rien. */
@Component({
  selector: 'app-slot-search-dialog',
  standalone: true,
  imports: [FormsModule, RouterLink, DialogFocusDirective, DatePickerComponent],
  templateUrl: './slot-search-dialog.html',
  styleUrl: './agenda.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SlotSearchDialog implements OnInit {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  /** Cabinets proposés : ceux qui n'utilisent pas Doctolib. */
  readonly offices = input.required<OfficeOption[]>();
  readonly initialOfficeId = input<number | null>(null);
  readonly picked = output<PickedSlot>();
  readonly closed = output<void>();

  readonly weekDays = [
    { value: 1, label: 'Lundi' }, { value: 2, label: 'Mardi' }, { value: 3, label: 'Mercredi' }, { value: 4, label: 'Jeudi' },
    { value: 5, label: 'Vendredi' }, { value: 6, label: 'Samedi' }, { value: 7, label: 'Dimanche' }
  ];
  readonly slotLabel = freeSlotLabel;
  readonly maxSlots = MAX_SLOTS;
  private readonly today = todayIso();
  readonly minDate: DateBound = { year: Number(this.today.slice(0, 4)), month: Number(this.today.slice(5, 7)), day: Number(this.today.slice(8)) };

  readonly officeId = signal(0);
  readonly from = signal(this.today);
  readonly calendars = signal<FreeSlotSearch['calendars']>('mine');
  readonly days = signal<number[]>([]);
  readonly moment = signal<FreeSlotSearch['moment']>('');

  readonly result = signal<(FreeSlotsResult & { search: FreeSlotSearch }) | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  private requestId = 0;

  readonly hasFilters = computed(() =>
    this.from() !== this.today || this.calendars() !== 'mine' || this.days().length > 0 || this.moment() !== '');
  readonly untilLabel = computed(() => {
    const until = this.result()?.until;
    return until ? LONG_DATE.format(new Date(`${until}T00:00`)) : '';
  });
  /** Lien vers les horaires d'ouverture, si la personne peut les régler. */
  readonly settingsLink = computed(() => {
    if (!this.auth.hasPermissionInOffice('update-office-settings', this.officeId())) return null;
    return this.auth.role() === 'admin' || this.auth.isSuperAdmin() ? '/parametres' : '/administration-cabinet';
  });

  ngOnInit(): void {
    const offices = this.offices();
    this.officeId.set((offices.find((office) => office.id === this.initialOfficeId()) ?? offices[0]).id);
    void this.search();
  }

  changeOffice(officeId: number): void {
    this.officeId.set(officeId);
    this.calendars.set('mine');
    this.result.set(null);
    void this.search();
  }

  changeFrom(date: string | null): void {
    this.from.set(date || this.today);
    void this.search();
  }

  toggleDay(day: number): void {
    this.days.update((days) => (days.includes(day) ? days.filter((value) => value !== day) : [...days, day].sort()));
    void this.search();
  }

  clearFilters(): void {
    this.from.set(this.today);
    this.calendars.set('mine');
    this.days.set([]);
    this.moment.set('');
    // Le bouton cliqué disparaît : le focus reste dans la fenêtre.
    this.host.nativeElement.querySelector<HTMLElement>('#slot-search-results')?.focus();
    void this.search();
  }

  async showMore(): Promise<void> {
    const shown = this.result()?.slots.length ?? 0;
    await this.search(Math.min(shown + PAGE, MAX_SLOTS));
    afterNextRender(() => this.host.nativeElement.querySelectorAll<HTMLElement>('.ag-free-slot')[shown]?.focus(), { injector: this.injector });
  }

  calendarName(calendarId: number): string {
    return this.result()?.calendars.find((calendar) => calendar.id === calendarId)?.name ?? '';
  }

  pick(slot: FreeSlot): void {
    const result = this.result();
    if (result) this.picked.emit({ slot, search: result.search });
  }

  async search(limit = PAGE): Promise<void> {
    const requestId = ++this.requestId;
    const search: FreeSlotSearch = {
      officeId: this.officeId(), from: this.from(), calendars: this.calendars(), days: this.days(), moment: this.moment(), limit
    };
    this.busy.set(true);
    this.error.set('');
    try {
      const result = await this.api.findFreeSlots(search);
      // Un filtre changé pendant l'attente : seule la dernière recherche compte.
      if (requestId === this.requestId) this.result.set({ ...result, search });
    } catch (error) {
      if (requestId !== this.requestId) return;
      this.result.set(null);
      this.error.set(apiErrorMessage(error, 'La recherche n\'a pas abouti. Réessayez.'));
    } finally {
      if (requestId === this.requestId) this.busy.set(false);
    }
  }
}
