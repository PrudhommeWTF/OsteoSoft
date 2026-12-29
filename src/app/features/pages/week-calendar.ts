import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, HostListener, computed, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

import { ApiService } from '../../core/api.service';
import { BsTooltipDirective } from '../../core/bs-tooltip.directive';
import { DatePickerComponent } from '../../shared/date-picker/date-picker.component';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { AgendaSettings, Attendance, CancelAppointmentPayload, DashboardEvent, LocalAgendaCalendar, OfficeOpeningHours, OfficeWeekDay, Practitioner, RescheduleAppointmentPayload, SeriesGroupScope, SeriesOccurrence } from '../../core/api.types';
import { ATTENDANCE_OPTIONS, appointmentStatusLabel, attendanceMark, attendanceOf } from '../../core/appointment-status';
import { AuthService } from '../../core/auth.service';
import { patientInitials } from '../../core/patient-name';
import { apiErrorMessage } from '../../core/system-update.service';
import { OccurrenceList } from './occurrence-list';

type ConsultationConflictCandidate = {
  id: number;
  title: string;
  practitioner: string;
  startedAt: string;
};

type CalendarViewMode = 'month' | 'week' | 'three-days' | 'day';

// Valeurs du paramètre d'URL ?vue= (lisibles, en français).
const VIEW_TO_PARAM: Record<CalendarViewMode, string> = {
  day: 'jour',
  'three-days': '3-jours',
  week: 'semaine',
  month: 'mois'
};

const TIME_FORMATTER = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const FULL_DAY_FORMATTER = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

interface CalendarDay {
  date: Date;
  dateStr: string;
  shortLabel: string;
  longLabel: string;
  /** « mardi 8 décembre » : libellé lu par les lecteurs d'écran. */
  fullLabel: string;
  dayNum: number;
  isToday: boolean;
}

/** Ce que dessine le cadre d'un rendez-vous : le même modèle dans toutes les vues. */
interface EventCard {
  event: DashboardEvent;
  title: string;
  ariaLabel: string;
  timeLabel: string;
  color: string;
  /** Encre lisible sur `color`. */
  ink: string;
  patientLabel: string;
  patientColorClass: string | null;
  sexIconClass: string | null;
  sexColorClass: string | null;
}

interface PositionedEvent extends EventCard {
  top: number;
  height: number;
  leftStyle: string;
  widthStyle: string;
}

/** Noir ou blanc, selon ce qui contraste le plus avec une couleur #rrggbb choisie par le cabinet (luminance WCAG). */
export function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#0c1117' : '#ffffff';
}

interface CalendarDayData extends CalendarDay {
  positionedEvents: PositionedEvent[];
  closedIntervals: Array<{ top: number; height: number }>;
  nowIndicatorTop: number | null;
}

interface MonthDayCell extends CalendarDay {
  inCurrentMonth: boolean;
  events: EventCard[];
}

@Component({
  selector: 'app-week-calendar',
  standalone: true,
  imports: [BsTooltipDirective, ReactiveFormsModule, DatePickerComponent, RouterLink, DialogFocusDirective, NgTemplateOutlet, OccurrenceList],
  templateUrl: './week-calendar.html',
  styleUrl: './week-calendar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class WeekCalendar {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly events = input<DashboardEvent[]>([]);
  readonly settings = input.required<AgendaSettings>();
  readonly selectedCalendars = input<LocalAgendaCalendar[]>([]);
  readonly officeOpeningHoursById = input<Record<number, OfficeOpeningHours>>({});
  readonly initialView = input<string>('Jour');
  readonly visibleEventsChange = output<DashboardEvent[]>();
  readonly freeSlotClick = output<{ date: string; time: string | null }>();
  /** Plage de créneaux balayée à la souris (vues semaine et 3 jours) ; endTime est exclu. */
  readonly slotRangeSelect = output<{ date: string; startTime: string; endTime: string }>();
  /** Balayage en cours : jour et indices (dans timeSlots) du créneau de départ et du créneau survolé. */
  readonly slotDrag = signal<{ day: string; from: number; to: number } | null>(null);
  readonly appointmentChanged = output<void>();
  /** Date affichée : la page charge les rendez-vous autour d'elle. */
  readonly referenceDateChange = output<Date>();
  readonly now = signal(new Date());

  readonly viewMode = signal<CalendarViewMode>('day');
  readonly referenceDate = signal<Date>(new Date());
  // Créneau de la grille semaine qui porte l'arrêt de tabulation (les autres se parcourent aux flèches).
  readonly rovingSlot = signal<string | null>(null);
  readonly selectedEvent = signal<DashboardEvent | null>(null);
  readonly selectedEventColor = signal<string>('#4d92d1');
  readonly selectedMonthDay = signal<MonthDayCell | null>(null);
  readonly practitioners = signal<Practitioner[]>([]);
  readonly isPractitionersLoading = signal(false);
  readonly isSavingConsultationMeta = signal(false);
  readonly consultationMetaError = signal('');
  readonly consultationMetaSuccess = signal('');
  readonly consultationTitleDraft = signal('');
  readonly consultationPractitionerDraft = signal('');
  readonly isConsultationConflictModalOpen = signal(false);
  readonly consultationConflictCandidate = signal<ConsultationConflictCandidate | null>(null);

  readonly isRescheduleModalOpen = signal(false);
  readonly rescheduleDateTimeControl = new FormControl<string | null>(null);
  readonly rescheduleNote = signal('');
  readonly isReschedulingAppointment = signal(false);
  readonly rescheduleError = signal('');

  /** Portée d'un déplacement ou d'une annulation ; « one » hors d'une série, et par défaut. */
  readonly seriesScope = signal<'one' | SeriesGroupScope>('one');
  readonly seriesScopeOptions = [
    { value: 'one', label: 'Ce rendez-vous' },
    { value: 'following', label: 'Celui-ci et les suivants' },
    { value: 'upcoming', label: 'Tous ceux à venir' }
  ] as const;
  /** Aperçu d'un déplacement groupé, et nombre de rendez-vous de la série laissés d'office. */
  readonly movePreview = signal<SeriesOccurrence[] | null>(null);
  readonly seriesKept = signal(0);
  readonly moveCount = computed(() => (this.movePreview() ?? []).filter((row) => row.selected).length);
  /** Rendez-vous qu'une annulation groupée toucherait ; null tant que le serveur n'a pas répondu. */
  readonly cancelTargetIds = signal<number[] | null>(null);

  readonly isCancelModalOpen = signal(false);
  readonly cancelReason = signal<string>('patient');
  readonly notifyPatient = signal(false);
  readonly isCancellingAppointment = signal(false);
  readonly cancelError = signal('');

  readonly cancelReasonOptions = [
    { value: 'patient', label: 'Annulé par le patient' },
    { value: 'absence', label: 'Absence (sans prévenir)' },
    { value: 'reporte', label: 'Reporté' },
    { value: 'autre', label: 'Autre' }
  ] as const;

  /** « Absence » note la présence « Absent » : un seul rendez-vous, et seulement quand elle peut se noter. */
  readonly visibleCancelReasons = computed(() => {
    const event = this.selectedEvent();
    return this.seriesScope() === 'one' && event && this.attendanceState(event) === 'open' && !event.consultationId
      ? this.cancelReasonOptions
      : this.cancelReasonOptions.filter((option) => option.value !== 'absence');
  });

  readonly attendanceOptions = ATTENDANCE_OPTIONS;
  readonly attendanceOf = attendanceOf;
  readonly attendanceMark = attendanceMark;
  readonly getStatusLabel = appointmentStatusLabel;
  readonly isSavingAttendance = signal(false);
  readonly attendanceError = signal('');
  readonly attendanceSaved = signal('');

  private mapInitialAgendaView(view: string): 'week' | 'day' | 'three-days' | 'month' {
    const normalized = String(view ?? '').trim().toLowerCase();
    if (normalized === 'jour') {
      return 'day';
    }
    if (normalized === '3 jours' || normalized === '3jours' || normalized === 'trois jours') {
      return 'three-days';
    }
    if (normalized === 'mois') {
      return 'month';
    }
    return 'week';
  }

  readonly isMonthView = computed((): boolean => this.viewMode() === 'month');

  readonly weekdayLabels = computed((): string[] => {
    const base = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
    return this.settings().showWeekend ? base : base.slice(0, 5);
  });

  /**
   * Heures de la grille (en minutes) : de la première ouverture à la dernière fermeture des jours affichés,
   * à l'heure pleine, élargies aux rendez-vous hors horaires. Sans horaires connus : bornes des réglages.
   */
  readonly gridRange = computed((): { startMin: number; endMin: number } => {
    const s = this.settings();
    const days = this.buildVisibleDays(this.referenceDate(), this.viewMode(), s, '');
    const open = days.flatMap((day) => this.getOpenIntervalsForDay(day.date) ?? []);
    if (open.length === 0) {
      open.push({ start: (s.dayStartHour ?? 8) * 60, end: (s.dayEndHour ?? 20) * 60 });
    }

    const dates = new Set(days.map((day) => day.dateStr));
    for (const event of this.events()) {
      if (!dates.has(event.start.slice(0, 10))) continue;
      const date = new Date(event.start);
      const start = date.getHours() * 60 + date.getMinutes();
      open.push({ start, end: Math.min(24 * 60, start + Math.max(5, s.defaultSessionDurationMinutes)) });
    }

    const startMin = Math.floor(Math.min(...open.map((range) => range.start)) / 60) * 60;
    const lastHour = Math.ceil(Math.max(...open.map((range) => range.end)) / 60) * 60;
    // Nombre entier de créneaux : la hauteur de la grille et la position des rendez-vous restent d'accord.
    const slots = Math.ceil((lastHour - startMin) / s.slotDurationMinutes);
    return { startMin, endMin: startMin + slots * s.slotDurationMinutes };
  });

  readonly timeSlots = computed((): string[] => {
    const s = this.settings();
    const result: string[] = [];
    const { startMin, endMin } = this.gridRange();
    for (let m = startMin; m < endMin; m += s.slotDurationMinutes) {
      const h = Math.floor(m / 60);
      const min = m % 60;
      result.push(`${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`);
    }
    return result;
  });

  readonly timeSlotsWithLunch = computed(
    (): Array<{ time: string; isLunch: boolean; isFullHour: boolean; hourLabel: string }> => {
      const s = this.settings();
      const lunchStartMin = s.lunchStartHour * 60;
      const lunchEndMin = s.lunchEndHour * 60;
      return this.timeSlots().map((time) => {
        const [h, m] = time.split(':').map(Number);
        const timeMin = h * 60 + m;
        const isFullHour = m === 0;
        return {
          time,
          isLunch: timeMin >= lunchStartMin && timeMin < lunchEndMin,
          isFullHour,
          hourLabel: isFullHour ? `${h}\u00a0h` : ''
        };
      });
    }
  );

  /** Cadre de la journée : grille (3 jours, Semaine) ou liste (Jour). */
  private readonly dayFrame = viewChild<ElementRef<HTMLElement>>('dayFrame');
  /** Hauteur libre pour ce cadre jusqu'au bas de la fenêtre, et ce qu'y prennent en-tête, marges et bordures. */
  readonly frameHeight = signal(Infinity);
  readonly frameChrome = signal(0);

  /**
   * Hauteur d'un créneau de la grille : celle du profil, réduite pour que la journée entière tienne sans défilement.
   * Jamais moins de 20 px par séance : en dessous, l'heure et le nom ne se lisent plus.
   */
  readonly rowHeight = computed((): number => {
    const s = this.settings();
    const fit = Math.floor(((this.frameHeight() - this.frameChrome()) / this.timeSlots().length) * 10) / 10;
    return Math.min(s.displayHeight, Math.max(fit, (20 * s.slotDurationMinutes) / (s.defaultSessionDurationMinutes || 60)));
  });

  /** Vue Jour : hauteur d'une ligne quand la journée ne tient pas à la taille normale (80 px), sinon null. */
  readonly dayRowHeight = computed((): number | null => {
    const fit = Math.floor((this.frameHeight() - this.frameChrome()) / this.dayViewSlots().length);
    return fit < 80 ? Math.max(fit, 24) : null;
  });

  readonly totalHeight = computed((): number => {
    return this.timeSlots().length * this.rowHeight();
  });

  readonly rovingSlotKey = computed((): string | null => {
    const days = this.calendarData();
    const slots = this.timeSlots();
    if (days.length === 0 || slots.length === 0) {
      return null;
    }

    const current = this.rovingSlot();
    if (current) {
      const [dayStr, time] = current.split('|');
      if (days.some((day) => day.dateStr === dayStr) && slots.includes(time)) {
        return current;
      }
    }

    const day = days.find((d) => d.isToday) ?? days[0];
    return `${day.dateStr}|${slots[0]}`;
  });

  readonly calendarData = computed((): CalendarDayData[] => {
    const s = this.settings();
    const ref = this.referenceDate();
    const mode = this.viewMode();
    this.now();
    const todayStr = this.toDateStr(new Date());
    const events = this.events();
    const totalH = this.totalHeight();

    const selectedCals = this.selectedCalendars();
    const days = this.buildVisibleDays(ref, mode, s, todayStr);
    return days.map((day) => ({
      ...day,
      positionedEvents: this.buildTimedEvents(day, events, s, totalH, selectedCals),
      closedIntervals: this.getClosedIntervals(day, totalH),
      nowIndicatorTop: this.getNowIndicatorTop(day, totalH)
    }));
  });

  readonly monthGrid = computed((): MonthDayCell[][] => {
    if (!this.isMonthView()) {
      return [];
    }

    const ref = this.referenceDate();
    const s = this.settings();
    const todayStr = this.toDateStr(new Date());
    const events = this.events();

    const firstDay = new Date(ref.getFullYear(), ref.getMonth(), 1);
    const firstDow = firstDay.getDay();
    const diffToMonday = firstDow === 0 ? -6 : 1 - firstDow;
    const gridStart = new Date(firstDay);
    gridStart.setDate(firstDay.getDate() + diffToMonday);

    const rows: MonthDayCell[][] = [];
    for (let week = 0; week < 6; week += 1) {
      const row: MonthDayCell[] = [];
      const dayCount = s.showWeekend ? 7 : 5;
      for (let col = 0; col < dayCount; col += 1) {
        const offset = week * 7 + col;
        const d = new Date(gridStart);
        d.setDate(gridStart.getDate() + offset);

        const baseDay = this.buildDay(d, todayStr);
        row.push({
          ...baseDay,
          inCurrentMonth: d.getMonth() === ref.getMonth(),
          events: this.buildMonthEvents(baseDay, events, s)
        });
      }
      rows.push(row);
    }

    return rows;
  });

  readonly calendarTitle = computed((): string => {
    if (this.isMonthView()) {
      const title = new Intl.DateTimeFormat('fr-FR', {
        month: 'long',
        year: 'numeric'
      }).format(this.referenceDate());
      return title.charAt(0).toUpperCase() + title.slice(1);
    }

    const data = this.calendarData();
    if (data.length === 0) return '';

    if (data.length === 1) {
      const title = new Intl.DateTimeFormat('fr-FR', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      }).format(data[0].date);
      return title.charAt(0).toUpperCase() + title.slice(1);
    }

    const first = data[0].date;
    const last = data[data.length - 1].date;
    const fmtDay = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' });
    const fmtDayYear = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });

    if (first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear()) {
      return `${first.getDate()} – ${fmtDayYear.format(last)}`;
    }
    return `${fmtDay.format(first)} – ${fmtDayYear.format(last)}`;
  });

  readonly visibleEvents = computed((): DashboardEvent[] => {
    if (this.isMonthView()) {
      return this.monthGrid()
        .flatMap((row) => row)
        .flatMap((day) => day.events.map((chip) => chip.event))
        .sort((a, b) => a.start.localeCompare(b.start));
    }

    return this.calendarData()
      .flatMap((day) => day.positionedEvents.map((positioned) => positioned.event))
      .sort((a, b) => a.start.localeCompare(b.start));
  });

  constructor() {
    const timer = setInterval(() => {
      this.now.set(new Date());
    }, 30_000);
    this.destroyRef.onDestroy(() => clearInterval(timer));

    effect(() => {
      this.visibleEventsChange.emit(this.visibleEvents());
    });
    effect(() => {
      this.referenceDateChange.emit(this.referenceDate());
    });

    effect((onCleanup) => {
      const frame = this.dayFrame()?.nativeElement;
      const page = frame?.closest<HTMLElement>('main');
      if (!frame || !page) return;
      const observer = new ResizeObserver(() => this.measureFrame(frame, page));
      for (const element of [page, this.host.nativeElement, frame]) observer.observe(element);
      onCleanup(() => observer.disconnect());
    });

    // Vue et date affichées vivent dans l'URL (?vue=semaine&date=2026-12-08) : un lien partagé,
    // un rechargement ou le bouton Précédent retrouvent le même écran.
    const params = this.route.snapshot.queryParamMap;
    const viewFromUrl = this.parseViewParam(params.get('vue'));
    const dateFromUrl = this.parseDateParam(params.get('date'));
    if (viewFromUrl) {
      this.viewMode.set(viewFromUrl);
    }
    if (dateFromUrl) {
      this.referenceDate.set(dateFromUrl);
    }

    effect(() => {
      const vue = VIEW_TO_PARAM[this.viewMode()];
      const dateStr = this.toDateStr(this.referenceDate());
      // Aujourd'hui = pas de paramètre : un favori « agenda » ne reste pas figé sur une vieille date.
      const date = dateStr === this.toDateStr(new Date()) ? null : dateStr;
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { vue, date },
        queryParamsHandling: 'merge',
        replaceUrl: true
      });
    });

    // Apply the user's default agenda view once on first load.
    // Uses a flag so user navigation is not overridden if the input changes.
    // Une vue demandée par l'URL passe avant la vue par défaut du profil.
    let applied = viewFromUrl !== null;
    effect(() => {
      const view = this.initialView();
      if (!applied && view !== 'Semaine') {
        applied = true;
        this.viewMode.set(this.mapInitialAgendaView(view));
      } else if (!applied) {
        applied = true; // 'Semaine' is already the default
      }
    }, { allowSignalWrites: true });
  }

  private measureFrame(frame: HTMLElement, page: HTMLElement): void {
    const top = frame.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop;
    const free = page.clientHeight - parseFloat(getComputedStyle(page).paddingBottom) - top;
    const { paddingTop, paddingBottom } = getComputedStyle(frame);
    const header = frame.querySelector<HTMLElement>('.wc-header-row')?.offsetHeight ?? 0;
    // Fenêtre très basse (téléphone couché) : au moins 280 px, la page défile.
    this.frameHeight.set(Math.max(280, Math.floor(free)));
    this.frameChrome.set(frame.offsetHeight - frame.clientHeight + parseFloat(paddingTop) + parseFloat(paddingBottom) + header);
  }

  private parseViewParam(value: string | null): CalendarViewMode | null {
    const normalized = String(value ?? '').trim().toLowerCase();
    const match = (Object.keys(VIEW_TO_PARAM) as CalendarViewMode[]).find((mode) => VIEW_TO_PARAM[mode] === normalized);
    return match ?? null;
  }

  private parseDateParam(value: string | null): Date | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''));
    if (!match) {
      return null;
    }
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isNaN(date.getTime()) || date.getMonth() !== Number(match[2]) - 1 ? null : date;
  }

  /** Flèches dans la grille semaine : passe d'un créneau libre au voisin sans multiplier les tabulations. */
  onSlotGridKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const dayStr = target?.dataset?.['slotDay'];
    const time = target?.dataset?.['slotTime'];
    if (!target || !dayStr || !time) {
      return;
    }

    const days = this.calendarData().map((day) => day.dateStr);
    const slots = this.timeSlots();
    let dayIndex = days.indexOf(dayStr);
    let slotIndex = slots.indexOf(time);
    if (dayIndex < 0 || slotIndex < 0) {
      return;
    }

    switch (event.key) {
      case 'ArrowUp': slotIndex -= 1; break;
      case 'ArrowDown': slotIndex += 1; break;
      case 'ArrowLeft': dayIndex -= 1; break;
      case 'ArrowRight': dayIndex += 1; break;
      case 'Home': slotIndex = 0; break;
      case 'End': slotIndex = slots.length - 1; break;
      default: return;
    }

    event.preventDefault();
    if (dayIndex < 0 || dayIndex >= days.length || slotIndex < 0 || slotIndex >= slots.length) {
      return;
    }

    const body = event.currentTarget as HTMLElement;
    const next = body.querySelector<HTMLElement>(
      `.wc-slot[data-slot-day="${days[dayIndex]}"][data-slot-time="${slots[slotIndex]}"]`
    );
    next?.focus();
  }

  /** Identifiant du patient quand le rendez-vous le porte déjà (permet un vrai lien). */
  eventPatientId(event: DashboardEvent): number | null {
    const patientId = Number(event.patientId);
    return Number.isInteger(patientId) && patientId > 0 ? patientId : null;
  }

  eventConsultationId(event: DashboardEvent): number | null {
    const consultationId = Number(event.consultationId);
    return Number.isInteger(consultationId) && consultationId > 0 ? consultationId : null;
  }

  /** Mois voisin, même jour ou dernier jour du mois : du 29 janvier, on passe au 28 février et non au 1er mars. */
  private shiftMonth(date: Date, months: number): void {
    const day = date.getDate();
    date.setMonth(date.getMonth() + months, 1);
    date.setDate(Math.min(day, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
  }

  goToPrev(): void {
    const d = new Date(this.referenceDate());
    if (this.viewMode() === 'month') {
      this.shiftMonth(d, -1);
    } else {
      d.setDate(d.getDate() - (this.viewMode() === 'day' ? 1 : this.viewMode() === 'three-days' ? 3 : 7));
    }
    this.referenceDate.set(d);
  }

  goToNext(): void {
    const d = new Date(this.referenceDate());
    if (this.viewMode() === 'month') {
      this.shiftMonth(d, 1);
    } else {
      d.setDate(d.getDate() + (this.viewMode() === 'day' ? 1 : this.viewMode() === 'three-days' ? 3 : 7));
    }
    this.referenceDate.set(d);
  }

  goToToday(): void {
    this.referenceDate.set(new Date());
  }

  openAppointmentModal(event: DashboardEvent): void {
    const s = this.settings();
    this.selectedEventColor.set(this.resolveEventColor(event, s, this.selectedCalendars()));
    this.consultationMetaError.set('');
    this.consultationMetaSuccess.set('');
    this.consultationTitleDraft.set(String(event.consultationTitle ?? '').trim());
    this.consultationPractitionerDraft.set(String(event.consultationPractitioner ?? '').trim());
    this.attendanceError.set('');
    this.attendanceSaved.set('');
    this.selectedEvent.set(event);
    void this.ensurePractitionersLoaded();
  }

  openMonthDayModal(day: MonthDayCell): void {
    this.selectedMonthDay.set(day);
  }

  closeMonthDayModal(): void {
    this.selectedMonthDay.set(null);
  }

  openAppointmentFromMonthDay(event: DashboardEvent): void {
    this.closeMonthDayModal();
    this.openAppointmentModal(event);
  }

  closeAppointmentModal(): void {
    this.selectedEvent.set(null);
    this.consultationMetaError.set('');
    this.consultationMetaSuccess.set('');
    this.isRescheduleModalOpen.set(false);
    this.isCancelModalOpen.set(false);
    this.closeConsultationConflictModal();
  }

  getEventInitials(name: string): string {
    return patientInitials(name);
  }

  /** Choix « Présence » : absent de la fenêtre, pas encore ouvert (avant le jour du rendez-vous), ou ouvert. */
  attendanceState(event: DashboardEvent): 'hidden' | 'early' | 'open' {
    if (event.isPrivate || ['Annule', 'Annulé'].includes(event.status) || !this.auth.hasPermission('edit-appointment')) return 'hidden';
    return new Date(event.start).setHours(0, 0, 0, 0) <= Date.now() ? 'open' : 'early';
  }

  /** Avec une consultation, « Terminé » vient d'elle : il n'y a que le retard ou l'absence à retirer. */
  canClearAttendance(event: DashboardEvent): boolean {
    const attendance = attendanceOf(event);
    return attendance !== null && !(attendance === 'present' && event.consultationId);
  }

  async setAttendance(attendance: Attendance | null): Promise<void> {
    const event = this.selectedEvent();
    if (!event || this.isSavingAttendance()) return;

    this.isSavingAttendance.set(true);
    this.attendanceError.set('');
    this.attendanceSaved.set('');
    try {
      const saved = await this.api.setAttendance(event.id, attendance);
      this.appointmentChanged.emit();
      if (this.selectedEvent()?.id !== event.id) return;
      this.selectedEvent.set({ ...event, ...saved });
      this.attendanceSaved.set(attendance === null ? 'Présence effacée.' : 'Présence enregistrée.');
      // Le bouton « Effacer » disparaît : le focus revient au choix.
      if (attendance === null) setTimeout(() => document.querySelector<HTMLElement>('.wc-attendance-option:not(:disabled)')?.focus());
    } catch (error) {
      if (this.selectedEvent()?.id === event.id) this.attendanceError.set(apiErrorMessage(error, 'Impossible d\'enregistrer la présence.'));
    } finally {
      this.isSavingAttendance.set(false);
    }
  }

  getStatusClass(status: string): string {
    const s = String(status ?? '');
    if (s === 'Termine' || s === 'Terminé') return 'wc-status-badge wc-status-badge--ok';
    if (s === 'Annule' || s === 'Annulé' || s === 'Absent') return 'wc-status-badge wc-status-badge--danger';
    return 'wc-status-badge wc-status-badge--warn';
  }

  openRescheduleModal(): void {
    this.rescheduleDateTimeControl.setValue(null);
    this.rescheduleNote.set('');
    this.rescheduleError.set('');
    this.seriesScope.set('one');
    this.movePreview.set(null);
    this.isRescheduleModalOpen.set(true);
  }

  closeRescheduleModal(forceClose = false): void {
    const hasTypedSomething = !!this.rescheduleDateTimeControl.value || this.rescheduleNote().trim() !== '';
    if (!forceClose && hasTypedSomething && !window.confirm('Fermer sans enregistrer ?\n\nCe que vous avez saisi sera perdu.')) {
      return;
    }

    this.isRescheduleModalOpen.set(false);
  }

  async confirmReschedule(): Promise<void> {
    const event = this.selectedEvent();
    if (!event || this.isReschedulingAppointment()) return;

    const startsAt = this.rescheduleDateTimeControl.value;
    if (!startsAt) {
      this.rescheduleError.set('Veuillez sélectionner une nouvelle date et heure.');
      this.focusRescheduleDate();
      return;
    }

    // The datetime picker emits a local "YYYY-MM-DDTHH:mm" string; normalise it to an
    // ISO instant on the client (same as appointment creation) so storage stays consistent.
    const parsedStart = new Date(startsAt);
    if (isNaN(parsedStart.getTime())) {
      this.rescheduleError.set('Date et heure invalides.');
      this.focusRescheduleDate();
      return;
    }

    this.isReschedulingAppointment.set(true);
    this.rescheduleError.set('');
    const scope = this.seriesScope();
    if (scope !== 'one') {
      await this.previewOrMoveSeries(event.id, scope, parsedStart.toISOString());
      this.isReschedulingAppointment.set(false);
      return;
    }
    try {
      const payload: RescheduleAppointmentPayload = { startsAt: parsedStart.toISOString() };
      const note = this.rescheduleNote().trim();
      if (note) payload.note = note;
      await this.api.rescheduleAppointment(event.id, payload);
      this.closeRescheduleModal(true);
      this.closeAppointmentModal();
      this.appointmentChanged.emit();
    } catch {
      this.rescheduleError.set('Impossible de reprogrammer le rendez-vous.');
    } finally {
      this.isReschedulingAppointment.set(false);
    }
  }

  /** Premier envoi : aperçu des nouvelles dates. Deuxième, depuis l'aperçu : déplacement des dates cochées. */
  private async previewOrMoveSeries(id: number, scope: SeriesGroupScope, startsAt: string): Promise<void> {
    const preview = this.movePreview();
    try {
      if (preview === null) {
        const { occurrences, kept } = await this.api.previewSeriesMove(id, scope, startsAt);
        this.seriesKept.set(kept);
        if (occurrences.length === 0) {
          this.rescheduleError.set('Aucun rendez-vous de cette série ne peut être déplacé.');
          return;
        }
        this.movePreview.set(occurrences);
        return;
      }
      await this.api.rescheduleSeries(id, scope, startsAt, preview.filter((row) => row.selected));
      this.closeRescheduleModal(true);
      this.closeAppointmentModal();
      this.appointmentChanged.emit();
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.error?.code === 'SERIES_CHANGED') {
        this.movePreview.set(error.error.occurrences);
        this.seriesKept.set(error.error.kept);
      }
      this.rescheduleError.set(apiErrorMessage(error, 'Impossible de déplacer la série. Rien n\'a été modifié.'));
    }
  }

  /** Retour de l'aperçu au choix de la date. */
  editSeriesMove(): void {
    this.movePreview.set(null);
    this.rescheduleError.set('');
    this.focusRescheduleDate();
  }

  setSeriesScope(scope: 'one' | SeriesGroupScope): void {
    this.seriesScope.set(scope);
    this.rescheduleError.set('');
    this.cancelError.set('');
    if (this.isCancelModalOpen()) {
      void this.loadCancelTargets(scope);
    }
  }

  private async loadCancelTargets(scope: 'one' | SeriesGroupScope): Promise<void> {
    const event = this.selectedEvent();
    this.cancelTargetIds.set(null);
    if (!event || scope === 'one') return;
    if (this.cancelReason() === 'absence') this.cancelReason.set('patient');
    try {
      const { ids, kept } = await this.api.previewSeriesCancel(event.id, scope);
      // Un autre choix a été fait pendant l'attente : cette réponse ne vaut plus.
      if (this.seriesScope() !== scope || this.selectedEvent() !== event) return;
      this.cancelTargetIds.set(ids);
      this.seriesKept.set(kept);
    } catch (error) {
      if (this.seriesScope() === scope) this.cancelError.set(apiErrorMessage(error, 'Impossible de lire la série.'));
    }
  }

  private focusRescheduleDate(): void {
    setTimeout(() => document.querySelector<HTMLElement>('#reschedule-datetime .os-dp-field')?.focus(), 0);
  }

  openCancelModal(): void {
    this.cancelReason.set('patient');
    this.notifyPatient.set(false);
    this.cancelError.set('');
    this.seriesScope.set('one');
    this.cancelTargetIds.set(null);
    this.isCancelModalOpen.set(true);
  }

  closeCancelModal(): void {
    this.isCancelModalOpen.set(false);
  }

  async confirmCancel(): Promise<void> {
    const event = this.selectedEvent();
    if (!event || this.isCancellingAppointment()) return;

    this.isCancellingAppointment.set(true);
    this.cancelError.set('');
    try {
      const scope = this.seriesScope();
      if (scope !== 'one') {
        await this.api.cancelSeries(event.id, scope, this.cancelReason(), this.cancelTargetIds() ?? []);
      } else {
        const payload: CancelAppointmentPayload = {
          reason: this.cancelReason(),
          notify: this.notifyPatient()
        };
        await this.api.cancelAppointment(event.id, payload);
      }
      this.closeCancelModal();
      this.closeAppointmentModal();
      this.appointmentChanged.emit();
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.error?.code === 'SERIES_CHANGED') {
        this.cancelTargetIds.set(error.error.ids);
        this.seriesKept.set(error.error.kept);
      }
      this.cancelError.set(apiErrorMessage(error, this.seriesScope() === 'one'
        ? 'Impossible d\'annuler le rendez-vous.'
        : 'Impossible d\'annuler la série. Rien n\'a été modifié.'));
    } finally {
      this.isCancellingAppointment.set(false);
    }
  }

  async convertToConsultation(): Promise<void> {
    const event = this.selectedEvent();
    if (!event) return;

    if (event.consultationId) {
      await this.openConsultationRecord();
      return;
    }

    let patientId = Number(event.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      try {
        patientId = await this.api.getPatientIdByAppointment(event.id);
      } catch {
        this.consultationMetaError.set('Impossible de récupérer le patient lié à ce rendez-vous.');
        return;
      }
    }

    this.closeAppointmentModal();
    await this.router.navigate(['/patients', patientId, 'consultations', 'nouvelle']);
  }

  getMonthDayModalTitle(day: MonthDayCell): string {
    const title = new Intl.DateTimeFormat('fr-FR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    }).format(day.date);
    return title.charAt(0).toUpperCase() + title.slice(1);
  }

  closeConsultationConflictModal(): void {
    this.isConsultationConflictModalOpen.set(false);
    this.consultationConflictCandidate.set(null);
  }

  async openPatientRecord(): Promise<void> {
    const event = this.selectedEvent();
    if (!event) {
      return;
    }

    if (event.isPrivate) {
      this.consultationMetaError.set('Ce rendez-vous prive n\'est pas lie a une fiche patient.');
      return;
    }

    let patientId = Number(event.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      try {
        patientId = await this.api.getPatientIdByAppointment(event.id);
      } catch {
        this.consultationMetaError.set('Impossible d\'ouvrir la fiche patient pour ce rendez-vous.');
        return;
      }
    }

    this.closeAppointmentModal();
    await this.router.navigate(['/patients', patientId]);
  }

  async openConsultationRecord(): Promise<void> {
    const event = this.selectedEvent();
    if (!event) {
      return;
    }

    if (!Number.isInteger(event.consultationId) || Number(event.consultationId) <= 0) {
      this.consultationMetaError.set('Aucune consultation liée à ce rendez-vous.');
      return;
    }

    let patientId = Number(event.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      try {
        patientId = await this.api.getPatientIdByAppointment(event.id);
      } catch {
        this.consultationMetaError.set('Impossible d\'ouvrir la consultation liée.');
        return;
      }
    }

    const consultationId = Number(event.consultationId);
    this.closeAppointmentModal();
    await this.router.navigate(['/patients', patientId], {
      queryParams: { consultationId }
    });
  }

  saveButtonLabel(): string {
    return this.isSavingConsultationMeta() ? 'Enregistrement…' : 'Enregistrer';
  }

  setConsultationTitleDraft(value: string): void {
    this.consultationMetaError.set('');
    this.consultationMetaSuccess.set('');
    this.consultationTitleDraft.set(value);
  }

  setConsultationPractitionerDraft(value: string): void {
    this.consultationMetaError.set('');
    this.consultationMetaSuccess.set('');
    this.consultationPractitionerDraft.set(value.trim());
  }

  async saveConsultationMeta(linkStrategy?: 'attach-existing' | 'create-new'): Promise<void> {
    const event = this.selectedEvent();
    if (!event || this.isSavingConsultationMeta()) {
      return;
    }

    this.consultationMetaError.set('');
    this.consultationMetaSuccess.set('');
    this.isSavingConsultationMeta.set(true);

    try {
      const consultation = await this.api.updateAppointmentConsultationMeta(event.id, {
        title: this.consultationTitleDraft().trim(),
        practitioner: this.consultationPractitionerDraft().trim(),
        linkStrategy
      });

      this.selectedEvent.set({
        ...event,
        consultationId: consultation.id,
        consultationTitle: consultation.title,
        consultationPractitioner: consultation.practitioner
      });
      this.closeConsultationConflictModal();
      this.consultationMetaSuccess.set('Consultation mise à jour.');
    } catch (error) {
      if (error instanceof HttpErrorResponse) {
        if (error.status === 403) {
          this.consultationMetaError.set('Droit insuffisant pour enregistrer la consultation.');
        } else if (error.status === 404) {
          this.consultationMetaError.set('Rendez-vous introuvable.');
        } else if (error.status === 409) {
          const existing = error.error?.conflict?.existingConsultation;
          if (existing && Number.isInteger(Number(existing.id)) && Number(existing.id) > 0) {
            this.consultationConflictCandidate.set({
              id: Number(existing.id),
              title: String(existing.title ?? '').trim(),
              practitioner: String(existing.practitioner ?? '').trim(),
              startedAt: String(existing.startedAt ?? '')
            });
            this.isConsultationConflictModalOpen.set(true);
            this.consultationMetaError.set('Un rendez-vous similaire existe deja. Choisissez une action.');
          } else {
            this.consultationMetaError.set('Conflit detecte sur la liaison consultation/rendez-vous.');
          }
        } else {
          this.consultationMetaError.set('Impossible d\'enregistrer la consultation.');
        }
      } else {
        this.consultationMetaError.set('Impossible d\'enregistrer la consultation.');
      }
    } finally {
      this.isSavingConsultationMeta.set(false);
    }
  }

  formatConflictConsultationDate(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
      return iso;
    }
    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  }

  resolveConsultationConflict(attachExisting: boolean): void {
    if (!this.isConsultationConflictModalOpen()) {
      return;
    }

    void this.saveConsultationMeta(attachExisting ? 'attach-existing' : 'create-new');
  }

  getSexIcon(sex: DashboardEvent['patientSex']): string | null {
    if (sex === 'Femme') return 'fa-solid fa-venus';
    if (sex === 'Homme') return 'fa-solid fa-mars';
    return null;
  }

  getSexColorClass(sex: DashboardEvent['patientSex']): string | null {
    if (sex === 'Femme') return 'text-danger';
    if (sex === 'Homme') return 'text-primary';
    return null;
  }

  getEventDetailItems(event: DashboardEvent): Array<{ label: string; value: string }> {
    const s = this.settings();
    const items: Array<{ label: string; value: string }> = [];

    if (event.consultationTitle.trim()) {
      items.push({ label: 'Titre de la consultation', value: event.consultationTitle.trim() });
    }

    if (event.consultationPractitioner.trim()) {
      items.push({ label: 'Praticien', value: event.consultationPractitioner.trim() });
    }

    if (s.autoConsultationType && event.consultationType) {
      items.push({ label: 'Type de consultation', value: event.consultationType });
    }

    if (s.showPatientMobilePhone && event.patientMobilePhone) {
      items.push({ label: 'Téléphone portable', value: event.patientMobilePhone });
    }

    if (s.showPatientLandlinePhone && event.patientLandlinePhone) {
      items.push({ label: 'Téléphone fixe', value: event.patientLandlinePhone });
    }

    if (s.showAppointmentComment && event.appointmentComment) {
      items.push({ label: 'Commentaire RDV', value: event.appointmentComment });
    }

    if (s.patientRemarksDisplay !== 'hidden' && event.patientRemarks) {
      const label = s.patientRemarksDisplay === 'readonly' ? 'Remarque patient' : 'Remarque patient (éditable)';
      items.push({ label, value: event.patientRemarks });
    }

    return items;
  }

  formatEventDateTime(start: string): string {
    const d = new Date(start);
    return new Intl.DateTimeFormat('fr-FR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(d);
  }

  private buildVisibleDays(ref: Date, mode: 'month' | 'week' | 'three-days' | 'day', s: AgendaSettings, todayStr: string): CalendarDay[] {
    if (mode === 'month') {
      return [];
    }

    if (mode === 'day') {
      return [this.buildDay(ref, todayStr)];
    }

    if (mode === 'three-days') {
      return Array.from({ length: 3 }, (_, i) => {
        const d = new Date(ref);
        d.setDate(ref.getDate() + i);
        return this.buildDay(d, todayStr);
      }).filter((day) => s.showWeekend || ![0, 6].includes(day.date.getDay()));
    }

    const dow = ref.getDay();
    const diffToMonday = dow === 0 ? -6 : 1 - dow;
    const monday = new Date(ref);
    monday.setDate(ref.getDate() + diffToMonday);

    const count = s.showWeekend ? 7 : 5;
    return Array.from({ length: count }, (_, i) => {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      return this.buildDay(d, todayStr);
    });
  }

  private buildDay(date: Date, todayStr: string): CalendarDay {
    const dateStr = this.toDateStr(date);
    const shortLabel = new Intl.DateTimeFormat('fr-FR', { weekday: 'short' }).format(date);
    const longLabel = new Intl.DateTimeFormat('fr-FR', { weekday: 'long' }).format(date);
    const fullLabel = FULL_DAY_FORMATTER.format(date);
    return { date, dateStr, shortLabel, longLabel, fullLabel, dayNum: date.getDate(), isToday: dateStr === todayStr };
  }

  private buildTimedEvents(
    day: CalendarDay,
    events: DashboardEvent[],
    s: AgendaSettings,
    totalHeight: number,
    selectedCals: LocalAgendaCalendar[]
  ): PositionedEvent[] {
    const { startMin, endMin } = this.gridRange();
    const totalMin = endMin - startMin;
    const slotH = this.rowHeight();

    const dayEvents = events
      .filter((e) => e.start.startsWith(day.dateStr))
      .map((event) => {
        const startDate = new Date(event.start);
        const startMinutes = startDate.getHours() * 60 + startDate.getMinutes();
        const endMinutes = startMinutes + Math.max(5, s.defaultSessionDurationMinutes);
        return { event, startDate, startMinutes, endMinutes };
      })
      .sort((a, b) => (a.startMinutes - b.startMinutes) || (a.endMinutes - b.endMinutes));

    const layout = new Map<number, { column: number; columnsCount: number }>();
    let cluster: Array<{ id: number; startMinutes: number; endMinutes: number }> = [];
    let clusterEnd = -1;

    const flushCluster = (): void => {
      if (cluster.length === 0) {
        return;
      }

      const sorted = [...cluster].sort((a, b) => (a.startMinutes - b.startMinutes) || (a.endMinutes - b.endMinutes));
      const columnEndMinutes: number[] = [];
      const assigned: Array<{ id: number; column: number }> = [];
      let maxColumns = 1;

      for (const item of sorted) {
        let column = columnEndMinutes.findIndex((endValue) => item.startMinutes >= endValue);
        if (column < 0) {
          column = columnEndMinutes.length;
          columnEndMinutes.push(item.endMinutes);
        } else {
          columnEndMinutes[column] = item.endMinutes;
        }

        maxColumns = Math.max(maxColumns, column + 1);
        assigned.push({ id: item.id, column });
      }

      for (const item of assigned) {
        layout.set(item.id, { column: item.column, columnsCount: maxColumns });
      }

      cluster = [];
      clusterEnd = -1;
    };

    for (const item of dayEvents) {
      if (cluster.length === 0) {
        cluster.push({ id: item.event.id, startMinutes: item.startMinutes, endMinutes: item.endMinutes });
        clusterEnd = item.endMinutes;
        continue;
      }

      if (item.startMinutes < clusterEnd) {
        cluster.push({ id: item.event.id, startMinutes: item.startMinutes, endMinutes: item.endMinutes });
        clusterEnd = Math.max(clusterEnd, item.endMinutes);
      } else {
        flushCluster();
        cluster.push({ id: item.event.id, startMinutes: item.startMinutes, endMinutes: item.endMinutes });
        clusterEnd = item.endMinutes;
      }
    }

    flushCluster();

    return dayEvents.map(({ event, startDate, startMinutes, endMinutes }) => {
      const clampedStart = Math.max(startMinutes, startMin);
      const clampedEnd = Math.min(endMinutes, startMin + totalMin);
      const top = ((clampedStart - startMin) / totalMin) * totalHeight;
      const eventDurationMinutes = Math.max(5, clampedEnd - clampedStart);
      const height = Math.max((eventDurationMinutes / totalMin) * totalHeight, slotH);

      const position = layout.get(event.id) ?? { column: 0, columnsCount: 1 };
      const leftPct = (position.column * 100) / position.columnsCount;
      const widthPct = 100 / position.columnsCount;

      return {
        ...this.buildEventCard(event, startDate, s, selectedCals),
        top,
        height,
        leftStyle: `calc(${leftPct}% + 2px)`,
        widthStyle: `calc(${widthPct}% - 4px)`
      };
    });
  }

  private buildMonthEvents(day: CalendarDay, events: DashboardEvent[], s: AgendaSettings): EventCard[] {
    const selectedCals = this.selectedCalendars();
    return events
      .filter((e) => e.start.startsWith(day.dateStr))
      .sort((a, b) => a.start.localeCompare(b.start))
      .map((e) => this.buildEventCard(e, new Date(e.start), s, selectedCals));
  }

  private buildEventCard(event: DashboardEvent, startDate: Date, s: AgendaSettings, selectedCals: LocalAgendaCalendar[]): EventCard {
    const color = this.resolveEventColor(event, s, selectedCals);
    return {
      event,
      title: this.buildTitle(event),
      ariaLabel: this.buildEventAriaLabel(event, startDate),
      timeLabel: TIME_FORMATTER.format(startDate),
      color,
      ink: inkOn(color),
      patientLabel: event.patient,
      patientColorClass: this.getSexColorClass(event.patientSex),
      sexIconClass: s.showPatientSex ? this.getSexIcon(event.patientSex) : null,
      sexColorClass: s.showPatientSex ? this.getSexColorClass(event.patientSex) : null
    };
  }

  private resolveEventColor(
    e: DashboardEvent,
    s: AgendaSettings,
    selectedCals: LocalAgendaCalendar[]
  ): string {
    let raw: string;
    if (selectedCals.length > 0) {
      const cal = selectedCals.find((c) => c.id === e.calendarId);
      raw = cal?.colorHex ?? '#4d92d1';
    } else {
      raw = s.appointmentColorMode === 'user' ? (e.practitionerColor ?? '#4d92d1') : (e.calendarColor ?? '#4d92d1');
    }
    return /^#[0-9a-f]{6}$/i.test(raw) ? raw : '#4d92d1';
  }

  private buildTitle(e: DashboardEvent): string {
    const mark = attendanceMark(e);
    return mark ? `${e.patient} (${mark.label})` : e.patient;
  }

  /** « Lefèvre Camille, mardi 8 décembre, 09:00, Lombalgie » : nom complet lu par les lecteurs d'écran. */
  private buildEventAriaLabel(e: DashboardEvent, start: Date): string {
    const who = e.isPrivate ? (e.privateReason || 'Créneau personnel') : e.patient;
    const parts = [who, FULL_DAY_FORMATTER.format(start), TIME_FORMATTER.format(start)];
    const reason = String(e.reason ?? '').trim();
    if (!e.isPrivate && reason) {
      parts.push(reason);
    }
    if (e.isNewPatient) {
      parts.push('nouveau patient');
    }
    if (e.isRecurring) {
      parts.push('rendez-vous récurrent');
    }
    const mark = attendanceMark(e);
    if (mark) {
      parts.push(mark.label);
    }
    return parts.join(', ');
  }

  /**
   * Returns the merged open time intervals (in minutes) for a given date according
   * to the currently selected calendars' office opening hours.
   *
   * - Returns `null`  → no office context known; caller should fall back to settings bounds.
   * - Returns `[]`    → office is definitely closed on this day.
   * - Returns ranges  → open intervals.
   */
  private getOpenIntervalsForDay(date: Date): Array<{ start: number; end: number }> | null {
    const dayKey = this.getOfficeWeekDay(date);
    const officeHoursById = this.officeOpeningHoursById();

    const officeIds = Array.from(
      new Set(
        this.selectedCalendars()
          .map((c) => (c?.officeId != null ? Number(c.officeId) : null))
          .filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0)
      )
    );

    if (officeIds.length === 0) return null; // no office context

    const open: Array<{ start: number; end: number }> = [];
    for (const officeId of officeIds) {
      for (const range of (officeHoursById?.[officeId]?.[dayKey] ?? [])) {
        const start = this.timeStringToMinutes(range.start);
        const end = this.timeStringToMinutes(range.end);
        if (start === null || end === null || end <= start) continue;
        open.push({ start, end });
      }
    }

    if (open.length === 0) return []; // office closed today

    open.sort((a, b) => a.start - b.start);
    const merged: Array<{ start: number; end: number }> = [];
    for (const iv of open) {
      const last = merged[merged.length - 1];
      if (!last || iv.start > last.end) merged.push({ ...iv });
      else last.end = Math.max(last.end, iv.end);
    }
    return merged;
  }

  private getClosedIntervals(day: CalendarDay, totalHeight: number): Array<{ top: number; height: number }> {
    const { startMin, endMin } = this.gridRange();
    const daySpan = Math.max(1, endMin - startMin);

    const merged = this.getOpenIntervalsForDay(day.date);

    if (merged === null) return []; // no office context → nothing to gray
    if (merged.length === 0) return [{ top: 0, height: totalHeight }]; // fully closed

    const closed: Array<{ top: number; height: number }> = [];
    let cursor = startMin;
    for (const iv of merged) {
      if (iv.start > cursor) {
        const top = ((cursor - startMin) / daySpan) * totalHeight;
        const height = ((iv.start - cursor) / daySpan) * totalHeight;
        if (height > 0) closed.push({ top, height });
      }
      cursor = Math.max(cursor, iv.end);
    }
    if (cursor < endMin) {
      const top = ((cursor - startMin) / daySpan) * totalHeight;
      const height = ((endMin - cursor) / daySpan) * totalHeight;
      if (height > 0) closed.push({ top, height });
    }
    return closed;
  }

  private getNowIndicatorTop(day: CalendarDay, totalHeight: number): number | null {
    if (!day.isToday) {
      return null;
    }

    const now = this.now();
    const { startMin, endMin } = this.gridRange();
    const nowMin = now.getHours() * 60 + now.getMinutes() + (now.getSeconds() / 60);
    if (nowMin < startMin || nowMin > endMin) {
      return null;
    }

    const span = Math.max(1, endMin - startMin);
    return ((nowMin - startMin) / span) * totalHeight;
  }

  private getOfficeWeekDay(date: Date): OfficeWeekDay {
    const day = date.getDay();
    if (day === 1) return 'monday';
    if (day === 2) return 'tuesday';
    if (day === 3) return 'wednesday';
    if (day === 4) return 'thursday';
    if (day === 5) return 'friday';
    if (day === 6) return 'saturday';
    return 'sunday';
  }

  private timeStringToMinutes(value: string): number | null {
    const text = String(value ?? '').trim();
    const match = /^(\d{2}):(\d{2})$/.exec(text);
    if (!match) {
      return null;
    }

    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
      return null;
    }

    return (hours * 60) + minutes;
  }

  private async ensurePractitionersLoaded(): Promise<void> {
    if (this.practitioners().length > 0 || this.isPractitionersLoading()) {
      return;
    }

    this.isPractitionersLoading.set(true);
    try {
      const practitioners = await this.api.getPractitioners();
      this.practitioners.set(practitioners);

      if (!this.consultationPractitionerDraft().trim()) {
        const first = practitioners[0]?.username ?? '';
        this.consultationPractitionerDraft.set(first);
      }
    } catch {
      this.practitioners.set([]);
    } finally {
      this.isPractitionersLoading.set(false);
    }
  }

  // ── Day view: 7-pill strip centred on selected day (-1 … +5) ────────────────

  readonly dayViewWeekPills = computed((): Array<{
    date: Date;
    dateStr: string;
    dow: string;
    dayNum: number;
    count: number;
    isSelected: boolean;
    isToday: boolean;
    ariaLabel: string;
  }> => {
    if (this.viewMode() !== 'day') return [];

    const ref = this.referenceDate();
    const todayStr = this.toDateStr(new Date());
    const refStr = this.toDateStr(ref);
    const events = this.events();
    const dowLabels = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];

    // -1 day before, selected day, +5 days after = 7 pills total
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(ref);
      d.setDate(ref.getDate() + (i - 1));
      const dStr = this.toDateStr(d);
      const count = events.filter((e) => e.start.slice(0, 10) === dStr).length;
      return {
        date: d,
        dateStr: dStr,
        dow: dowLabels[d.getDay()],
        dayNum: d.getDate(),
        count,
        isSelected: dStr === refStr,
        isToday: dStr === todayStr,
        ariaLabel: `${FULL_DAY_FORMATTER.format(d)}, ${count === 0 ? 'aucun rendez-vous' : `${count} rendez-vous`}`
      };
    });
  });

  // ── Day view: now indicator (% of slot-list height) ─────────────────────────

  readonly dayNowIndicatorPercent = computed((): string | null => {
    if (this.viewMode() !== 'day') return null;
    const todayStr = this.toDateStr(new Date());
    if (this.toDateStr(this.referenceDate()) !== todayStr) return null;

    const s = this.settings();
    const officeIntervals = this.getOpenIntervalsForDay(this.referenceDate());
    const intervals: Array<{ start: number; end: number }> =
      officeIntervals ?? [{ start: (s.dayStartHour ?? 8) * 60, end: (s.dayEndHour ?? 19) * 60 }];
    if (!intervals.length) return null;

    const now = this.now();
    const nowMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    const minStart = intervals[0].start;
    const maxEnd = intervals[intervals.length - 1].end;
    if (nowMin < minStart || nowMin > maxEnd) return null;

    const span = Math.max(1, maxEnd - minStart);
    return `${((nowMin - minStart) / span) * 100}%`;
  });

  // ── Day view: hourly slot list ────────────────────────────────────────────────

  readonly dayViewSlots = computed((): Array<{
    time: string;
    isFree: boolean;
    card?: EventCard;
    motif: string;
    duration: string;
    statusLabel: string;
    statusClass: string;
    ariaLabel: string;
  }> => {
    if (this.viewMode() !== 'day') return [];

    const s = this.settings();
    const refStr = this.toDateStr(this.referenceDate());
    const events = this.events().filter((e) => e.start.slice(0, 10) === refStr);
    const selectedCals = this.selectedCalendars();

    const sessionMin = s.defaultSessionDurationMinutes || 60;

    // Resolve open intervals from office hours, fall back to settings bounds
    const officeIntervals = this.getOpenIntervalsForDay(this.referenceDate());
    const intervals: Array<{ start: number; end: number }> =
      officeIntervals ??
      [{ start: (s.dayStartHour ?? 8) * 60, end: (s.dayEndHour ?? 19) * 60 }];

    const statusClasses: Record<string, string> = {
      'Terminé': 'wc-pill wc-pill--ok',
      'Termine': 'wc-pill wc-pill--ok',
      'A confirmer': 'wc-pill wc-pill--warn',
      'En attente': 'wc-pill wc-pill--warn',
      'Annulé': 'wc-pill wc-pill--danger',
      'Annule': 'wc-pill wc-pill--danger',
      'Absent': 'wc-pill wc-pill--danger'
    };

    type DaySlot = {
      time: string;
      isFree: boolean;
      card?: EventCard;
      motif: string;
      duration: string;
      statusLabel: string;
      statusClass: string;
      ariaLabel: string;
      sortMin: number;
    };

    const refDayLabel = FULL_DAY_FORMATTER.format(this.referenceDate());

    // Local start minute for every event of the day, sorted chronologically.
    const dayEvents = events
      .map((ev) => {
        const d = new Date(ev.start);
        return { ev, evMin: d.getHours() * 60 + d.getMinutes() };
      })
      .sort((a, b) => a.evMin - b.evMin);

    const buildEventRow = (ev: DashboardEvent, evMin: number): DaySlot => {
      const card = this.buildEventCard(ev, new Date(ev.start), s, selectedCals);
      const statusLabel = appointmentStatusLabel(ev);
      const h = Math.floor(evMin / 60);
      const min = ((evMin % 60) + 60) % 60;
      return {
        time: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`,
        isFree: false,
        card: ev.isPrivate ? { ...card, patientLabel: ev.privateReason || 'Privé' } : card,
        motif: ev.reason,
        duration: `${sessionMin}\u00a0min`,
        statusLabel,
        statusClass: statusClasses[ev.status] ?? 'wc-pill wc-pill--neutral',
        // Une absence ou un retard est déjà dans le libellé commun aux vues.
        ariaLabel: card.ariaLabel + (attendanceMark(ev) ? '' : `, ${statusLabel}`),
        sortMin: evMin
      };
    };

    const consumed = new Set<number>();
    const rows: DaySlot[] = [];

    // Walk the open-hour grid: an empty grid slot renders a free row; a slot that
    // contains one or more appointments renders one booked row per appointment
    // (so double-booked or sub-session-length appointments are never merged away).
    for (const interval of intervals) {
      for (let m = interval.start; m < interval.end; m += sessionMin) {
        const slotEndMin = m + sessionMin;
        const inSlot: number[] = [];
        dayEvents.forEach((de, idx) => {
          if (!consumed.has(idx) && de.evMin >= m && de.evMin < slotEndMin) inSlot.push(idx);
        });

        if (inSlot.length === 0) {
          const h = Math.floor(m / 60);
          const min = m % 60;
          const time = `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
          rows.push({
            time,
            isFree: true, motif: '', duration: '',
            statusLabel: '', statusClass: '',
            ariaLabel: `Créer un rendez-vous le ${refDayLabel} à ${time}`,
            sortMin: m
          });
        } else {
          for (const idx of inSlot) {
            consumed.add(idx);
            rows.push(buildEventRow(dayEvents[idx].ev, dayEvents[idx].evMin));
          }
        }
      }
    }

    // Appointments falling outside every open interval (before/after hours or in a
    // closed gap) must still be shown — append them, then order the whole list by time.
    dayEvents.forEach((de, idx) => {
      if (!consumed.has(idx)) {
        consumed.add(idx);
        rows.push(buildEventRow(de.ev, de.evMin));
      }
    });

    rows.sort((a, b) => a.sortMin - b.sortMin);
    return rows;
  });

  // ── Day view: summary sidebar ─────────────────────────────────────────────────

  readonly dayViewSummary = computed((): { consultations: number; freeSlots: number; fillRate: number; fillWidth: string } | null => {
    if (this.viewMode() !== 'day') return null;

    const slots = this.dayViewSlots();
    if (slots.length === 0) return null;

    const consultations = slots.filter((s) => !s.isFree).length;
    const freeSlots = slots.filter((s) => s.isFree).length;
    const fillRate = Math.round((consultations / slots.length) * 100);

    return { consultations, freeSlots, fillRate, fillWidth: `${fillRate}%` };
  });

  // ── Sélection d'une plage de créneaux à la souris ─────────────────────────
  // Au clavier, la même plage se saisit dans la fenêtre de création (champ « Jusqu'à »).

  onSlotMouseDown(day: string, index: number, event: MouseEvent): void {
    if (event.button === 0) {
      this.slotDrag.set({ day, from: index, to: index });
    }
  }

  onSlotMouseEnter(day: string, index: number): void {
    const drag = this.slotDrag();
    if (drag && drag.day === day && drag.to !== index) {
      this.slotDrag.set({ ...drag, to: index });
    }
  }

  isSlotInDrag(day: string, index: number): boolean {
    const drag = this.slotDrag();
    return !!drag && drag.day === day && drag.from !== drag.to
      && index >= Math.min(drag.from, drag.to) && index <= Math.max(drag.from, drag.to);
  }

  @HostListener('document:mouseup')
  onSlotDragEnd(): void {
    const drag = this.slotDrag();
    this.slotDrag.set(null);
    // Un seul créneau : c'est un clic ordinaire, traité par (click).
    if (!drag || drag.from === drag.to) return;
    const slots = this.timeSlots();
    const first = Math.min(drag.from, drag.to);
    const last = Math.max(drag.from, drag.to);
    const [h, m] = slots[last].split(':').map(Number);
    const endMin = h * 60 + m + this.settings().slotDurationMinutes;
    const endTime = `${String(Math.floor(endMin / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`;
    this.slotRangeSelect.emit({ date: drag.day, startTime: slots[first], endTime });
  }

  selectDayViewDate(date: Date): void {
    this.referenceDate.set(date);
  }

  emitFreeSlotClick(dateOrStr: Date | string, time: string | null): void {
    const date = typeof dateOrStr === 'string' ? dateOrStr : this.toDateStr(dateOrStr);
    this.freeSlotClick.emit({ date, time });
  }

  private toDateStr(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
}
