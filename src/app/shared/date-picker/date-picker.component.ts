import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  Input,
  afterNextRender,
  computed,
  forwardRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

/** Supported picker modes. */
export type DatePickerMode = 'date' | 'month' | 'year' | 'datetime' | 'flexible';

/** Replaces NgbDateStruct — same shape, no ng-bootstrap dependency. */
export interface DateBound {
  year: number;
  month: number;
  day: number;
}

/** A cell in the day grid. */
interface DayCell {
  day: number;
  month: number;
  year: number;
  isOtherMonth: boolean;
  /** Clé 'aaaa-m-j' (attribut data-date, cible du focus clavier). */
  key: string;
  /** Date en toutes lettres pour les lecteurs d'écran (« mardi 8 décembre 2026 »). */
  label: string;
}

/** Date complète en toutes lettres (fr-FR). */
const LONG_DATE = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const LONG_MONTH = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric' });

function makeCell(year: number, month: number, day: number, isOtherMonth: boolean): DayCell {
  return {
    day,
    month,
    year,
    isOtherMonth,
    key: `${year}-${month}-${day}`,
    label: LONG_DATE.format(new Date(year, month - 1, day)),
  };
}

/** Compteur d'instances : identifiants uniques pour les liaisons ARIA. */
let nextUid = 0;

const MONTHS = [
  { value: 1,  label: 'Jan' },
  { value: 2,  label: 'Fév' },
  { value: 3,  label: 'Mar' },
  { value: 4,  label: 'Avr' },
  { value: 5,  label: 'Mai' },
  { value: 6,  label: 'Jun' },
  { value: 7,  label: 'Jul' },
  { value: 8,  label: 'Aoû' },
  { value: 9,  label: 'Sep' },
  { value: 10, label: 'Oct' },
  { value: 11, label: 'Nov' },
  { value: 12, label: 'Déc' },
];

const MONTHS_LONG = [
  'Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
  'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre',
];

const YEAR_PAGE = 12;

/**
 * Versatile date picker supporting five modes:
 *  - 'date'     – day/month/year;  value = 'YYYY-MM-DD'     | null
 *  - 'month'    – month/year;      value = 'YYYY-MM'         | null
 *  - 'year'     – year only;       value = 'YYYY'            | null
 *  - 'datetime' – day + time;      value = 'YYYY-MM-DDTHH:mm'| null
 *  - 'flexible' – year/month/day;  value depends on granularity
 *
 * Works as a ControlValueAccessor — use with formControlName or [formControl].
 */
@Component({
  selector: 'app-date-picker',
  standalone: true,
  imports: [],
  templateUrl: './date-picker.component.html',
  styleUrl: './date-picker.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => DatePickerComponent),
      multi: true,
    },
  ],
})
export class DatePickerComponent implements ControlValueAccessor {
  @Input() id?: string;
  @Input() placeholder?: string;
  @Input() maxDate?: DateBound;
  @Input() minDate?: DateBound;
  @Input() mode: DatePickerMode = 'date';
  /**
   * Mode flexible : « Valider » garde ce qui a été choisi, même sans aller jusqu'au jour (année seule,
   * ou mois et année). À réserver aux champs qui savent enregistrer une date incomplète.
   */
  @Input() acceptPartial = false;
  @Input() timeStep = 5;
  /** Nom accessible de secours quand aucun <label for> ne vise ce champ. */
  @Input() ariaLabel?: string;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly triggerRef = viewChild<ElementRef<HTMLButtonElement>>('trigger');
  private readonly popupRef = viewChild<ElementRef<HTMLElement>>('popup');

  /** Identifiant unique de l'instance (liaisons aria-labelledby / describedby). */
  readonly uid = `os-dp-${++nextUid}`;

  /** Id du <label> externe relié au déclencheur (null = libellé de secours). */
  private readonly externalLabelId = signal<string | null>(null);

  /** Nom accessible du déclencheur : libellé + date choisie. */
  readonly labelledBy = computed(
    () => `${this.externalLabelId() ?? this.uid + '-label'} ${this.uid}-value`
  );

  /**
   * Id du bouton déclencheur. L'id fourni par l'appelant reste porté par
   * l'élément hôte (les tests et les styles s'y accrochent) : le bouton prend
   * donc « <id>-trigger » et le <label for="<id>"> est redirigé vers lui.
   */
  get triggerId(): string {
    return `${this.id || this.uid}-trigger`;
  }

  constructor() {
    afterNextRender(() => this.linkLabel());
  }

  // ── Constants exposed to template ──────────────────────────────────────────
  readonly months = MONTHS;
  readonly monthsLong = MONTHS_LONG;

  readonly today: DateBound = (() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
  })();

  readonly hourOptions = Array.from({ length: 24 }, (_, i) => i);
  readonly minuteOptions = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

  // ── CVA state ──────────────────────────────────────────────────────────────
  readonly isDisabled  = signal(false);
  readonly isPanelOpen = signal(false);
  readonly displayValue = signal('');
  /** Valeur lue par les lecteurs d'écran (date en toutes lettres). */
  readonly spokenValue = signal('aucune date choisie');
  /** Message d'erreur de la saisie au clavier. */
  readonly typedError = signal('');

  /** Jour portant le focus clavier dans la grille. */
  readonly focusDay = signal<DateBound>(this.today);

  // ── Panel navigation ───────────────────────────────────────────────────────
  readonly panelYear      = signal(new Date().getFullYear());
  readonly panelMonth     = signal(new Date().getMonth() + 1);
  readonly panelYearStart = signal(Math.floor(new Date().getFullYear() / YEAR_PAGE) * YEAR_PAGE);

  // ── Flexible mode: active tab ──────────────────────────────────────────────
  readonly flexGran = signal<'year' | 'month' | 'day'>('day');

  // ── Pending selection (before Valider) ────────────────────────────────────
  readonly pendingY    = signal<number | null>(null);
  readonly pendingM    = signal<number | null>(null);
  readonly pendingD    = signal<number | null>(null);
  readonly pendingHour = signal(8);
  readonly pendingMin  = signal(0);

  // ── Computed ───────────────────────────────────────────────────────────────
  readonly visibleYears = computed(() =>
    Array.from({ length: YEAR_PAGE }, (_, i) => this.panelYearStart() + i)
  );

  readonly yearRangeLabel = computed(() =>
    `${this.panelYearStart()} – ${this.panelYearStart() + YEAR_PAGE - 1}`
  );

  readonly panelLabel = computed(() => {
    const gran = this.effectiveGran();
    if (gran === 'day')   return `${MONTHS_LONG[this.panelMonth() - 1]} ${this.panelYear()}`;
    if (gran === 'month') return `${this.panelYear()}`;
    return this.yearRangeLabel();
  });

  readonly panelDays = computed((): DayCell[] => {
    const year  = this.panelYear();
    const month = this.panelMonth();

    const firstDate   = new Date(year, month - 1, 1);
    const daysInMonth = new Date(year, month, 0).getDate();

    // Convert getDay() (0=Sun…6=Sat) to Monday-first offset (0=Mon…6=Sun)
    let startOffset = firstDate.getDay() - 1;
    if (startOffset < 0) startOffset = 6;

    const cells: DayCell[] = [];

    // Leading cells from previous month
    const prevMonthDays = new Date(year, month - 1, 0).getDate();
    const prevMonth = month === 1 ? 12 : month - 1;
    const prevYear  = month === 1 ? year - 1 : year;
    for (let i = startOffset - 1; i >= 0; i--) {
      cells.push(makeCell(prevYear, prevMonth, prevMonthDays - i, true));
    }

    // Current month days
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push(makeCell(year, month, d, false));
    }

    // Trailing cells from next month
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear  = month === 12 ? year + 1 : year;
    const totalCells = Math.ceil(cells.length / 7) * 7;
    let d = 1;
    while (cells.length < totalCells) {
      cells.push(makeCell(nextYear, nextMonth, d++, true));
    }

    return cells;
  });

  /** Seul jour atteignable par Tab (les autres le sont avec les flèches). */
  readonly tabbableDayKey = computed((): string | null => {
    const cells = this.panelDays().filter((c) => !c.isOtherMonth && !this.isDayDisabled(c));
    const f = this.focusDay();
    const hit = cells.find((c) => c.year === f.year && c.month === f.month && c.day === f.day);
    return (hit ?? cells[0])?.key ?? null;
  });

  readonly prevLabel = computed(() => {
    const gran = this.effectiveGran();
    if (gran === 'day') return 'Mois précédent';
    if (gran === 'month') return 'Année précédente';
    return 'Années précédentes';
  });

  readonly nextLabel = computed(() => {
    const gran = this.effectiveGran();
    if (gran === 'day') return 'Mois suivant';
    if (gran === 'month') return 'Année suivante';
    return 'Années suivantes';
  });

  /** Computed signals for template grid visibility */
  readonly showingDayGrid = computed(() => {
    const gran = this.effectiveGran();
    return gran === 'day';
  });

  readonly showingMonthGrid = computed(() => {
    const gran = this.effectiveGran();
    return gran === 'month';
  });

  readonly showingYearGrid = computed(() => {
    const gran = this.effectiveGran();
    return gran === 'year';
  });

  // ── Private CVA callbacks ──────────────────────────────────────────────────
  private _value: string | null = null;
  private onChange: (v: string | null) => void = () => {};
  private onTouched: () => void = () => {};

  // ── Placeholder ────────────────────────────────────────────────────────────
  get computedPlaceholder(): string {
    if (this.placeholder != null) return this.placeholder;
    if (this.mode === 'month')    return 'mm/aaaa';
    if (this.mode === 'year')     return 'aaaa';
    if (this.mode === 'datetime') return 'jj/mm/aaaa hh:mm';
    if (this.mode === 'flexible') return 'jj/mm/aaaa, mm/aaaa ou aaaa';
    return 'jj/mm/aaaa';
  }

  /** Exemple affiché dans le champ de saisie directe. */
  get typedPlaceholder(): string {
    return this.mode === 'flexible' ? 'jj/mm/aaaa, mm/aaaa ou aaaa…' : 'jj/mm/aaaa…';
  }

  // ── Accessibilité : libellé externe ────────────────────────────────────────
  /**
   * Relie le <label> de l'appelant au bouton déclencheur : <label for="<id>">
   * ou, à défaut, le <label> sans « for » placé juste avant le composant.
   * Cliquer le libellé ouvre alors le calendrier et le lecteur d'écran annonce
   * « libellé + date ». Sans effet si déjà relié.
   */
  linkLabel(): void {
    if (this.externalLabelId()) return;
    const el = this.host.nativeElement;
    const root = el.getRootNode() as Document | ShadowRoot;
    let label: HTMLLabelElement | null = null;
    if (this.id && typeof root.querySelector === 'function') {
      label = root.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(this.id)}"]`);
    }
    if (!label) {
      const prev = el.previousElementSibling;
      if (prev instanceof HTMLLabelElement && !prev.htmlFor && !prev.control) label = prev;
    }
    if (!label) return;
    if (!label.id) label.id = `${this.uid}-ext-label`;
    label.htmlFor = this.triggerId;
    this.externalLabelId.set(label.id);
  }

  // ── Utility ────────────────────────────────────────────────────────────────
  pad(n: number): string {
    return String(n).padStart(2, '0');
  }

  private effectiveGran(): 'day' | 'month' | 'year' {
    if (this.mode === 'year')  return 'year';
    if (this.mode === 'month') return 'month';
    if (this.mode === 'flexible') return this.flexGran();
    // 'date' and 'datetime' always show day grid
    return 'day';
  }

  // ── Panel open/close ────────────────────────────────────────────────────────
  openPanel(): void {
    if (this.isDisabled()) return;

    const val = this._value;

    // Initialise pending state from current value
    if (val) {
      if (this.mode === 'datetime') {
        const tIdx = val.indexOf('T');
        const datePart = tIdx >= 0 ? val.substring(0, tIdx) : val;
        const timePart = tIdx >= 0 ? val.substring(tIdx + 1, tIdx + 6) : '';
        const parts = datePart.split('-');
        this.pendingY.set(Number(parts[0]) || null);
        this.pendingM.set(Number(parts[1]) || null);
        this.pendingD.set(Number(parts[2]) || null);
        if (timePart) {
          const [h, m] = timePart.split(':');
          this.pendingHour.set(Number(h) || 0);
          this.pendingMin.set(Number(m) || 0);
        }
        if (this.pendingY() && this.pendingM()) {
          this.panelYear.set(this.pendingY()!);
          this.panelMonth.set(this.pendingM()!);
        }
      } else if (this.mode === 'flexible') {
        this._syncFlexFromValue(val);
        this._syncPendingFromValue(val);
      } else {
        this._syncPendingFromValue(val);
      }
    } else {
      // Reset pending
      const now = new Date();
      this.pendingY.set(null);
      this.pendingM.set(null);
      this.pendingD.set(null);
      this.pendingHour.set(8);
      this.pendingMin.set(0);
      // Reset panel to current month/year
      this.panelYear.set(now.getFullYear());
      this.panelMonth.set(now.getMonth() + 1);
      this.panelYearStart.set(Math.floor(now.getFullYear() / YEAR_PAGE) * YEAR_PAGE);
      if (this.mode === 'flexible') {
        this.flexGran.set('day');
      }
    }

    this.typedError.set('');
    this.syncFocusDayToPanel(this.pendingD());
    this.isPanelOpen.set(true);
    this.onTouched();
    this.focusActiveCell();
  }

  cancelSelection(): void {
    this.closePanel();
  }

  /** Ferme le calendrier et rend le focus au bouton déclencheur. */
  private closePanel(): void {
    if (!this.isPanelOpen()) return;
    this.isPanelOpen.set(false);
    this.triggerRef()?.nativeElement.focus();
  }

  confirmSelection(): void {
    let value: string | null = null;

    if (this.mode === 'date') {
      if (this.pendingY() && this.pendingM() && this.pendingD()) {
        value = `${this.pendingY()}-${this.pad(this.pendingM()!)}-${this.pad(this.pendingD()!)}`;
      }
    } else if (this.mode === 'datetime') {
      if (this.pendingY() && this.pendingM() && this.pendingD()) {
        value = `${this.pendingY()}-${this.pad(this.pendingM()!)}-${this.pad(this.pendingD()!)}T${this.pad(this.pendingHour())}:${this.pad(this.pendingMin())}`;
      }
    } else if (this.mode === 'flexible') {
      let gran = this.flexGran();
      if (this.acceptPartial) {
        if (gran === 'day' && !this.pendingD()) gran = 'month';
        if (gran === 'month' && !this.pendingM()) gran = 'year';
      }
      if (gran === 'year' && this.pendingY()) {
        value = `${this.pendingY()}`;
      } else if (gran === 'month' && this.pendingY() && this.pendingM()) {
        value = `${this.pendingY()}-${this.pad(this.pendingM()!)}`;
      } else if (gran === 'day' && this.pendingY() && this.pendingM() && this.pendingD()) {
        value = `${this.pendingY()}-${this.pad(this.pendingM()!)}-${this.pad(this.pendingD()!)}`;
      }
    } else if (this.mode === 'month') {
      if (this.pendingY() && this.pendingM()) {
        value = `${this.pendingY()}-${this.pad(this.pendingM()!)}`;
      }
    } else if (this.mode === 'year') {
      if (this.pendingY()) {
        value = `${this.pendingY()}`;
      }
    }

    if (value) {
      this._value = value;
      this.onChange(value);
      this.syncDisplayValue(value);
    }

    this.closePanel();
  }

  // ── Day grid actions ───────────────────────────────────────────────────────
  selectDay(cell: DayCell): void {
    if (cell.isOtherMonth) {
      this.panelYear.set(cell.year);
      this.panelMonth.set(cell.month);
      this.focusDay.set({ year: cell.year, month: cell.month, day: cell.day });
      this.focusActiveCell();
      return;
    }
    if (this.isDayDisabled(cell)) return;
    this.focusDay.set({ year: cell.year, month: cell.month, day: cell.day });
    this.pendingY.set(cell.year);
    this.pendingM.set(cell.month);
    this.pendingD.set(cell.day);
  }

  // ── Month grid actions ─────────────────────────────────────────────────────
  selectMonth(month: number): void {
    if (this.isMonthDisabled(month)) return;
    this.pendingM.set(month);
    this.pendingY.set(this.panelYear());

    if (this.mode === 'flexible') {
      if (this.acceptPartial) this.pendingD.set(null); // le jour d'avant ne vaut plus pour ce mois
      this.flexGran.set('day');
      this.panelMonth.set(month);
      this.syncFocusDayToPanel(this.pendingD());
      this.focusActiveCell();
    } else if (this.mode === 'month') {
      this.confirmSelection();
    }
  }

  // ── Year grid actions ──────────────────────────────────────────────────────
  selectYear(year: number): void {
    if (this.isYearDisabled(year)) return;
    this.pendingY.set(year);
    this.panelYear.set(year);

    if (this.mode === 'flexible') {
      if (this.acceptPartial) {
        this.pendingM.set(null);
        this.pendingD.set(null);
      }
      this.flexGran.set('month');
      this.focusActiveCell();
    } else if (this.mode === 'year') {
      this.confirmSelection();
    }
  }

  // ── Navigation ─────────────────────────────────────────────────────────────
  prevPanel(): void {
    const gran = this.effectiveGran();
    if (gran === 'day') {
      const m = this.panelMonth();
      if (m === 1) {
        this.panelMonth.set(12);
        this.panelYear.update(y => y - 1);
      } else {
        this.panelMonth.update(m => m - 1);
      }
      this.syncFocusDayToPanel(this.focusDay().day);
    } else if (gran === 'month') {
      this.panelYear.update(y => y - 1);
    } else if (gran === 'year') {
      this.panelYearStart.update(s => s - YEAR_PAGE);
    }
  }

  nextPanel(): void {
    const gran = this.effectiveGran();
    if (gran === 'day') {
      const m = this.panelMonth();
      if (m === 12) {
        this.panelMonth.set(1);
        this.panelYear.update(y => y + 1);
      } else {
        this.panelMonth.update(m => m + 1);
      }
      this.syncFocusDayToPanel(this.focusDay().day);
    } else if (gran === 'month') {
      this.panelYear.update(y => y + 1);
    } else if (gran === 'year') {
      this.panelYearStart.update(s => s + YEAR_PAGE);
    }
  }

  // ── Clavier ────────────────────────────────────────────────────────────────
  /** Échap ferme ; Tab reste dans la fenêtre du calendrier (fenêtre modale). */
  onPopupKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      // Ne pas fermer aussi une éventuelle fenêtre modale parente.
      event.preventDefault();
      event.stopPropagation();
      this.cancelSelection();
      return;
    }
    if (event.key !== 'Tab') return;
    const popup = this.popupRef()?.nativeElement;
    if (!popup) return;
    const focusables = Array.from(
      popup.querySelectorAll<HTMLElement>(
        'button:not(:disabled):not([tabindex="-1"]), select:not(:disabled), input:not(:disabled)'
      )
    );
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === popup)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /**
   * Grille des jours : flèches = jour / semaine, Début / Fin = lundi / dimanche,
   * Page préc. / suiv. = mois (avec Maj : année), Entrée = choisir.
   */
  onDayGridKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const key = target?.getAttribute?.('data-date');
    if (!key) return;
    const [y, m, d] = key.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    const weekday = (date.getDay() + 6) % 7; // 0 = lundi

    switch (event.key) {
      case 'ArrowLeft':  date.setDate(d - 1); break;
      case 'ArrowRight': date.setDate(d + 1); break;
      case 'ArrowUp':    date.setDate(d - 7); break;
      case 'ArrowDown':  date.setDate(d + 7); break;
      case 'Home':       date.setDate(d - weekday); break;
      case 'End':        date.setDate(d + (6 - weekday)); break;
      case 'PageUp':
      case 'PageDown': {
        const step = (event.shiftKey ? 12 : 1) * (event.key === 'PageUp' ? -1 : 1);
        const first = new Date(y, m - 1 + step, 1);
        const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
        date.setFullYear(first.getFullYear(), first.getMonth(), Math.min(d, days));
        break;
      }
      case 'Enter': {
        // Entrée choisit le jour et valide (sauf s'il reste l'heure à régler).
        event.preventDefault();
        const cell = makeCell(y, m, d, y !== this.panelYear() || m !== this.panelMonth());
        if (this.isDayDisabled(cell)) return;
        this.selectDay(cell);
        if (!cell.isOtherMonth && this.mode !== 'datetime') this.confirmSelection();
        return;
      }
      default:
        return;
    }

    event.preventDefault();
    const next = this.clampToBounds({
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
    });
    this.focusDay.set(next);
    this.panelYear.set(next.year);
    this.panelMonth.set(next.month);
    this.focusActiveCell();
  }

  /** Grilles des mois et des années : flèches, Début / Fin, Page préc. / suiv. */
  onCellGridKeydown(event: KeyboardEvent): void {
    const grid = event.currentTarget as HTMLElement;
    const cells = Array.from(grid.querySelectorAll<HTMLButtonElement>('button'));
    const index = cells.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;

    let step = 0;
    switch (event.key) {
      case 'ArrowLeft':  step = -1; break;
      case 'ArrowRight': step = 1; break;
      case 'ArrowUp':    step = -3; break;
      case 'ArrowDown':  step = 3; break;
      case 'Home':       step = -index; break;
      case 'End':        step = cells.length - 1 - index; break;
      case 'PageUp':
        event.preventDefault();
        this.prevPanel();
        this.focusActiveCell();
        return;
      case 'PageDown':
        event.preventDefault();
        this.nextPanel();
        this.focusActiveCell();
        return;
      default:
        return;
    }

    event.preventDefault();
    const next = cells[index + step];
    if (next && !next.disabled) next.focus();
  }

  /** Saisie directe : jj/mm/aaaa (et mm/aaaa ou aaaa en mode flexible). */
  commitTyped(input: HTMLInputElement, confirm: boolean): void {
    const raw = input.value.trim();
    if (!raw) {
      this.typedError.set('');
      if (confirm) this.confirmSelection();
      return;
    }

    const example = 'Saisissez la date sous la forme jj/mm/aaaa, par exemple 08/12/1956.';
    let parts: number[];
    if (/^\d{8}$/.test(raw)) {
      parts = [Number(raw.slice(0, 2)), Number(raw.slice(2, 4)), Number(raw.slice(4))];
    } else if (/^\d{1,4}([\/.\-\s]+\d{1,4}){0,2}$/.test(raw)) {
      parts = raw.split(/[\/.\-\s]+/).map(Number);
    } else {
      this.typedError.set(example);
      return;
    }

    const flexible = this.mode === 'flexible';
    let year: number;
    let month: number | null = null;
    let day: number | null = null;
    if (parts.length === 3) {
      [day, month, year] = parts;
    } else if (flexible && parts.length === 2) {
      [month, year] = parts;
    } else if (flexible && parts.length === 1) {
      [year] = parts;
    } else {
      this.typedError.set(example);
      return;
    }

    const probe = new Date(year, (month ?? 1) - 1, day ?? 1);
    const valid =
      year >= 1000 &&
      year <= 9999 &&
      probe.getFullYear() === year &&
      probe.getMonth() === (month ?? 1) - 1 &&
      probe.getDate() === (day ?? 1);
    if (!valid) {
      this.typedError.set(`Cette date n’existe pas. ${example}`);
      return;
    }

    const disabled =
      day != null && month != null
        ? this.isDayDisabled(makeCell(year, month, day, false))
        : month != null
          ? this.isMonthDisabledIn(year, month)
          : this.isYearDisabled(year);
    if (disabled) {
      this.typedError.set('Cette date n’est pas autorisée pour ce champ.');
      return;
    }

    this.typedError.set('');
    this.pendingY.set(year);
    this.pendingM.set(month);
    this.pendingD.set(day);
    this.panelYear.set(year);
    this.panelYearStart.set(Math.floor(year / YEAR_PAGE) * YEAR_PAGE);
    if (month != null) this.panelMonth.set(month);
    if (flexible) this.flexGran.set(day != null ? 'day' : month != null ? 'month' : 'year');
    if (day != null && month != null) this.focusDay.set({ year, month, day });

    if (confirm && this.mode !== 'datetime') {
      this.confirmSelection();
    } else if (day == null) {
      // La grille des jours (et ce champ) vient de disparaître : garder le focus.
      this.focusActiveCell();
    }
  }

  /** Place le focus clavier sur un jour du mois affiché. */
  private syncFocusDayToPanel(preferredDay: number | null): void {
    const year = this.panelYear();
    const month = this.panelMonth();
    const days = new Date(year, month, 0).getDate();
    const t = this.today;
    const fallback = t.year === year && t.month === month ? t.day : 1;
    this.focusDay.set({ year, month, day: Math.min(preferredDay ?? fallback, days) });
  }

  /** Ramène une date dans l'intervalle [minDate, maxDate]. */
  private clampToBounds(date: DateBound): DateBound {
    const rank = (b: DateBound) => b.year * 10000 + b.month * 100 + b.day;
    if (this.maxDate && rank(date) > rank(this.maxDate)) return { ...this.maxDate };
    if (this.minDate && rank(date) < rank(this.minDate)) return { ...this.minDate };
    return date;
  }

  /** Après le rendu, donne le focus à la cellule active de la grille affichée. */
  private focusActiveCell(): void {
    afterNextRender(
      () => {
        const popup = this.popupRef()?.nativeElement;
        if (!popup) return;
        const target =
          popup.querySelector<HTMLElement>('.os-dp-day[tabindex="0"]') ??
          popup.querySelector<HTMLElement>(
            '.os-dp-month-cell--selected:not(:disabled), .os-dp-year-cell--selected:not(:disabled)'
          ) ??
          popup.querySelector<HTMLElement>(
            '.os-dp-month-cell--current:not(:disabled), .os-dp-year-cell--current:not(:disabled)'
          ) ??
          popup.querySelector<HTMLElement>(
            '.os-dp-month-cell:not(:disabled), .os-dp-year-cell:not(:disabled)'
          ) ??
          popup;
        target.focus();
      },
      { injector: this.injector }
    );
  }

  // ── Selection state helpers ────────────────────────────────────────────────
  isDaySelected(cell: DayCell): boolean {
    return (
      this.pendingY() === cell.year &&
      this.pendingM() === cell.month &&
      this.pendingD() === cell.day
    );
  }

  isMonthSelected(month: number): boolean {
    return this.pendingY() === this.panelYear() && this.pendingM() === month;
  }

  isYearSelected(year: number): boolean {
    return this.pendingY() === year;
  }

  isToday(cell: DayCell): boolean {
    const t = this.today;
    return cell.year === t.year && cell.month === t.month && cell.day === t.day;
  }

  isCurrentMonth(month: number): boolean {
    const d = new Date();
    return d.getFullYear() === this.panelYear() && d.getMonth() + 1 === month;
  }

  isCurrentYear(year: number): boolean {
    return new Date().getFullYear() === year;
  }

  isDayDisabled(cell: DayCell): boolean {
    const max = this.maxDate;
    const min = this.minDate;
    if (max) {
      if (cell.year > max.year) return true;
      if (cell.year === max.year && cell.month > max.month) return true;
      if (cell.year === max.year && cell.month === max.month && cell.day > max.day) return true;
    }
    if (min) {
      if (cell.year < min.year) return true;
      if (cell.year === min.year && cell.month < min.month) return true;
      if (cell.year === min.year && cell.month === min.month && cell.day < min.day) return true;
    }
    return false;
  }

  isMonthDisabled(month: number): boolean {
    return this.isMonthDisabledIn(this.panelYear(), month);
  }

  private isMonthDisabledIn(year: number, month: number): boolean {
    const max = this.maxDate;
    const min = this.minDate;
    if (max) {
      if (year > max.year) return true;
      if (year === max.year && month > max.month) return true;
    }
    if (min) {
      if (year < min.year) return true;
      if (year === min.year && month < min.month) return true;
    }
    return false;
  }

  isYearDisabled(year: number): boolean {
    const max = this.maxDate;
    const min = this.minDate;
    if (max && year > max.year) return true;
    if (min && year < min.year) return true;
    return false;
  }

  // ── ControlValueAccessor ───────────────────────────────────────────────────
  writeValue(value: string | null): void {
    this._value = value ?? null;
    this.syncDisplayValue(value ?? null);

    if (value) {
      if (this.mode === 'flexible') {
        this._syncFlexFromValue(value);
      }
      this._syncPanelFromValue(value);
    }
  }

  registerOnChange(fn: (v: string | null) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.isDisabled.set(isDisabled);
    if (isDisabled) this.isPanelOpen.set(false);
  }

  // ── Private helpers ────────────────────────────────────────────────────────
  private syncDisplayValue(val: string | null): void {
    this.spokenValue.set(this.toSpokenValue(val));
    if (!val) {
      this.displayValue.set('');
      return;
    }

    if (this.mode === 'month') {
      const [y, m] = val.split('-');
      this.displayValue.set(y && m ? `${m.padStart(2, '0')}/${y}` : val);
    } else if (this.mode === 'year') {
      this.displayValue.set(val);
    } else if (this.mode === 'datetime') {
      const tIdx = val.indexOf('T');
      if (tIdx >= 0) {
        const datePart = val.substring(0, tIdx);
        const timePart = val.substring(tIdx + 1, tIdx + 6);
        const [y, m, d] = datePart.split('-');
        this.displayValue.set(
          y && m && d
            ? `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${y} ${timePart}`
            : val
        );
      } else {
        const [y, m, d] = val.split('-');
        this.displayValue.set(y && m && d ? `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${y}` : val);
      }
    } else if (this.mode === 'flexible') {
      const parts = val.split('-');
      if (parts.length === 1 && parts[0].length === 4) {
        this.displayValue.set(val);
      } else if (parts.length === 2) {
        this.displayValue.set(`${parts[1].padStart(2, '0')}/${parts[0]}`);
      } else if (parts.length === 3) {
        this.displayValue.set(
          `${parts[2].padStart(2, '0')}/${parts[1].padStart(2, '0')}/${parts[0]}`
        );
      }
    } else {
      // mode === 'date'
      const [y, m, d] = val.split('-');
      this.displayValue.set(y && m && d ? `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${y}` : val);
    }
  }

  /** Valeur en toutes lettres pour les lecteurs d'écran. */
  private toSpokenValue(val: string | null): string {
    if (!val) return 'aucune date choisie';
    const tIdx = val.indexOf('T');
    const datePart = tIdx >= 0 ? val.substring(0, tIdx) : val;
    const timePart = tIdx >= 0 ? val.substring(tIdx + 1, tIdx + 6) : '';
    const [y, m, d] = datePart.split('-').map(Number);
    if (!y) return val;
    if (!m) return String(y);
    if (!d) return LONG_MONTH.format(new Date(y, m - 1, 1));
    const spoken = LONG_DATE.format(new Date(y, m - 1, d));
    return timePart ? `${spoken} à ${timePart.replace(':', ' h ')}` : spoken;
  }

  /** Sync flexGran + panelYearStart from an existing value string. */
  private _syncFlexFromValue(val: string): void {
    const parts = val.split('-');
    if (parts.length === 1 && parts[0].length === 4) {
      const y = Number(parts[0]);
      if (!isNaN(y)) {
        this.panelYear.set(y);
        this.panelYearStart.set(Math.floor(y / YEAR_PAGE) * YEAR_PAGE);
        this.flexGran.set('year');
      }
    } else if (parts.length === 2) {
      const y = Number(parts[0]);
      const m = Number(parts[1]);
      if (!isNaN(y) && !isNaN(m)) {
        this.panelYear.set(y);
        this.panelMonth.set(m);
        this.panelYearStart.set(Math.floor(y / YEAR_PAGE) * YEAR_PAGE);
        this.flexGran.set('month');
      }
    } else if (parts.length === 3) {
      const y = Number(parts[0]);
      const m = Number(parts[1]);
      if (!isNaN(y) && !isNaN(m)) {
        this.panelYear.set(y);
        this.panelMonth.set(m);
        this.flexGran.set('day');
      }
    }
  }

  /** Initialise pendingY/M/D from a stored value string. */
  private _syncPendingFromValue(val: string): void {
    if (!val) return;
    const tIdx = val.indexOf('T');
    const datePart = tIdx >= 0 ? val.substring(0, tIdx) : val;
    const parts = datePart.split('-');

    if (parts[0]) this.pendingY.set(Number(parts[0]) || null);
    this.pendingM.set(Number(parts[1]) || null);
    this.pendingD.set(Number(parts[2]) || null);

    if (tIdx >= 0) {
      const timePart = val.substring(tIdx + 1, tIdx + 6);
      const [h, m] = timePart.split(':');
      this.pendingHour.set(Number(h) || 0);
      this.pendingMin.set(Number(m) || 0);
    }
  }

  /** Sync panel navigation signals from a stored value. */
  private _syncPanelFromValue(val: string): void {
    const tIdx = val.indexOf('T');
    const datePart = tIdx >= 0 ? val.substring(0, tIdx) : val;
    const parts = datePart.split('-');

    if (parts[0]) {
      const y = Number(parts[0]);
      if (!isNaN(y)) {
        this.panelYear.set(y);
        this.panelYearStart.set(Math.floor(y / YEAR_PAGE) * YEAR_PAGE);
      }
    }
    if (parts[1]) {
      const m = Number(parts[1]);
      if (!isNaN(m)) this.panelMonth.set(m);
    }
  }
}
