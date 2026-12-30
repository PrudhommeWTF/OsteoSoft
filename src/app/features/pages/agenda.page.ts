import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  computed,
  effect,
  inject,
  signal
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { AgendaSettings, Appointment, DashboardEvent, LocalAgendaCalendar, OfficeOpeningHours, OfficeWeekDay, OfficeOption, Patient, Practitioner, SameNamePatient, SeriesOccurrence, SeriesRulePayload } from '../../core/api.types';
import { TopbarService } from '../../core/topbar.service';
import { DatePickerComponent } from '../../shared/date-picker/date-picker.component';
import { AutofocusDirective } from '../../core/autofocus.directive';
import { apiErrorMessage } from '../../core/system-update.service';
import { OccurrenceList } from './occurrence-list';
import { WeekCalendar } from './week-calendar';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { localDay } from '../../core/local-day';
import { loadExcelJs, sanitizeCellValue } from '../../core/xlsx-export.utils';
import { splitPatientName } from '../../core/patient-name';
import { PhoneCalendarDialog } from './phone-calendar-dialog';
import { PickedSlot, SlotSearchDialog, freeSlotLabel } from './slot-search-dialog';

/** Rang d'un mois : new Date(0, rang) redonne ce mois (année 1900 + rang / 12). */
const monthIndex = (date: Date): number => (date.getFullYear() - 1900) * 12 + date.getMonth();

@Component({
  selector: 'app-agenda-page',
  standalone: true,
  imports: [ReactiveFormsModule, WeekCalendar, DatePickerComponent, AutofocusDirective, DialogFocusDirective, PhoneCalendarDialog, SlotSearchDialog, OccurrenceList],
  templateUrl: './agenda.page.html',
  styleUrl: './agenda.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AgendaPage implements OnDestroy {
  private readonly api = inject(ApiService);
  private readonly authService = inject(AuthService);
  private readonly fb = inject(FormBuilder);
  private readonly topbarService = inject(TopbarService);

  // Baseline of the monotonic "Nouveau RDV" counter captured at page creation, so a
  // stale (already-incremented) value doesn't spuriously open the modal on every visit.
  private lastCreateAppointmentRequest = this.topbarService.openCreateAppointmentRequest();
  private readonly openCreateFromTopbarEffect = effect(() => {
    const req = this.topbarService.openCreateAppointmentRequest();
    if (req > this.lastCreateAppointmentRequest) {
      this.lastCreateAppointmentRequest = req;
      this.openCreateModal();
      const prefill = this.topbarService.consumeAppointmentPrefill();
      if (prefill) {
        this.selectCreatePatient(prefill);
      }
    }
  });

  readonly stats = signal([
    { label: 'Consultations du jour', value: '0' },
    { label: 'Nouveaux patients dans le mois', value: '0' },
    { label: 'Taux de remplissage (30 jours glissants)', value: '0%' }
  ]);

  /** Rendez-vous du jour choisi dans la fenêtre de création, quand il est hors de la période chargée. */
  readonly appointments = signal<Appointment[]>([]);
  readonly officeOptions = signal<OfficeOption[]>([]);
  readonly selectedOfficeId = signal<number | null>(this.authService.activeOfficeId());
  readonly isAllOfficesOverride = signal(false);
  readonly defaultAgendaView = signal<string>('Jour');
  readonly events = signal<DashboardEvent[]>([]);
  /**
   * Mois (année × 12 + mois) affiché, et mois autour duquel les rendez-vous sont chargés. Le mois d'avant
   * et le mois d'après sont chargés avec lui : passer au mois voisin n'affiche jamais un agenda vide.
   */
  private readonly displayedMonth = signal(monthIndex(new Date()));
  private readonly loadedMonth = signal<number | null>(null);
  readonly periodFailed = signal(false);
  readonly isPeriodMissing = computed(() => this.loadedMonth() !== null && !this.isMonthLoaded(this.displayedMonth()));
  private loadRequestId = 0;
  readonly officeOpeningHoursById = signal<Record<number, OfficeOpeningHours>>({});
  readonly agendaSettings = signal<AgendaSettings | null>(null);
  readonly visibleEvents = signal<DashboardEvent[]>([]);
  readonly localCalendars = signal<LocalAgendaCalendar[]>([]);
  readonly selectedCalendarIds = signal<number[]>([]);

  readonly selectedCalendars = computed((): LocalAgendaCalendar[] => {
    const ids = this.selectedCalendarIds();
    return this.localCalendars().filter((c) => c.id !== null && ids.includes(c.id as number));
  });

  readonly filteredEvents = computed((): DashboardEvent[] => {
    const ids = this.selectedCalendarIds();
    if (ids.length === 0) return this.events();
    return this.events().filter((e) => e.calendarId !== null && ids.includes(e.calendarId));
  });

  readonly canExportAgenda = computed(() => this.authService.hasPermission('export-agenda'));
  readonly canCreateAppointment = computed(() => this.authService.hasPermission('create-appointment'));

  /** Cabinets où « Trouver un créneau » est possible : droit de créer, et pas de prise de rendez-vous sur Doctolib. */
  readonly searchableOffices = computed(() => this.officeOptions().filter(
    (office) => !office.usesDoctolib && this.authService.hasPermissionInOffice('create-appointment', office.id)
  ));
  /** Jamais quand l'agenda affiche un cabinet qui utilise Doctolib. */
  readonly canFindSlot = computed(() => {
    const officeId = this.selectedOfficeId();
    const offices = this.searchableOffices();
    return officeId === null ? offices.length > 0 : offices.some((office) => office.id === officeId);
  });
  /** La fenêtre de création, si elle est ouverte, est masquée pendant la recherche et garde sa saisie. */
  readonly isSlotSearchOpen = signal(false);
  /** Créneau choisi dans la recherche : revérifié à la création tant que date, heure et agenda n'ont pas changé. */
  private readonly pickedSlot = signal<PickedSlot | null>(null);
  /** Créneau suivant, proposé quand celui de la recherche vient d'être pris. */
  readonly nextFreeSlot = signal<PickedSlot | null>(null);
  readonly freeSlotLabel = freeSlotLabel;

  readonly isCreateModalOpen = signal(false);
  readonly isPhoneCalendarOpen = signal(false);
  readonly isExportModalOpen = signal(false);
  readonly isExportingAgenda = signal(false);
  readonly exportAgendaError = signal('');
  readonly practitioners = signal<Practitioner[]>([]);
  readonly createPatientSearch = signal('');
  readonly createPatientResults = signal<Patient[]>([]);
  readonly isSearchingCreatePatient = signal(false);
  readonly selectedCreatePatient = signal<Pick<Patient, 'id' | 'fullName' | 'phone'> | null>(null);
  readonly isCreatingAppointment = signal(false);
  readonly createAppointmentError = signal('');
  readonly createAppointmentSuccess = signal('');

  /** Aperçu d'une série : remplace le formulaire tant qu'il est affiché. */
  readonly seriesPreview = signal<SeriesOccurrence[] | null>(null);
  readonly seriesSelectedCount = computed(() => (this.seriesPreview() ?? []).filter((row) => row.selected).length);
  readonly repeatWeekOptions = Array.from({ length: 12 }, (_, index) => index + 1);

  readonly selectedSlotDate = signal<string>('');
  readonly selectedSlotTime = signal<string>('');
  /** Fin (exclue) d'un créneau personnel étendu sur plusieurs créneaux ; vide = un seul créneau. */
  readonly selectedSlotEndTime = signal<string>('');
  readonly showManualTime = signal(false);

  /** Agendas du cabinet affiché, et celui où sera créé le rendez-vous : le premier, sauf choix contraire. */
  readonly createCalendars = computed(() => {
    const officeId = this.selectedOfficeId();
    return this.localCalendars().filter((calendar) => calendar.officeId !== null && calendar.officeId === officeId);
  });
  readonly createCalendarId = signal<number | null>(null);
  readonly createCalendar = computed(() =>
    this.createCalendars().find((calendar) => calendar.id === this.createCalendarId()) ?? this.createCalendars()[0] ?? null);

  /** Même règle que le serveur (server/lib/appointment-series.mjs) : seul l'agenda visé compte, un rendez-vous annulé ou manqué libère sa place. */
  private isSlotTaken(slotStart: Date, sessionMin: number): boolean {
    const calendarId = this.createCalendar()?.id ?? null;
    const loaded = [...this.events().map(({ start, calendarId, status }) => ({ startsAt: start, calendarId, status })), ...this.appointments()];
    return loaded.some((appt) => !!appt.startsAt
      && (calendarId === null || appt.calendarId === calendarId)
      && !['Annule', 'Annulé', 'Absent'].includes(appt.status)
      && Math.abs(new Date(appt.startsAt).getTime() - slotStart.getTime()) < sessionMin * 60_000);
  }

  readonly availableTimeSlots = computed((): Array<{ time: string; label: string; occupied: boolean }> => {
    const date = this.selectedSlotDate();
    if (!date) return [];

    const s = this.agendaSettings();
    const sessionMin = s?.defaultSessionDurationMinutes ?? s?.slotDurationMinutes ?? 30;

    // Determine open intervals for the selected date using office opening hours
    const officeId = this.selectedOfficeId();
    const openingHours = officeId != null ? this.officeOpeningHoursById()[officeId] : undefined;
    const dayKey = this.getDayOfWeek(date);

    let intervals: Array<{ start: number; end: number }>;
    if (openingHours && openingHours[dayKey]?.length) {
      intervals = openingHours[dayKey]
        .map((r) => ({ start: this.parseTimeToMinutes(r.start), end: this.parseTimeToMinutes(r.end) }))
        .filter((iv) => iv.start >= 0 && iv.end > iv.start);
    } else {
      // Fall back to agenda settings bounds
      intervals = [{ start: (s?.dayStartHour ?? 8) * 60, end: (s?.dayEndHour ?? 19) * 60 }];
    }

    const slots: Array<{ time: string; label: string; occupied: boolean }> = [];

    for (const interval of intervals) {
      // Step by session duration, starting from office opening time → aligned slots
      // Une séance qui déborderait sur la pause ou la fermeture n'est pas proposée.
      for (let m = interval.start; m + sessionMin <= interval.end; m += sessionMin) {
        const h = Math.floor(m / 60);
        const min = m % 60;
        const time = `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
        slots.push({ time, label: time, occupied: this.isSlotTaken(new Date(`${date}T${time}`), sessionMin) });
      }
    }
    return slots;
  });

  /**
   * Créneaux couverts par un créneau personnel (absence) : un par durée de séance, du début
   * jusqu'à l'heure de fin. Les rendez-vous n'ayant pas de durée propre, une absence longue
   * est une suite de créneaux personnels ; ceux déjà pris sont signalés et laissés tels quels.
   */
  readonly privateSlotRange = computed((): Array<{ time: string; occupied: boolean }> => {
    const date = this.selectedSlotDate();
    const start = this.parseTimeToMinutes(this.selectedSlotTime());
    if (!date || start < 0 || !this.selectedSlotTime()) return [];
    const s = this.agendaSettings();
    const sessionMin = s?.defaultSessionDurationMinutes ?? s?.slotDurationMinutes ?? 30;
    const end = this.selectedSlotEndTime() ? this.parseTimeToMinutes(this.selectedSlotEndTime()) : -1;
    const range: Array<{ time: string; occupied: boolean }> = [];
    // Toujours au moins le créneau de départ, même sans heure de fin (ou avec une fin incohérente).
    for (let m = start; m === start || m < end; m += sessionMin) {
      const time = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      range.push({ time, occupied: this.isSlotTaken(new Date(`${date}T${time}`), sessionMin) });
    }
    return range;
  });

  readonly privateOccupiedCount = computed((): number => this.privateSlotRange().filter((slot) => slot.occupied).length);

  /** Durée d'une séance telle que réglée pour le cabinet (les rendez-vous n'ont pas de durée propre). */
  readonly sessionDurationLabel = computed((): string => {
    const s = this.agendaSettings();
    const minutes = s?.defaultSessionDurationMinutes ?? s?.slotDurationMinutes ?? 60;
    if (minutes < 60) return `${minutes}\u00a0min`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours}\u00a0h\u00a0${String(rest).padStart(2, '0')}` : `${hours}\u00a0h`;
  });

  /** Récapitulatif en clair affiché à côté du bouton de création. */
  readonly createSummary = computed((): string => {
    const date = this.selectedSlotDate();
    const time = this.selectedSlotTime();
    if (!date || !time) return '';
    const parsed = new Date(`${date}T${time}`);
    if (Number.isNaN(parsed.getTime())) return '';
    const day = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(parsed);
    return `${day.charAt(0).toUpperCase()}${day.slice(1)} à ${time.replace(':', '\u00a0h\u00a0')}`;
  });

  private createPatientSearchDebounceId: ReturnType<typeof setTimeout> | null = null;
  private createPatientSearchRequestId = 0;
  private readonly activeOfficeSyncEffect = effect(() => {
    const activeOfficeId = this.authService.activeOfficeId();
    if (this.isAllOfficesOverride()) {
      return;
    }

    if (this.selectedOfficeId() === activeOfficeId) {
      return;
    }

    this.selectedOfficeId.set(activeOfficeId);
    this.selectedCalendarIds.set([]);
    void this.load();
  });

  readonly createPatientMode = signal<'existing' | 'new'>('existing');
  // Champ fautif du dernier essai de création : le message s'affiche sous ce champ et le focus y revient.
  readonly createErrorField = signal<string | null>(null);
  /** Fiches portant déjà le nom du nouveau patient : la personne dit si c'est la même. */
  readonly sameNamePatients = signal<SameNamePatient[]>([]);

  readonly createAppointmentForm = this.fb.nonNullable.group({
    patientId: [0],
    patientFirstName: ['', [Validators.maxLength(120)]],
    patientLastName: ['', [Validators.maxLength(120)]],
    isPrivate: [false],
    privateReason: ['', [Validators.maxLength(180)]],
    practitioner: ['', [Validators.maxLength(120)]],
    durationMinutes: [30],
    slotDate: [''],
    startsAt: ['', [Validators.required]],
    reason: ['', [Validators.maxLength(240)]],
    status: ['A confirmer' as const],
    repeat: [false],
    repeatEveryWeeks: [1],
    repeatEnd: ['count' as 'count' | 'until'],
    repeatCount: [10],
    repeatUntil: ['']
  });

  private defaultsLoaded = false;

  constructor() {
    this.createAppointmentForm.controls.slotDate.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe((v) => this.onSlotDateChange(v ?? ''));
    this.load();
  }

  reloadAppointments(): void {
    void this.load();
  }

  onReferenceDateChange(date: Date): void {
    const month = monthIndex(date);
    if (month === this.displayedMonth()) return;
    this.displayedMonth.set(month);
    void this.load();
  }

  private isMonthLoaded(month: number): boolean {
    const loaded = this.loadedMonth();
    return loaded !== null && Math.abs(month - loaded) <= 1;
  }

  async onSelectedOfficeChange(value: string): Promise<void> {
    const parsed = Number(value);
    const nextOfficeId = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
    if (nextOfficeId === null) {
      if (this.isAllOfficesOverride() && this.selectedOfficeId() === null) {
        return;
      }

      this.isAllOfficesOverride.set(true);
      this.selectedOfficeId.set(null);
      this.selectedCalendarIds.set([]);
      await this.load();
      return;
    }

    this.isAllOfficesOverride.set(false);
    if (nextOfficeId === this.selectedOfficeId() && this.authService.activeOfficeId() === nextOfficeId) {
      return;
    }

    if (this.authService.activeOfficeId() === nextOfficeId) {
      this.selectedOfficeId.set(nextOfficeId);
      this.selectedCalendarIds.set([]);
      await this.load();
      return;
    }

    this.authService.setActiveOfficeId(nextOfficeId);
  }

  private async load(): Promise<void> {
    const requestId = ++this.loadRequestId;
    this.periodFailed.set(false);
    try {
      await this.loadPeriod(requestId, this.displayedMonth());
    } catch {
      if (requestId === this.loadRequestId) this.periodFailed.set(true);
    }
  }

  private async loadPeriod(requestId: number, month: number): Promise<void> {
    if (!this.defaultsLoaded) {
      this.defaultsLoaded = true;
      const profile = await this.api.getMyUserProfile();
      this.defaultAgendaView.set(profile.defaultAgendaView || 'Jour');
    }

    const me = await this.api.me();
    const offices = Array.isArray(me.offices) ? me.offices : [];
    this.officeOptions.set(offices);

    const hasCurrentOffice = this.selectedOfficeId() === null || offices.some((office) => office.id === this.selectedOfficeId());
    if (!hasCurrentOffice) {
      const activeOfficeId = this.authService.activeOfficeId();
      const hasActiveOffice = Number.isInteger(activeOfficeId) && offices.some((office) => office.id === activeOfficeId);
      this.selectedOfficeId.set(hasActiveOffice ? activeOfficeId : (offices[0]?.id ?? null));
    }

    const officeId = this.selectedOfficeId();
    const today = localDay(new Date());
    // Marges : la grille d'un mois déborde sur les semaines voisines.
    const period = { from: localDay(new Date(0, month - 1, -6)), to: localDay(new Date(0, month + 2, 14)) };
    const [appointmentsPayload, dashboardPayload] = await Promise.all([
      this.api.getAppointments(officeId, { from: today, to: today }),
      this.api.getDashboard(officeId, period)
    ]);
    // Un autre mois ou un autre cabinet a été demandé entre-temps.
    if (requestId !== this.loadRequestId) return;

    this.loadedMonth.set(month);
    this.stats.set([
      { label: 'Consultations du jour', value: String(appointmentsPayload.stats.consultationsToday) },
      { label: 'Nouveaux patients dans le mois', value: String(appointmentsPayload.stats.newPatients) },
      { label: 'Taux de remplissage (30 jours glissants)', value: appointmentsPayload.stats.occupancyRate }
    ]);

    // Update calendar state
    this.events.set(dashboardPayload.events);
    this.officeOpeningHoursById.set(dashboardPayload.officeOpeningHoursById ?? {});
    this.visibleEvents.set(dashboardPayload.events);
    this.agendaSettings.set(dashboardPayload.agendaSettings);

    const calendars = Array.isArray(dashboardPayload.localCalendars) ? dashboardPayload.localCalendars : [];
    this.localCalendars.set(calendars);
    const availableCalendarIds = new Set(
      calendars
        .map((c) => c.id)
        .filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0)
    );

    const preservedSelection = this.selectedCalendarIds().filter((id) => availableCalendarIds.has(id));
    if (preservedSelection.length > 0) {
      this.selectedCalendarIds.set(preservedSelection);
    } else {
      this.selectedCalendarIds.set(Array.from(availableCalendarIds));
    }
    void this.loadSlotDay(this.selectedSlotDate());
  }

  onVisibleEventsChange(events: DashboardEvent[]): void {
    this.visibleEvents.set(events);
  }


  openExportModal(): void {
    this.exportAgendaError.set('');
    this.isExportModalOpen.set(true);
  }

  closeExportModal(): void {
    this.isExportModalOpen.set(false);
    this.isExportingAgenda.set(false);
    this.exportAgendaError.set('');
  }

  openCreateModal(): void {
    if (!this.canCreateAppointment()) {
      return;
    }

    this.createAppointmentError.set('');
    this.createErrorField.set(null);
    this.sameNamePatients.set([]);
    this.createAppointmentSuccess.set('');
    this.createPatientSearch.set('');
    this.createPatientResults.set([]);
    this.selectedCreatePatient.set(null);
    this.selectedSlotDate.set('');
    this.selectedSlotTime.set('');
    this.selectedSlotEndTime.set('');
    this.showManualTime.set(false);
    this.createPatientMode.set('existing');
    this.createCalendarId.set(null);
    this.pickedSlot.set(null);
    this.createAppointmentForm.reset({
      patientId: 0,
      patientFirstName: '',
      patientLastName: '',
      isPrivate: false,
      privateReason: '',
      practitioner: '',
      durationMinutes: 30,
      slotDate: '',
      startsAt: '',
      reason: '',
      status: 'A confirmer',
      repeat: false,
      repeatEveryWeeks: 1,
      repeatEnd: 'count',
      repeatCount: 10,
      repeatUntil: ''
    });
    this.seriesPreview.set(null);
    // Date du jour par défaut : le cas le plus fréquent, et les horaires libres s'affichent aussitôt.
    this.createAppointmentForm.controls.slotDate.setValue(this.todayIsoDate());
    this.isCreateModalOpen.set(true);
    void this.ensurePractitionersLoaded().then(() => this.applyDefaultPractitioner());
  }

  getInitials(fullName: string): string {
    return fullName
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('');
  }

  private todayIsoDate(): string {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  /** Présélectionne le praticien connecté (ou l'unique praticien) pour éviter une liste « — Sélectionner — ». */
  private applyDefaultPractitioner(): void {
    const control = this.createAppointmentForm.controls.practitioner;
    if (control.value) return;
    const list = this.practitioners();
    if (list.length === 0) return;
    const username = this.authService.username();
    const mine = list.find((p) => p.username === username) ?? (list.length === 1 ? list[0] : null);
    if (mine) {
      control.setValue(mine.displayName || mine.username);
    }
  }

  closeCreateModal(forceClose = false): void {
    // On ne demande que si quelque chose a vraiment été saisi ou choisi.
    const hasTypedSomething = this.createAppointmentForm.dirty
      || this.selectedCreatePatient() !== null
      || this.createPatientSearch().trim() !== '';
    if (!forceClose && hasTypedSomething && !window.confirm('Fermer sans enregistrer ?\n\nCe que vous avez saisi sera perdu.')) {
      return;
    }

    this.isCreateModalOpen.set(false);
    this.seriesPreview.set(null);
    this.createAppointmentError.set('');
    this.createErrorField.set(null);
    this.sameNamePatients.set([]);
    this.createAppointmentSuccess.set('');
    this.createPatientSearch.set('');
    this.createPatientResults.set([]);
    this.selectedCreatePatient.set(null);
    this.selectedSlotDate.set('');
    this.selectedSlotTime.set('');
    this.showManualTime.set(false);

    if (this.createPatientSearchDebounceId !== null) {
      clearTimeout(this.createPatientSearchDebounceId);
      this.createPatientSearchDebounceId = null;
    }
  }

  onCreatePatientSearchChange(value: string): void {
    const term = value.trim();
    this.createPatientSearch.set(value);
    this.selectedCreatePatient.set(null);
    this.createAppointmentForm.controls.patientId.setValue(0);

    if (this.createPatientSearchDebounceId !== null) {
      clearTimeout(this.createPatientSearchDebounceId);
      this.createPatientSearchDebounceId = null;
    }

    if (term.length < 2) {
      this.createPatientResults.set([]);
      this.isSearchingCreatePatient.set(false);
      return;
    }

    this.isSearchingCreatePatient.set(true);
    this.createPatientSearchDebounceId = setTimeout(() => {
      void this.searchCreatePatient(term);
    }, 220);
  }

  selectCreatePatient(patient: Pick<Patient, 'id' | 'fullName' | 'phone'>): void {
    this.createPatientMode.set('existing');
    this.createAppointmentError.set('');
    this.selectedCreatePatient.set(patient);
    this.createPatientResults.set([]);
    this.createPatientSearch.set(patient.fullName);
    this.createAppointmentForm.controls.patientId.setValue(patient.id);

    const { lastName, firstName } = splitPatientName(patient.fullName);
    this.createAppointmentForm.controls.patientLastName.setValue(lastName);
    this.createAppointmentForm.controls.patientFirstName.setValue(firstName);
  }

  clearSelectedCreatePatient(): void {
    this.selectedCreatePatient.set(null);
    this.createPatientSearch.set('');
    this.createPatientResults.set([]);
    this.createAppointmentForm.controls.patientId.setValue(0);
  }

  onCreatePrivateToggle(value: boolean): void {
    this.createAppointmentForm.controls.isPrivate.setValue(value);
    this.createAppointmentError.set('');
    if (value) {
      this.clearSelectedCreatePatient();
      this.createAppointmentForm.controls.patientFirstName.setValue('');
      this.createAppointmentForm.controls.patientLastName.setValue('');
    } else {
      this.createAppointmentForm.controls.privateReason.setValue('');
      this.selectedSlotEndTime.set('');
    }
  }

  sameNameLabel({ fullName, birthDate, phone }: SameNamePatient): string {
    const birth = birthDate ? new Date(`${birthDate.slice(0, 10)}T12:00:00`) : null;
    return [
      fullName,
      birth && !Number.isNaN(birth.getTime()) ? `né(e) le ${birth.toLocaleDateString('fr-FR')}` : 'date de naissance non renseignée',
      phone || 'téléphone non renseigné'
    ].join(', ');
  }

  /** C'est la même personne : le rendez-vous est pris sur sa fiche. */
  useSameNamePatient(patient: SameNamePatient): void {
    this.selectCreatePatient(patient);
    void this.createAppointment();
  }

  setCreatePatientMode(mode: 'existing' | 'new'): void {
    this.sameNamePatients.set([]);
    this.createPatientMode.set(mode);
    this.clearSelectedCreatePatient();
    this.createAppointmentForm.controls.patientFirstName.setValue('');
    this.createAppointmentForm.controls.patientLastName.setValue('');
  }

  onFreeSlotClick(slot: { date: string; time: string | null }): void {
    this.openCreateModal();
    this.createAppointmentForm.controls.slotDate.setValue(slot.date);
    if (slot.time) {
      this.selectTimeSlot(slot.time);
    }
  }

  /** Créneau choisi dans la recherche : fenêtre de création préremplie. Rien n'est créé sans validation. */
  useFreeSlot(picked: PickedSlot): void {
    this.isSlotSearchOpen.set(false);
    if (!this.isCreateModalOpen()) this.openCreateModal();
    const { slot, search } = picked;
    if (search.officeId !== this.selectedOfficeId()) void this.onSelectedOfficeChange(String(search.officeId));
    this.createCalendarId.set(slot.calendarId);
    this.createAppointmentForm.controls.slotDate.setValue(slot.date);
    this.selectTimeSlot(slot.time);
    this.selectedSlotEndTime.set('');
    this.pickedSlot.set(picked);
  }

  /** Le créneau suivant remplace celui qui vient d'être pris ; le bouton disparaît, le focus va sur l'heure. */
  useNextFreeSlot(picked: PickedSlot): void {
    this.useFreeSlot(picked);
    setTimeout(() => document.getElementById('create-slot-time')?.focus(), 0);
  }

  /** Créneau pris entre la recherche et la validation : prévient et cherche le suivant, avec les mêmes filtres. */
  private async proposeNextSlot({ slot, search }: PickedSlot): Promise<void> {
    void this.load();
    const taken = 'Ce créneau vient d\'être pris. Rien n\'a été créé, votre saisie est conservée.';
    try {
      const { slots } = await this.api.findFreeSlots({ ...search, notBefore: slot.startsAt, limit: 1 });
      this.nextFreeSlot.set(slots[0] ? { slot: slots[0], search } : null);
      this.createAppointmentError.set(slots[0] ? taken : `${taken} Aucun autre créneau libre avec ces filtres.`);
    } catch {
      this.createAppointmentError.set(taken);
    }
  }

  /** Plage balayée dans la grille (semaine, 3 jours) : fenêtre ouverte sur un créneau personnel prérempli. */
  onSlotRangeSelect(range: { date: string; startTime: string; endTime: string }): void {
    this.openCreateModal();
    if (!this.isCreateModalOpen()) return;
    this.createAppointmentForm.controls.slotDate.setValue(range.date);
    this.onCreatePrivateToggle(true);
    this.selectTimeSlot(range.startTime);
    this.selectedSlotEndTime.set(range.endTime);
  }

  /** Jour hors de la période chargée : ses rendez-vous sont demandés, pour ne pas proposer une heure déjà prise. */
  private async loadSlotDay(date: string): Promise<void> {
    this.appointments.set([]);
    if (!date || this.isMonthLoaded(monthIndex(new Date(`${date}T00:00`)))) return;
    try {
      const { appointments } = await this.api.getAppointments(this.selectedOfficeId(), { from: date, to: date });
      if (this.selectedSlotDate() === date) this.appointments.set(appointments);
    } catch {
      if (this.selectedSlotDate() === date) this.createAppointmentError.set('Les horaires déjà pris ce jour-là n\'ont pas pu être vérifiés. Choisissez à nouveau la date.');
    }
  }

  onSlotDateChange(date: string): void {
    this.selectedSlotDate.set(date);
    void this.loadSlotDay(date);
    this.selectedSlotTime.set('');
    this.nextFreeSlot.set(null);
    this.createAppointmentForm.controls.startsAt.setValue(date ? `${date}T00:00` : '');
  }

  selectTimeSlot(time: string): void {
    this.selectedSlotTime.set(time);
    this.nextFreeSlot.set(null);
    this.createAppointmentError.set('');
    const date = this.selectedSlotDate();
    if (date && time) {
      this.createAppointmentForm.controls.startsAt.setValue(`${date}T${time}`);
    }
  }

  async onCreateOfficeChange(value: string): Promise<void> {
    this.createCalendarId.set(null);
    await this.onSelectedOfficeChange(value);
  }

  private async ensurePractitionersLoaded(): Promise<void> {
    if (this.practitioners().length > 0) {
      return;
    }

    try {
      const practitioners = await this.api.getPractitioners();
      this.practitioners.set(practitioners);
    } catch {
      this.practitioners.set([]);
    } finally {
      // no-op
    }
  }

  private async searchCreatePatient(term: string): Promise<void> {
    const requestId = ++this.createPatientSearchRequestId;

    try {
      const patients = await this.api.getPatients(term);
      if (requestId !== this.createPatientSearchRequestId) {
        return;
      }

      this.createPatientResults.set(patients.slice(0, 8));
    } catch {
      if (requestId === this.createPatientSearchRequestId) {
        this.createPatientResults.set([]);
      }
    } finally {
      if (requestId === this.createPatientSearchRequestId) {
        this.isSearchingCreatePatient.set(false);
      }
    }
  }

  /** Marque le champ fautif (message affiché dessous) et y place le curseur. */
  private focusCreateField(fieldId: string): void {
    this.createErrorField.set(fieldId);
    setTimeout(() => {
      const host = document.getElementById(fieldId);
      // Le sélecteur de date est un composant : le focus va sur son bouton d'ouverture.
      const target = host?.matches('input, select, textarea, button')
        ? host
        : host?.querySelector<HTMLElement>('button, input');
      target?.focus();
    }, 0);
  }

  async createAppointment(createDespiteSameName = false): Promise<void> {
    if (!this.canCreateAppointment()) {
      this.createAppointmentError.set('Votre compte n\'a pas le droit de créer un rendez-vous.');
      return;
    }

    if (this.isCreatingAppointment()) {
      return;
    }

    const raw = this.createAppointmentForm.getRawValue();
    const isPrivate = Boolean(raw.isPrivate);
    this.createErrorField.set(null);
    this.nextFreeSlot.set(null);
    this.sameNamePatients.set([]);

    // Un message par oubli, dans l'ordre de la fenêtre : on dit quoi compléter, pas « formulaire invalide ».
    if (isPrivate) {
      if (!raw.privateReason.trim()) {
        this.createAppointmentError.set('Donnez un intitulé au créneau (congé, réunion, déjeuner…).');
        this.focusCreateField('create-private-reason');
        return;
      }
    } else {
      const hasSelectedPatient = Number.isInteger(Number(raw.patientId)) && Number(raw.patientId) > 0;
      if (!hasSelectedPatient) {
        if (this.createPatientMode() === 'existing') {
          this.createAppointmentError.set('Choisissez le patient dans la liste, ou cliquez sur « C\'est un nouveau patient ».');
          this.focusCreateField('create-patient-search');
          return;
        }
        if (!raw.patientLastName.trim() || !raw.patientFirstName.trim()) {
          this.createAppointmentError.set('Indiquez le nom et le prénom du nouveau patient.');
          this.focusCreateField(raw.patientLastName.trim() ? 'create-patient-firstname' : 'create-patient-lastname');
          return;
        }
      }
    }

    if (!this.selectedSlotDate()) {
      this.createAppointmentError.set('Choisissez la date du rendez-vous.');
      this.focusCreateField('create-slot-date');
      return;
    }
    if (!this.selectedSlotTime()) {
      this.createAppointmentError.set('Choisissez l\'heure du rendez-vous.');
      this.focusCreateField('create-slot-time');
      return;
    }
    if (!this.createAppointmentForm.valid) {
      this.createAppointmentError.set('Un champ est trop long ou mal rempli. Vérifiez votre saisie.');
      return;
    }

    if (raw.repeat && raw.repeatEnd === 'until' && !raw.repeatUntil) {
      this.createAppointmentError.set('Choisissez la date de fin de la répétition.');
      this.focusCreateField('create-repeat-until');
      return;
    }
    if (raw.repeat && raw.repeatEnd === 'count' && !(Number.isInteger(raw.repeatCount) && raw.repeatCount >= 2 && raw.repeatCount <= 52)) {
      this.createAppointmentError.set('Indiquez un nombre de fois entre 2 et 52.');
      this.focusCreateField('create-repeat-count');
      return;
    }

    this.isCreatingAppointment.set(true);
    this.createAppointmentError.set('');
    this.createAppointmentSuccess.set('');

    const activeOfficeId = this.selectedOfficeId();
    const lastPicked = this.pickedSlot();
    const picked = lastPicked && lastPicked.search.officeId === activeOfficeId && lastPicked.slot.calendarId === this.createCalendarId()
      && lastPicked.slot.date === this.selectedSlotDate() && lastPicked.slot.time === this.selectedSlotTime() ? lastPicked : null;
    try {
      const common = {
        patientId: Number(raw.patientId) > 0 ? Number(raw.patientId) : null,
        patientFirstName: raw.patientFirstName.trim(),
        patientLastName: raw.patientLastName.trim(),
        isPrivate,
        privateReason: raw.privateReason.trim(),
        practitioner: raw.practitioner.trim(),
        durationMinutes: Number(raw.durationMinutes) || 30,
        reason: raw.reason,
        status: raw.status || 'A confirmer' as const,
        localCalendarId: picked?.slot.calendarId ?? this.createCalendar()?.id ?? null,
        officeId: activeOfficeId,
        ...(createDespiteSameName && { createDespiteSameName })
      };
      if (raw.repeat) {
        const times = isPrivate ? this.privateSlotRange().map((slot) => slot.time) : [this.selectedSlotTime()];
        await this.previewOrCreateSeries({
          ...common,
          starts: times.map((time) => new Date(`${this.selectedSlotDate()}T${time}`).toISOString()),
          everyWeeks: Number(raw.repeatEveryWeeks),
          count: raw.repeatEnd === 'count' ? raw.repeatCount : null,
          until: raw.repeatEnd === 'until' ? raw.repeatUntil : null
        });
        return;
      }
      // Créneau personnel étendu : un créneau par séance sur la plage, hors horaires déjà pris.
      const startsAtList = isPrivate
        ? this.privateSlotRange().filter((slot) => !slot.occupied).map((slot) => `${this.selectedSlotDate()}T${slot.time}`)
        : [raw.startsAt];
      if (startsAtList.length === 0) {
        this.createAppointmentError.set('Tous les horaires de cette plage sont déjà pris.');
        this.isCreatingAppointment.set(false);
        return;
      }
      if (startsAtList.length > 1) {
        await this.api.createAbsence({
          privateReason: common.privateReason,
          practitioner: common.practitioner,
          reason: common.reason,
          localCalendarId: common.localCalendarId,
          officeId: common.officeId,
          starts: startsAtList.map((startsAt) => new Date(startsAt).toISOString())
        });
      } else if (picked) {
        await this.api.createAppointment({ ...common, startsAt: picked.slot.startsAt, onlyIfFree: true });
      } else {
        const [startsAt] = startsAtList;
        await this.api.createAppointment({ ...common, startsAt: startsAt ? new Date(startsAt).toISOString() : startsAt });
      }

      this.finishCreation(
        startsAtList.length > 1 ? `${startsAtList.length} créneaux personnels créés.` : 'Rendez-vous créé avec succès.'
      );
    } catch (error) {
      if (picked && error instanceof HttpErrorResponse && error.error?.code === 'SLOT_TAKEN') {
        await this.proposeNextSlot(picked);
        this.isCreatingAppointment.set(false);
        return;
      }
      if (this.askAboutSameName(error)) return;
      this.createAppointmentError.set('Le rendez-vous n\'a pas pu être enregistré. Vérifiez que l\'horaire est libre, puis réessayez.');
      this.isCreatingAppointment.set(false);
    }
  }

  /** Une fiche porte déjà ce nom : rien n'est créé, la fenêtre demande si c'est la même personne. */
  private askAboutSameName(error: unknown): boolean {
    if (!(error instanceof HttpErrorResponse) || error.error?.code !== 'SAME_NAME_PATIENT') return false;
    this.sameNamePatients.set(error.error.patients);
    this.createAppointmentError.set('Une fiche existe déjà à ce nom. Est-ce la même personne ? Rien n\'est encore créé.');
    this.isCreatingAppointment.set(false);
    return true;
  }

  /** Premier envoi : aperçu des dates. Deuxième, depuis l'aperçu : création des dates cochées, toutes ou aucune. */
  private async previewOrCreateSeries(payload: SeriesRulePayload): Promise<void> {
    const preview = this.seriesPreview();
    try {
      if (preview === null) {
        this.seriesPreview.set(await this.api.previewAppointmentSeries(payload));
        this.isCreatingAppointment.set(false);
        return;
      }
      const created = await this.api.createAppointmentSeries(payload, preview.filter((row) => row.selected));
      this.finishCreation(created > 1 ? `${created} rendez-vous créés.` : 'Rendez-vous créé avec succès.');
    } catch (error) {
      if (this.askAboutSameName(error)) return;
      if (error instanceof HttpErrorResponse && error.error?.code === 'SERIES_CHANGED') {
        this.seriesPreview.set(error.error.occurrences);
      }
      this.createAppointmentError.set(apiErrorMessage(error, 'La série n\'a pas pu être enregistrée. Rien n\'a été créé.'));
      this.isCreatingAppointment.set(false);
    }
  }

  /** Retour de l'aperçu au formulaire, saisie conservée. */
  editSeries(): void {
    this.seriesPreview.set(null);
    this.createAppointmentError.set('');
    setTimeout(() => document.getElementById('create-repeat')?.focus(), 0);
  }

  private finishCreation(message: string): void {
    this.createAppointmentSuccess.set(message);
    setTimeout(() => {
      this.isCreatingAppointment.set(false);
      this.closeCreateModal(true);
      void this.load();
    }, 800);
  }

  async exportAgenda(format: 'json' | 'excel'): Promise<void> {
    if (this.isExportingAgenda()) {
      return;
    }

    this.isExportingAgenda.set(true);
    this.exportAgendaError.set('');

    try {
      const rows = [...this.visibleEvents()].sort((a, b) => a.start.localeCompare(b.start));
      const exportedAt = new Date().toISOString();
      const selectedOffice = this.officeOptions().find((office) => office.id === this.selectedOfficeId()) ?? null;
      const fileDate = exportedAt.slice(0, 10);

      if (format === 'json') {
        const payload = {
          meta: {
            kind: 'agenda-export',
            exportedAt,
            officeId: selectedOffice?.id ?? null,
            officeName: selectedOffice?.name ?? null,
            count: rows.length
          },
          appointments: rows.map((event) => ({
            id: event.id,
            start: event.start,
            patient: event.patient,
            reason: event.reason,
            status: event.status,
            consultationType: event.consultationType,
            consultationTitle: event.consultationTitle,
            consultationPractitioner: event.consultationPractitioner,
            patientSex: event.patientSex,
            patientMobilePhone: event.patientMobilePhone,
            patientLandlinePhone: event.patientLandlinePhone,
            patientRemarks: event.patientRemarks,
            calendarId: event.calendarId,
            calendarColor: event.calendarColor,
            practitionerColor: event.practitionerColor
          }))
        };

        const fileName = `agenda-export-${fileDate}.json`;
        this.downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' }), fileName);
      } else {
        const ExcelJS = await loadExcelJs();
        const sheetRows = rows.map((event) => ({
          date: new Intl.DateTimeFormat('fr-FR', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
          }).format(new Date(event.start)),
          patient: sanitizeCellValue(event.patient),
          motif: sanitizeCellValue(event.reason),
          statut: sanitizeCellValue(event.status),
          typeConsultation: sanitizeCellValue(event.consultationType),
          titreConsultation: sanitizeCellValue(event.consultationTitle),
          praticien: sanitizeCellValue(event.consultationPractitioner),
          sexe: sanitizeCellValue(event.patientSex),
          telPortable: sanitizeCellValue(event.patientMobilePhone),
          telFixe: sanitizeCellValue(event.patientLandlinePhone),
          remarques: sanitizeCellValue(event.patientRemarks)
        }));

        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Agenda');
        if (sheetRows.length > 0) {
          worksheet.addRow(Object.keys(sheetRows[0]));
          sheetRows.forEach((row) => worksheet.addRow(Object.values(row)));
        }

        const buffer = await workbook.xlsx.writeBuffer();
        const fileName = `agenda-export-${fileDate}.xlsx`;
        this.downloadBlob(
          new Blob([buffer], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          }),
          fileName
        );
      }

      this.closeExportModal();
    } catch {
      this.exportAgendaError.set('Impossible d\'exporter les données de l\'agenda.');
    } finally {
      this.isExportingAgenda.set(false);
    }
  }

  ngOnDestroy(): void {
    if (this.createPatientSearchDebounceId !== null) {
      clearTimeout(this.createPatientSearchDebounceId);
      this.createPatientSearchDebounceId = null;
    }
    this.activeOfficeSyncEffect.destroy();
    this.openCreateFromTopbarEffect.destroy();
  }

  private downloadBlob(blob: Blob, fileName: string): void {
    const url = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.URL.revokeObjectURL(url);
  }

  private getDayOfWeek(dateStr: string): OfficeWeekDay {
    const days: OfficeWeekDay[] = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const d = new Date(`${dateStr}T00:00:00`);
    return days[d.getDay()];
  }

  private parseTimeToMinutes(timeStr: string): number {
    const [h, m] = timeStr.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) return -1;
    return h * 60 + m;
  }
}
