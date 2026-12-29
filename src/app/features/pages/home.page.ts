import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  Injector,
  OnDestroy,
  afterNextRender,
  computed,
  inject,
  signal
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { ApiService, BillingMonthlyRevenue } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { backupReminder } from '../../core/backup-reminder';
import { DashboardEvent, DashboardPayload, StatisticsAgeSexPoint, StatisticsChartResult, StatisticsMeasure, StatisticsSavedChart } from '../../core/api.types';
import { TopbarService } from '../../core/topbar.service';
import { appointmentStatusLabel } from '../../core/appointment-status';
import { localDay } from '../../core/local-day';
import { patientInitials } from '../../core/patient-name';
import { apiErrorMessage } from '../../core/system-update.service';
import { DEFAULT_HOME_LAYOUT, HOME_WIDGETS, HomeColumn, HomeLayout, HomeWidget, placeWidget, removeWidget } from './home-widgets';
import { StatisticsChart } from './statistics-chart';

type PendingPayment = DashboardPayload['pendingPayments'][number];
type PendingPaymentRow = PendingPayment & { amountLabel: string; dueDateLabel: string };

type AgeBracket = { label: string; femaleW: string; maleW: string; unknownW: string; total: number };

/** Small badge in the top-right of each KPI card */
type KpiBadge = {
  text: string;
  icon: string | null;
  cls: 'kpi-badge--ok' | 'kpi-badge--danger' | 'kpi-badge--neutral';
};

type TeamMember = {
  id: number;
  displayName: string;
  role: string;
  cabinet: string;
  retro: string | null; // null = don't show; '—' or 'XX%' when visible
  isYou: boolean;
};

type ChartWidget = { result: StatisticsChartResult; measure: StatisticsMeasure; multi: boolean };

const DAY_MS = 86_400_000;

@Component({
  selector: 'app-home-page',
  imports: [RouterLink, StatisticsChart],
  templateUrl: './home.page.html',
  styleUrl: './home.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class HomePage implements AfterViewInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly authService = inject(AuthService);
  private readonly topbar = inject(TopbarService);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly eurFormatter = new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0
  });

  readonly isLoading = signal(true);
  readonly greetingFirstName = signal('');
  readonly currentUserUsername = signal('');
  readonly todayEvents = signal<DashboardEvent[]>([]);
  readonly canCreateConsultation = computed(() => this.authService.hasPermission('create-consultation'));
  readonly canCreateAppointment = computed(() => this.authService.hasPermission('create-appointment') && this.authService.hasPermission('read-agenda'));
  readonly nextAppointment = signal<DashboardEvent | null>(null);
  readonly teamMembers = signal<TeamMember[]>([]);
  readonly agendaSessionMinutes = signal(60);
  /** Rappel de sauvegarde (administrateurs) ; vide : rien à rappeler. */
  readonly backupNotice = signal('');


  /* KPI counters (animated) */
  readonly kpiConsultationsToday = signal(0);
  readonly kpiUpcomingAppointments = signal(0);
  readonly kpiActivePatients = signal(0);
  readonly kpiMonthlyRevenue = signal(0);
  readonly kpiMonthlyRevenueLabel = computed(() =>
    new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(this.kpiMonthlyRevenue())
  );

  /* KPI trend badges */
  // Badge 1: today vs daily average of last 30 days (last complete month / 30)
  readonly kpiBadge1 = computed((): KpiBadge => this.computeTodayVs30dAvg());
  // Badge 2: fixed label showing the 7-day scope of the KPI
  readonly kpiBadge2 = computed((): KpiBadge => ({ text: '7 prochains jours', icon: 'fa-clock', cls: 'kpi-badge--neutral' }));
  // Badge 3: new patients acquired this month
  readonly kpiBadge3 = computed((): KpiBadge => this.computeNewPatientsThisMonth());
  // Badge 4: month-over-month consultation evolution
  readonly kpiBadge4 = computed((): KpiBadge => this.computeRevenueTrend());
  private readonly monthlyRevenue = signal<BillingMonthlyRevenue | null>(null);

  /* Pending payments */
  readonly pendingPayments = signal<DashboardPayload['pendingPayments']>([]);
  readonly pendingPaymentsPage = signal(1);
  private static readonly PAGE_SIZE = 5;

  readonly pendingTotalCount = computed(() => this.pendingPayments().length);
  readonly pendingTotalAmount = computed(() =>
    this.pendingPayments().reduce((sum, p) => sum + (p.amountEur ?? 0), 0)
  );
  readonly pendingBadgeLabel = computed(() => {
    const count = this.pendingTotalCount();
    const amount = this.pendingTotalAmount();
    if (count === 0) return '';
    const amountStr = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(amount);
    return `${count} · ${amountStr}`;
  });

  readonly pendingPaymentsTotalPages = computed(() =>
    Math.max(1, Math.ceil(this.pendingPayments().length / HomePage.PAGE_SIZE))
  );

  readonly pendingPaymentsPageItems = computed<PendingPaymentRow[]>(() => {
    const page = this.pendingPaymentsPage();
    const start = (page - 1) * HomePage.PAGE_SIZE;
    return this.pendingPayments()
      .slice(start, start + HomePage.PAGE_SIZE)
      .map((p) => ({
        ...p,
        amountLabel: this.eurFormatter.format(p.amountEur),
        dueDateLabel: this.formatDueAt(p.dueAt)
      }));
  });

  readonly hasPendingPaymentsPagination = computed(() => this.pendingPaymentsTotalPages() > 1);

  /* Consultations par mois : dessinées comme dans les statistiques, sans en demander le droit. */
  readonly monthlyChart = computed((): ChartWidget & { definition: { measure: string; dimension: string; split: null; display: 'bar' } } => {
    const points = this.pendingPayload()?.monthlyConsultations ?? [];
    const total = points.reduce((sum, { count }) => sum + count, 0);
    return {
      definition: { measure: 'consultations', dimension: 'time', split: null, display: 'bar' },
      measure: { id: 'consultations', label: 'Consultations', help: '', group: '', unit: 'count', additive: true, dimensions: [] },
      multi: false,
      result: {
        labels: points.map(({ month }) => month), series: [{ name: 'Consultations', values: points.map(({ count }) => count) }],
        previous: null, total, previousTotal: null, count: total, previousCount: 0, unfinished: true
      }
    };
  });

  /* Widgets : la disposition enregistrée, et son brouillon pendant qu'on la modifie. */
  private readonly savedLayout = signal<HomeLayout>(DEFAULT_HOME_LAYOUT);
  readonly draft = signal<HomeLayout | null>(null);
  readonly personalCharts = signal<StatisticsSavedChart[]>([]);
  readonly charts = signal<ReadonlyMap<string, ChartWidget>>(new Map());
  readonly chartsFailed = signal(false);
  readonly isSavingLayout = signal(false);
  readonly layoutError = signal('');
  readonly announcement = signal('');
  readonly dragged = signal<string | null>(null);
  readonly dropTarget = signal<{ column: HomeColumn; before: string | null } | null>(null);
  readonly columns: readonly HomeColumn[] = ['main', 'side'];

  /** Tous les widgets que la personne peut poser : ceux de la banque, puis ses graphiques des statistiques. */
  readonly availableWidgets = computed((): HomeWidget[] => {
    const withStatistics = this.authService.hasPermission('read-advanced-statistics');
    return [
      ...HOME_WIDGETS.filter(({ chart }) => withStatistics || !chart),
      ...this.personalCharts().map(({ id, title, definition, mine, author }): HomeWidget => ({
        id: `chart:${id}`, title, hint: mine ? 'Votre graphique des statistiques.' : `Graphique partagé par ${author}.`,
        icon: 'fa-chart-line', column: 'side', chart: definition
      }))
    ];
  });
  // Un widget enregistré mais indisponible (droit retiré, graphique supprimé) garde sa place sans s'afficher.
  readonly shownWidgets = computed((): Record<HomeColumn, HomeWidget[]> => {
    const known = new Map(this.availableWidgets().map((widget) => [widget.id, widget]));
    const { main, side } = this.draft() ?? this.savedLayout();
    const pick = (ids: string[]) => ids.flatMap((id) => known.get(id) ?? []);
    return { main: pick(main), side: pick(side) };
  });
  readonly bank = computed(() => {
    const { main, side } = this.draft() ?? this.savedLayout();
    return this.availableWidgets().filter(({ id }) => !main.includes(id) && !side.includes(id));
  });

  private readonly events = signal<DashboardEvent[]>([]);
  readonly recentPatients = computed(() => (this.pendingPayload()?.recentPatients ?? []).slice(0, 6));
  readonly upcomingEvents = computed(() => {
    const tomorrow = new Date();
    tomorrow.setHours(24, 0, 0, 0);
    const end = new Date(tomorrow.getTime() + 7 * DAY_MS);
    return this.events().filter(({ start, status }) => {
      const at = new Date(start);
      return at >= tomorrow && at < end && !this.isLost({ status });
    });
  });
  static readonly UPCOMING_ROWS = 8;
  readonly upcomingRows = computed(() => this.upcomingEvents().slice(0, HomePage.UPCOMING_ROWS));
  /** Rendez-vous manqué ou annulé depuis 30 jours, quand le patient n'est pas revenu depuis et n'a rien de prévu. */
  readonly recallEvents = computed(() => {
    const [now, since] = [Date.now(), Date.now() - 30 * DAY_MS];
    const lost = new Map<number, DashboardEvent>();
    for (const event of this.events()) {
      const at = new Date(event.start).getTime();
      if (event.isPrivate || at < since) continue;
      if (this.isLost(event)) {
        if (at <= now) lost.set(event.patientId, event);
      } else {
        lost.delete(event.patientId);
      }
    }
    return [...lost.values()].reverse();
  });

  /* Age/sex distribution — HTML bars */
  readonly ageBrackets = computed((): AgeBracket[] => {
    const p = this.pendingPayload();
    if (!p) return [];
    const pts = this.normalizeAgeSexPoints(p);
    if (pts.length === 0) return [];
    const maxTotal = Math.max(...pts.map((pt) => pt.totalCount), 1);
    return pts.filter((pt) => pt.label !== 'Non renseigne' || pt.totalCount > 0).map((pt) => ({
      label: pt.label,
      femaleW: `${((pt.femaleCount / maxTotal) * 100).toFixed(1)}%`,
      maleW: `${((pt.maleCount / maxTotal) * 100).toFixed(1)}%`,
      unknownW: `${((pt.unknownCount / maxTotal) * 100).toFixed(1)}%`,
      total: pt.totalCount
    }));
  });

  readonly hasAgeBrackets = computed(() => this.ageBrackets().some((b) => b.total > 0));

  private readonly pendingPayload = signal<DashboardPayload | null>(null);

  readonly todayLong = computed(() =>
    new Intl.DateTimeFormat('fr-FR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    }).format(new Date())
  );

  /** Label smart pour le prochain RDV : heure seule si aujourd'hui, sinon jour/date + heure */
  readonly nextAppointmentLabel = computed(() => {
    const ev = this.nextAppointment();
    if (!ev) return '';
    const start = new Date(ev.start);
    if (isNaN(start.getTime())) return this.formatTime(ev.start);

    const now = new Date();
    const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const evMidnight = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    const diffDays = Math.round((evMidnight.getTime() - todayMidnight.getTime()) / 86_400_000);

    const timeStr = start.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

    if (diffDays === 0) return timeStr;
    if (diffDays === 1) return `Demain · ${timeStr}`;
    if (diffDays < 7) {
      const dow = start.toLocaleDateString('fr-FR', { weekday: 'long' });
      return `${dow.charAt(0).toUpperCase() + dow.slice(1)} · ${timeStr}`;
    }
    const date = start.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
    return `${date} · ${timeStr}`;
  });

  async ngAfterViewInit(): Promise<void> {
    this.topbar.setPage('Accueil');
    await this.load();
  }

  /** Ouvre l'agenda avec la fenêtre « Nouveau rendez-vous ». */
  async newAppointment(): Promise<void> {
    await this.router.navigate(['/agenda']);
    this.topbar.requestNewAppointment();
  }

  ngOnDestroy(): void {
    this.topbar.clearPage();
  }

  /** Libellés renvoyés sans accent par le serveur : on les affiche en français correct. */
  displayLabel(value: string): string {
    const labels: Record<string, string> = {
      impayee: 'Impayée',
      payee: 'Payée',
      partiellement_payee: 'Payée en partie',
      annulee: 'Annulée',
      'Non renseigne': 'Non renseigné',
      admin: 'Administration',
      practitioner: 'Praticien·ne',
      assistant: 'Assistant·e',
      secretary: 'Secrétariat',
      accountant: 'Comptabilité'
    };
    return labels[value] ?? value;
  }

  formatTime(isoOrTime: string): string {
    if (!isoOrTime) return '';
    const dateStr = isoOrTime.includes('T') ? isoOrTime : `1970-01-01T${isoOrTime}`;
    const d = new Date(dateStr);
    return isNaN(d.getTime())
      ? isoOrTime
      : d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }

  formatDuration(minutes: number): string {
    if (minutes >= 60) {
      const h = Math.floor(minutes / 60);
      const m = minutes % 60;
      return m > 0 ? `${h}\u00a0h\u00a0${String(m).padStart(2, '0')}` : `${h}\u00a0h`;
    }
    return `${minutes}\u00a0min`;
  }

  formatDueAt(dueAt: string): string {
    if (!dueAt) return '';
    const d = new Date(dueAt);
    return isNaN(d.getTime())
      ? dueAt
      : d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  getEventInitials(patientName: string): string {
    return patientInitials(patientName);
  }

  getPractitionerInitials(name: string): string {
    return this.getEventInitials(name);
  }

  getStatusClass(status: string): string {
    const s = status?.toLowerCase() ?? '';
    if (s === 'termine' || s === 'réglé' || s === 'regle') return 'badge-ok';
    if (s === 'en attente' || s === 'a confirmer' || s === 'à confirmer') return 'badge-warn';
    if (s === 'annulé' || s === 'annule' || s === 'en retard') return 'badge-danger';
    return 'badge-neutral';
  }

  readonly getStatusLabel = appointmentStatusLabel;

  getPaymentStatusClass(status: string): string {
    const s = status?.toLowerCase() ?? '';
    if (s === 'regle' || s === 'réglé') return 'badge-ok';
    if (s === 'en attente') return 'badge-warn';
    if (s === 'en retard') return 'badge-danger';
    return 'badge-neutral';
  }

  goToPendingPaymentsPage(page: number): void {
    this.pendingPaymentsPage.set(Math.min(Math.max(page, 1), this.pendingPaymentsTotalPages()));
  }

  dayAndTime(iso: string): string {
    return new Date(iso).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  private isLost({ status }: Pick<DashboardEvent, 'status'>): boolean {
    return status === 'Annule' || status === 'Absent';
  }

  startEditing(): void {
    this.layoutError.set('');
    this.announcement.set('');
    this.draft.set(this.savedLayout());
    this.focusAfterRender('home-bank-title');
  }

  stopEditing(): void {
    this.draft.set(null);
    this.focusAfterRender('home-customize');
  }

  resetLayout(): void {
    this.draft.set(DEFAULT_HOME_LAYOUT);
    this.announcement.set('Disposition d’origine rétablie. Enregistrez pour la garder.');
  }

  addWidget({ id, title, column }: HomeWidget): void {
    this.updateDraft((layout) => placeWidget(layout, id, column, null), `${title}, ajouté en bas de la colonne ${column === 'main' ? 'large' : 'étroite'}.`);
    this.focusAfterRender('home-bank-title');
  }

  dropFromPage({ id, title }: HomeWidget): void {
    this.updateDraft((layout) => removeWidget(layout, id), `${title}, retiré de la page.`);
    this.focusAfterRender('home-bank-title');
  }

  /** Boutons Monter et Descendre : les mêmes gestes que la souris, au clavier et au doigt. */
  shift(widget: HomeWidget, column: HomeColumn, step: -1 | 1): void {
    const ids = this.shownWidgets()[column].map(({ id }) => id);
    const at = ids.indexOf(widget.id);
    const before = step === -1 ? ids[at - 1] : (ids[at + 2] ?? null);
    this.updateDraft((layout) => placeWidget(layout, widget.id, column, before), `${widget.title}, position ${at + 1 + step} sur ${ids.length}.`);
    this.focusAfterRender(`home-tile-${widget.id}`);
  }

  switchColumn(widget: HomeWidget, from: HomeColumn): void {
    const to: HomeColumn = from === 'main' ? 'side' : 'main';
    this.updateDraft((layout) => placeWidget(layout, widget.id, to, null), `${widget.title}, déplacé dans la colonne ${to === 'main' ? 'large' : 'étroite'}.`);
    this.focusAfterRender(`home-tile-${widget.id}`);
  }

  onDragStart(event: DragEvent, id: string): void {
    event.dataTransfer?.setData('text/plain', id);
    this.dragged.set(id);
  }

  /** Au-dessus d'une étiquette : avant elle dans sa moitié haute, après elle dans sa moitié basse. */
  onDragOver(event: DragEvent, column: HomeColumn, index: number | null): void {
    if (!this.dragged()) return;
    event.preventDefault();
    event.stopPropagation();
    const ids = this.shownWidgets()[column].map(({ id }) => id);
    let before: string | null = null;
    if (index !== null) {
      const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
      before = ids[event.clientY < box.top + box.height / 2 ? index : index + 1] ?? null;
    }
    const current = this.dropTarget();
    if (current?.column !== column || current.before !== before) this.dropTarget.set({ column, before });
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    const [id, target] = [this.dragged(), this.dropTarget()];
    if (id && target) this.updateDraft((layout) => placeWidget(layout, id, target.column, target.before), '');
    this.onDragEnd();
  }

  onDragEnd(): void {
    this.dragged.set(null);
    this.dropTarget.set(null);
  }

  async saveLayout(): Promise<void> {
    const layout = this.draft();
    if (!layout || this.isSavingLayout()) return;
    this.isSavingLayout.set(true);
    this.layoutError.set('');
    try {
      await this.api.saveHomeLayout(layout);
      this.savedLayout.set(layout);
      this.stopEditing();
      this.announcement.set('Votre page d’accueil est enregistrée.');
      void this.loadCharts();
    } catch (error) {
      this.layoutError.set(apiErrorMessage(error, 'La disposition n’a pas pu être enregistrée. Réessayez.'));
    } finally {
      this.isSavingLayout.set(false);
    }
  }

  private updateDraft(change: (layout: HomeLayout) => HomeLayout, message: string): void {
    this.draft.update((layout) => layout && change(layout));
    this.announcement.set(message);
  }

  private focusAfterRender(id: string): void {
    afterNextRender(() => document.getElementById(id)?.focus(), { injector: this.injector });
  }

  /** Une seule demande pour tous les graphiques posés sur la page, sur 12 mois. */
  private async loadCharts(): Promise<void> {
    const { main, side } = this.shownWidgets();
    const widgets = [...main, ...side].flatMap(({ id, chart }) => (chart ? [{ id, chart }] : []));
    if (widgets.length === 0) return;
    this.chartsFailed.set(false);
    const now = new Date();
    const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    try {
      const { catalog, charts } = await this.api.queryStatistics(
        { from: iso(new Date(now.getFullYear(), now.getMonth() - 11, 1)), to: iso(now), officeId: this.authService.activeOfficeId(), practitionerId: null },
        widgets.map(({ chart }) => chart)
      );
      this.charts.set(new Map(widgets.map(({ id, chart }, index) => [id, {
        result: charts[index],
        measure: catalog.measures.find((measure) => measure.id === chart.measure)!,
        multi: catalog.dimensions.find((dimension) => dimension.id === chart.dimension)?.multi ?? false
      }])));
    } catch {
      this.chartsFailed.set(true);
    }
  }

  private async load(): Promise<void> {
    try {
      const officeId = this.authService.activeOfficeId();
      const isAdmin = this.authService.role() === 'admin';

      const [dashboard, patientCount, billing, profile, teamData] = await Promise.all([
        // À rappeler et nouveaux patients du mois : 31 jours en arrière ; tout ce qui est à venir.
        this.api.getDashboard(officeId, { from: localDay(new Date(Date.now() - 31 * DAY_MS)) }),
        this.api.getPatientCount(),
        this.api.getBillingMonthlyRevenue(officeId),
        this.api.getMyUserProfile(),
        isAdmin ? this.api.getUsers() : this.api.getPractitioners()
      ]);

      this.greetingFirstName.set(profile.firstName || profile.username || '');
      const myUsername = profile.username || '';
      this.currentUserUsername.set(myUsername);

      // Build team rows — both AccessManagedUser (admin) and Practitioner have the needed fields now
      const members: TeamMember[] = (teamData as Array<{
        id: number; username: string; firstName?: string; lastName?: string;
        displayName?: string; role: string; cabinetName?: string; retrocessionPercent?: number;
      }>).map((u) => {
        const fullName = [u.firstName, u.lastName].filter(Boolean).join(' ');
        const displayName = u.displayName || fullName || u.username;
        const cabinet = u.cabinetName ?? '';
        const isYou = u.username === myUsername;
        let retro: string | null = null;
        if (isAdmin) {
          const pct = u.retrocessionPercent ?? 0;
          retro = isYou ? '—' : pct > 0 ? `${pct}\u00a0%` : '—';
        }
        return { id: u.id, displayName, role: u.role, cabinet, retro, isYou };
      });
      this.teamMembers.set(members);

      if (dashboard.agendaSettings?.defaultSessionDurationMinutes) {
        this.agendaSessionMinutes.set(dashboard.agendaSettings.defaultSessionDurationMinutes);
      }

      // Sort all events chronologically
      const allSorted = [...dashboard.events].sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''));

      this.events.set(allSorted);

      // ── Today's events — use LOCAL date to avoid UTC-day boundary issues ──
      const now = new Date();
      const todayDateStr = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0')
      ].join('-');

      const todayEvs = allSorted.filter((e) => {
        if (!e.start) return false;
        // ISO strings start with "YYYY-MM-DD"; time-only strings have no date prefix
        return e.start.includes('T')
          ? e.start.slice(0, 10) === todayDateStr
          : true; // time-only → treat as today (API may return relative times)
      });
      this.todayEvents.set(todayEvs);

      // Next upcoming appointment (any date, status not Termine)
      const nextEv = allSorted.find((e) => {
        const start = new Date(e.start);
        return !isNaN(start.getTime()) && start > now && e.status !== 'Termine' && !this.isLost(e);
      });
      this.nextAppointment.set(nextEv ?? null);

      // ── KPI values ──
      // "Consultations du jour" = all appointments scheduled for today
      const consultationsToday = todayEvs.length;

      // « Rendez-vous à venir » : les 7 prochains jours, comme l'annonce la case, sans les annulés.
      const rdvAVenir = allSorted.filter((e) => {
        const start = new Date(e.start);
        return start > now && start.getTime() < now.getTime() + 7 * DAY_MS && e.status !== 'Termine' && !this.isLost(e);
      }).length;

      const revenue = Math.round(Number(billing.amountCents ?? 0) / 100);
      this.monthlyRevenue.set(billing);

      const canBackUpAll = this.authService.role() === 'admin' || this.authService.isSuperAdmin();
      this.backupNotice.set(canBackUpAll ? backupReminder(dashboard.lastBackupAt, dashboard.backupReminderFrequency) : '');

      this.pendingPayments.set(dashboard.pendingPayments);
      this.pendingPaymentsPage.set(1);
      this.pendingPayload.set(dashboard);
      if (dashboard.homeLayout) this.savedLayout.set(dashboard.homeLayout);
      this.isLoading.set(false);

      afterNextRender(
        () => {
          this.animateKpi((v) => this.kpiConsultationsToday.set(v), consultationsToday);
          this.animateKpi((v) => this.kpiUpcomingAppointments.set(v), rdvAVenir);
          this.animateKpi((v) => this.kpiActivePatients.set(v), patientCount);
          this.animateKpi((v) => this.kpiMonthlyRevenue.set(v), revenue);
        },
        { injector: this.injector }
      );
    } catch {
      this.isLoading.set(false);
      return;
    }
    if (this.authService.hasPermission('read-advanced-statistics')) {
      this.personalCharts.set(await this.api.getStatisticsCharts(this.authService.activeOfficeId()).catch(() => []));
      await this.loadCharts();
    }
  }

  private animateKpi(setter: (v: number) => void, target: number, duration = 900): void {
    // Always call setter, even for 0, to ensure the signal reflects the loaded value
    const start = performance.now();
    if (target === 0) {
      setter(0);
      return;
    }
    const tick = (now: number) => {
      const progress = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      setter(Math.round(eased * target));
      if (progress < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  private computeTodayVs30dAvg(): KpiBadge {
    const monthly = this.pendingPayload()?.monthlyConsultations ?? [];
    // Need a completed month before the current one to estimate daily average
    if (monthly.length < 2) return { text: 'Moy. 30\u00a0j', icon: null, cls: 'kpi-badge--neutral' };
    // Use the second-to-last entry as the last complete month
    const lastCompleteCount = monthly[monthly.length - 2].count;
    const dailyAvg = lastCompleteCount / 30;
    const today = this.kpiConsultationsToday();
    const delta = today - Math.round(dailyAvg);
    if (dailyAvg === 0) return { text: 'Moy. 30\u00a0j', icon: null, cls: 'kpi-badge--neutral' };
    const sign = delta >= 0 ? '+' : '';
    return {
      text: `${sign}${delta} vs moy. 30\u00a0j`,
      icon: delta > 0 ? 'fa-arrow-up' : delta < 0 ? 'fa-arrow-down' : null,
      cls: delta > 0 ? 'kpi-badge--ok' : delta < 0 ? 'kpi-badge--danger' : 'kpi-badge--neutral'
    };
  }

  private computeNewPatientsThisMonth(): KpiBadge {
    const payload = this.pendingPayload();
    if (!payload) return { text: 'Nouveaux', icon: null, cls: 'kpi-badge--neutral' };
    const now = new Date();
    const currentMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const count = payload.events.filter(
      (e) => e.isNewPatient && e.start?.slice(0, 7) === currentMonthStr
    ).length;
    if (count === 0) return { text: 'Nouveaux', icon: null, cls: 'kpi-badge--neutral' };
    return {
      text: `+${count} ce mois`,
      icon: 'fa-arrow-up',
      cls: 'kpi-badge--ok'
    };
  }

  // Encaissé du mois à date, comparé à la même période du mois précédent (du 1er au même jour).
  private computeRevenueTrend(): KpiBadge {
    const revenue = this.monthlyRevenue();
    const prev = revenue?.previousToDateCents ?? 0;
    if (!revenue || prev <= 0) return { text: 'Ce mois', icon: null, cls: 'kpi-badge--neutral' };

    const delta = Math.round(((revenue.amountCents - prev) / prev) * 100);
    const sign = delta >= 0 ? '+' : '';
    const asOf = `${String(revenue.previousToDateDay).padStart(2, '0')}/${String(revenue.previousToDateMonth).padStart(2, '0')}`;
    return {
      text: `${sign}${delta}\u00a0% vs au ${asOf}`,
      icon: delta > 0 ? 'fa-arrow-up' : delta < 0 ? 'fa-arrow-down' : null,
      cls: delta > 0 ? 'kpi-badge--ok' : delta < 0 ? 'kpi-badge--danger' : 'kpi-badge--neutral'
    };
  }

  private normalizeAgeSexPoints(payload: DashboardPayload): StatisticsAgeSexPoint[] {
    const pts = payload.patientsByAgeRangeAndSex ?? [];
    if (pts.length > 0) return pts;
    return payload.patientsByAgeRange.map((pt) => ({
      label: pt.label,
      femaleCount: 0,
      maleCount: 0,
      unknownCount: pt.count,
      totalCount: pt.count
    }));
  }
}
