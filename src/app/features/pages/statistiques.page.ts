import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  OnDestroy,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart as ChartJs,
  DoughnutController,
  Filler,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip
} from 'chart.js';

import {
  DistributionPoint,
  StatisticsAgeSexPoint,
  StatisticsAntecedentRankItem,
  StatisticsCityRankItem,
  StatisticsConsultationReasonRankItem,
  StatisticsGranularity,
  StatisticsPatientRankItem,
  StatisticsPayload,
  StatisticsReferralRankItem,
  StatisticsScopeMode,
  StatisticsValuePoint,
  StatisticsYearSeries
} from '../../core/api.types';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';

type StatisticsCardId =
  | 'patients-sex'
  | 'patients-age'
  | 'patients-followed'
  | 'patients-missed'
  | 'patients-reasons'
  | 'patients-cities'
  | 'patients-antecedents'
  | 'patients-referrals'
  | 'consultations-evolution'
  | 'consultations-monthly'
  | 'consultations-type'
  | 'consultations-users'
  | 'payments-revenue-evolution'
  | 'payments-revenue-monthly'
  | 'payments-profit-evolution'
  | 'payments-profit-monthly'
  | 'payments-methods'
  | 'user-revenue-evolution'
  | 'user-revenue-monthly'
  | 'user-profit-evolution'
  | 'user-profit-monthly'
  | 'user-consultations-evolution'
  | 'user-consultations-monthly'
  | 'user-payment-methods';

type StatisticsCardDefinition = {
  id: StatisticsCardId;
  section: 'Patients' | 'Consultations' | 'Paiements' | 'Utilisateurs';
  title: string;
  // Phrase courte expliquant comment lire l'indicateur
  help?: string;
  icon: string;
  layout: 'half' | 'full';
};

type StatisticsCardState = {
  id: StatisticsCardId;
  collapsed: boolean;
};

type StatisticsSection = StatisticsCardDefinition['section'];

/** Valeurs d'un graphique reprises en tableau (lecteurs d'écran). */
type ChartTable = { headers: string[]; rows: string[][] };

// Rubriques, dans l'ordre des onglets, avec leur nom dans l'adresse de la page (?rubrique=recettes)
const SECTION_ORDER: readonly StatisticsSection[] = ['Patients', 'Consultations', 'Paiements', 'Utilisateurs'];
const SECTION_URL_VALUES: Readonly<Record<StatisticsSection, string>> = {
  Patients: 'patients',
  Consultations: 'consultations',
  Paiements: 'recettes',
  Utilisateurs: 'praticien'
};

// Chaque courbe a sa forme de point et son tracé : les années se distinguent sans la couleur
const SERIES_POINT_STYLES = ['circle', 'rect', 'triangle', 'rectRot', 'star', 'crossRot', 'rectRounded', 'cross'] as const;
const SERIES_DASHES: readonly number[][] = [[], [6, 4], [2, 3], [10, 3, 2, 3]];

// Thème sombre : variantes plus claires des couleurs de graphique, lisibles sur fond foncé
const DARK_CHART_COLORS: Readonly<Record<string, string>> = {
  '#3478f6': '#6ea3ff',
  '#4d92d1': '#7db4e6',
  '#0b8a74': '#3fc0a6',
  '#3ca374': '#5cc596',
  '#f25f5c': '#ff8a85',
  '#f59e0b': '#f7b955',
  '#7f8c8d': '#aab4b8',
  '#8e6cff': '#b29bff',
  '#00a8cc': '#4fcfe8',
  '#6a4c93': '#c39be0'
};

const STATISTICS_CARD_DEFINITIONS: Record<StatisticsCardId, StatisticsCardDefinition> = {
  'patients-sex': { id: 'patients-sex', section: 'Patients', title: 'Femmes et hommes parmi vos patients', help: 'Chaque couleur montre la part des femmes et des hommes.', icon: 'fa-solid fa-venus-mars', layout: 'half' },
  'patients-age': { id: 'patients-age', section: 'Patients', title: 'Âge de vos patients', help: 'Une barre par tranche d’âge\u00a0: plus la barre est haute, plus vous avez de patients de cet âge.', icon: 'fa-solid fa-chart-column', layout: 'half' },
  'patients-followed': { id: 'patients-followed', section: 'Patients', title: 'Les 10 patients venus le plus souvent', help: 'Classement selon le nombre de consultations. Cliquez sur un nom pour ouvrir la fiche.', icon: 'fa-solid fa-user-clock', layout: 'half' },
  'patients-missed': { id: 'patients-missed', section: 'Patients', title: 'Les 10 patients qui ont manqué le plus de rendez-vous', help: 'Rendez-vous où le patient n’est pas venu. Cliquez sur un nom pour ouvrir la fiche.', icon: 'fa-solid fa-calendar-xmark', layout: 'half' },
  'patients-reasons': { id: 'patients-reasons', section: 'Patients', title: 'Les 10 motifs de consultation les plus fréquents', help: 'Ce pour quoi vos patients viennent le plus souvent vous voir.', icon: 'fa-solid fa-notes-medical', layout: 'half' },
  'patients-cities': { id: 'patients-cities', section: 'Patients', title: 'Les 10 villes où habitent le plus de vos patients', icon: 'fa-solid fa-city', layout: 'half' },
  'patients-antecedents': { id: 'patients-antecedents', section: 'Patients', title: 'Les 10 antécédents les plus fréquents', help: 'Antécédents notés dans les fiches de vos patients.', icon: 'fa-solid fa-heart-pulse', layout: 'half' },
  'patients-referrals': { id: 'patients-referrals', section: 'Patients', title: 'Comment vos patients vous ont connu', help: 'D’après l’information notée dans la fiche de chaque patient.', icon: 'fa-solid fa-share-nodes', layout: 'half' },
  'consultations-evolution': { id: 'consultations-evolution', section: 'Consultations', title: 'Nombre de consultations au fil du temps', help: 'Une courbe qui monte signifie que vous recevez plus de patients. Le découpage (mois, trimestre, année) se choisit en haut de page.', icon: 'fa-solid fa-chart-line', layout: 'half' },
  'consultations-monthly': { id: 'consultations-monthly', section: 'Consultations', title: 'Consultations mois par mois, année par année', help: 'Une courbe par année\u00a0: comparez le même mois d’une année sur l’autre.', icon: 'fa-solid fa-wave-square', layout: 'half' },
  'consultations-type': { id: 'consultations-type', section: 'Consultations', title: 'Premiers rendez-vous et suivis', help: 'Part des consultations avec un nouveau patient et avec un patient déjà suivi.', icon: 'fa-solid fa-chart-pie', layout: 'half' },
  'consultations-users': { id: 'consultations-users', section: 'Consultations', title: 'Consultations par praticien', help: 'Part des consultations réalisées par chaque praticien du cabinet.', icon: 'fa-solid fa-user-group', layout: 'half' },
  'payments-revenue-evolution': { id: 'payments-revenue-evolution', section: 'Paiements', title: 'Chiffre d’affaires année après année', help: 'Le chiffre d’affaires est le total des sommes encaissées dans l’année.', icon: 'fa-solid fa-arrow-trend-up', layout: 'half' },
  'payments-revenue-monthly': { id: 'payments-revenue-monthly', section: 'Paiements', title: 'Chiffre d’affaires mois par mois', help: 'Une courbe par année\u00a0: comparez le même mois d’une année sur l’autre.', icon: 'fa-solid fa-calendar-days', layout: 'half' },
  'payments-profit-evolution': { id: 'payments-profit-evolution', section: 'Paiements', title: 'Bénéfices année après année', help: 'Le bénéfice est ce qu’il vous reste\u00a0: les sommes encaissées moins les dépenses enregistrées.', icon: 'fa-solid fa-sack-dollar', layout: 'half' },
  'payments-profit-monthly': { id: 'payments-profit-monthly', section: 'Paiements', title: 'Bénéfices mois par mois', help: 'Sommes encaissées moins dépenses enregistrées. Une courbe par année.', icon: 'fa-solid fa-coins', layout: 'half' },
  'payments-methods': { id: 'payments-methods', section: 'Paiements', title: 'Moyens de paiement utilisés', help: 'Part de chaque moyen de paiement (chèque, espèces, carte…).', icon: 'fa-solid fa-credit-card', layout: 'half' },
  'user-revenue-evolution': { id: 'user-revenue-evolution', section: 'Utilisateurs', title: 'Chiffre d’affaires du praticien, année après année', help: 'Total des sommes encaissées par le praticien choisi en haut de page.', icon: 'fa-solid fa-chart-column', layout: 'half' },
  'user-revenue-monthly': { id: 'user-revenue-monthly', section: 'Utilisateurs', title: 'Chiffre d’affaires du praticien, mois par mois', help: 'Une courbe par année\u00a0: comparez le même mois d’une année sur l’autre.', icon: 'fa-solid fa-money-bill-trend-up', layout: 'half' },
  'user-profit-evolution': { id: 'user-profit-evolution', section: 'Utilisateurs', title: 'Bénéfices du praticien, année après année', help: 'Sommes encaissées moins dépenses enregistrées pour ce praticien.', icon: 'fa-solid fa-scale-balanced', layout: 'half' },
  'user-profit-monthly': { id: 'user-profit-monthly', section: 'Utilisateurs', title: 'Bénéfices du praticien, mois par mois', help: 'Sommes encaissées moins dépenses enregistrées. Une courbe par année.', icon: 'fa-solid fa-wallet', layout: 'half' },
  'user-consultations-evolution': { id: 'user-consultations-evolution', section: 'Utilisateurs', title: 'Consultations du praticien au fil du temps', help: 'Nombre de consultations réalisées par le praticien choisi en haut de page.', icon: 'fa-solid fa-stethoscope', layout: 'half' },
  'user-consultations-monthly': { id: 'user-consultations-monthly', section: 'Utilisateurs', title: 'Consultations du praticien, mois par mois', help: 'Une courbe par année\u00a0: comparez le même mois d’une année sur l’autre.', icon: 'fa-solid fa-calendar-check', layout: 'half' },
  'user-payment-methods': { id: 'user-payment-methods', section: 'Utilisateurs', title: 'Moyens de paiement du praticien', help: 'Part de chaque moyen de paiement (chèque, espèces, carte…).', icon: 'fa-solid fa-chart-pie', layout: 'half' }
};

// Libellés affichés uniquement : les valeurs renvoyées par le serveur ne changent pas
const DISPLAY_LABELS: Readonly<Record<string, string>> = {
  '1er RDV': 'Premier rendez-vous',
  'Non renseigne': 'Non renseigné'
};

const DEFAULT_CARD_ORDER: StatisticsCardId[] = [
  'patients-sex',
  'patients-age',
  'patients-followed',
  'patients-missed',
  'patients-reasons',
  'patients-cities',
  'patients-antecedents',
  'patients-referrals',
  'consultations-evolution',
  'consultations-monthly',
  'consultations-type',
  'consultations-users',
  'payments-revenue-evolution',
  'payments-revenue-monthly',
  'payments-profit-evolution',
  'payments-profit-monthly',
  'payments-methods',
  'user-revenue-evolution',
  'user-revenue-monthly',
  'user-profit-evolution',
  'user-profit-monthly',
  'user-consultations-evolution',
  'user-consultations-monthly',
  'user-payment-methods'
];

const EMPTY_DISTRIBUTION: DistributionPoint[] = [];
const EMPTY_PATIENT_ROWS: StatisticsPatientRankItem[] = [];
const EMPTY_REASON_ROWS: StatisticsConsultationReasonRankItem[] = [];
const EMPTY_CITY_ROWS: StatisticsCityRankItem[] = [];
const EMPTY_ANTECEDENT_ROWS: StatisticsAntecedentRankItem[] = [];
const EMPTY_REFERRAL_ROWS: StatisticsReferralRankItem[] = [];
const EMPTY_VALUE_POINTS: StatisticsValuePoint[] = [];
const EMPTY_YEAR_SERIES: StatisticsYearSeries[] = [];
const EMPTY_AGE_POINTS: StatisticsAgeSexPoint[] = [];
const CHART_CARD_IDS: ReadonlySet<StatisticsCardId> = new Set<StatisticsCardId>([
  'patients-sex',
  'patients-age',
  'consultations-evolution',
  'consultations-monthly',
  'consultations-type',
  'consultations-users',
  'payments-revenue-evolution',
  'payments-revenue-monthly',
  'payments-profit-evolution',
  'payments-profit-monthly',
  'payments-methods',
  'user-revenue-evolution',
  'user-revenue-monthly',
  'user-profit-evolution',
  'user-profit-monthly',
  'user-consultations-evolution',
  'user-consultations-monthly',
  'user-payment-methods'
]);

ChartJs.register(
  LineController,
  DoughnutController,
  BarController,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  ArcElement,
  BarElement,
  Tooltip,
  Legend,
  Filler
);

@Component({
  selector: 'app-statistiques-page',
  imports: [RouterLink],
  templateUrl: './statistiques.page.html',
  styleUrl: './statistiques.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class StatistiquesPage implements AfterViewInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly numberFormatter = new Intl.NumberFormat('fr-FR');
  private readonly percentFormatter = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 1 });
  private readonly eurFormatter = new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2
  });

  readonly pageRoot = viewChild<ElementRef<HTMLElement>>('pageRoot');

  readonly isLoading = signal(true);
  readonly errorMessage = signal('');
  readonly payload = signal<StatisticsPayload | null>(null);
  readonly scopeMode = signal<StatisticsScopeMode>('active-office');
  readonly selectedOfficeId = signal<number | null>(this.auth.activeOfficeId());
  readonly years = signal(5);
  readonly consultationGranularity = signal<StatisticsGranularity>('month');
  readonly selectedYears = signal<number[]>(this.buildFallbackYears(5));
  readonly selectedUserId = signal<number | null>(null);
  readonly activeSection = signal<StatisticsSection>('Patients');
  readonly draggedCardId = signal<StatisticsCardId | null>(null);
  readonly maximizedCardId = signal<StatisticsCardId | null>(null);
  readonly cards = signal<StatisticsCardState[]>(DEFAULT_CARD_ORDER.map((id) => ({ id, collapsed: false })));
  // Annonce vocale après un déplacement de bloc au clavier
  readonly reorderMessage = signal('');

  readonly officeOptions = computed(() => this.payload()?.scope.offices ?? []);
  readonly userOptions = computed(() => this.payload()?.scope.users ?? []);
  readonly canViewPeerStatistics = computed(() => this.payload()?.scope.canViewPeerStatistics ?? false);
  readonly availableYears = computed(() => this.payload()?.filters.availableYears ?? this.buildFallbackYears(this.years()));
  readonly selectedUserLabel = computed(() => {
    const targetId = this.selectedUserId();
    return this.userOptions().find((user) => user.id === targetId)?.displayName ?? 'Praticien';
  });
  readonly orderedCards = computed(() => this.cards().map((state) => ({ ...STATISTICS_CARD_DEFINITIONS[state.id], collapsed: state.collapsed })));
  readonly sectionTabs = computed(() => {
    const counts = this.orderedCards().reduce<Record<StatisticsSection, number>>((acc, card) => {
      acc[card.section] += 1;
      return acc;
    }, {
      Patients: 0,
      Consultations: 0,
      Paiements: 0,
      Utilisateurs: 0
    });

    return [
      { section: 'Patients' as const, label: 'Patients', icon: 'fa-solid fa-user-group', count: counts.Patients },
      { section: 'Consultations' as const, label: 'Consultations', icon: 'fa-solid fa-stethoscope', count: counts.Consultations },
      { section: 'Paiements' as const, label: 'Recettes et bénéfices', icon: 'fa-solid fa-sack-dollar', count: counts.Paiements },
      { section: 'Utilisateurs' as const, label: 'Par praticien', icon: 'fa-solid fa-users', count: counts.Utilisateurs }
    ];
  });
  readonly visibleCards = computed(() => this.orderedCards().filter((card) => card.section === this.activeSection()));

  readonly patientStats = computed(() => this.payload()?.patients ?? null);
  readonly consultationStats = computed(() => this.payload()?.consultations ?? null);
  readonly paymentStats = computed(() => this.payload()?.payments ?? null);
  readonly userStats = computed(() => this.payload()?.userStats ?? null);

  readonly EMPTY_DISTRIBUTION = EMPTY_DISTRIBUTION;
  readonly EMPTY_PATIENT_ROWS = EMPTY_PATIENT_ROWS;
  readonly EMPTY_REASON_ROWS = EMPTY_REASON_ROWS;
  readonly EMPTY_CITY_ROWS = EMPTY_CITY_ROWS;
  readonly EMPTY_ANTECEDENT_ROWS = EMPTY_ANTECEDENT_ROWS;
  readonly EMPTY_REFERRAL_ROWS = EMPTY_REFERRAL_ROWS;
  readonly EMPTY_VALUE_POINTS = EMPTY_VALUE_POINTS;
  readonly EMPTY_YEAR_SERIES = EMPTY_YEAR_SERIES;
  readonly EMPTY_AGE_POINTS = EMPTY_AGE_POINTS;

  /** Valeurs de chaque graphique affichable, reprises en tableau masqué visuellement. */
  readonly chartTables = computed<Partial<Record<StatisticsCardId, ChartTable>>>(() => {
    const payload = this.payload();
    if (!payload) {
      return {};
    }

    const user = payload.userStats;
    return {
      'patients-sex': this.distributionTable(payload.patients.bySex, 'Patients'),
      'patients-age': this.ageTable(payload.patients.byAgeRangeAndSex),
      'consultations-evolution': this.valueTable(payload.consultations.evolution, 'Consultations'),
      'consultations-monthly': this.yearSeriesTable(payload.consultations.monthlyByYear),
      'consultations-type': this.distributionTable(payload.consultations.byType, 'Consultations'),
      'consultations-users': this.distributionTable(payload.consultations.byUser, 'Consultations'),
      'payments-revenue-evolution': this.valueTable(payload.payments.revenueEvolution, 'Chiffre d’affaires', true),
      'payments-revenue-monthly': this.yearSeriesTable(payload.payments.revenueMonthlyByYear, true),
      'payments-profit-evolution': this.valueTable(payload.payments.profitEvolution, 'Bénéfices', true),
      'payments-profit-monthly': this.yearSeriesTable(payload.payments.profitMonthlyByYear, true),
      'payments-methods': this.distributionTable(payload.payments.paymentMethods, 'Paiements'),
      'user-revenue-evolution': user ? this.valueTable(user.revenueEvolution, 'Chiffre d’affaires', true) : undefined,
      'user-revenue-monthly': user ? this.yearSeriesTable(user.revenueMonthlyByYear, true) : undefined,
      'user-profit-evolution': user ? this.valueTable(user.profitEvolution, 'Bénéfices', true) : undefined,
      'user-profit-monthly': user ? this.yearSeriesTable(user.profitMonthlyByYear, true) : undefined,
      'user-consultations-evolution': user ? this.valueTable(user.consultationEvolution, 'Consultations') : undefined,
      'user-consultations-monthly': user ? this.yearSeriesTable(user.consultationMonthlyByYear) : undefined,
      'user-payment-methods': user ? this.distributionTable(user.paymentMethods, 'Paiements') : undefined
    };
  });

  private readonly charts = new Map<string, ChartJs>();
  private readonly activeOfficeSyncEffect = effect(() => {
    if (this.scopeMode() !== 'active-office') {
      return;
    }

    const activeOfficeId = this.auth.activeOfficeId();
    if (this.selectedOfficeId() === activeOfficeId) {
      return;
    }

    this.selectedOfficeId.set(activeOfficeId);
    void this.loadStatistics();
  });

  constructor() {
    // Réglages repris depuis l'adresse de la page (lien partagé, bouton Retour)
    const params = this.route.snapshot.queryParamMap;
    const urlSection = SECTION_ORDER.find((section) => SECTION_URL_VALUES[section] === params.get('rubrique'));
    if (urlSection) {
      this.activeSection.set(urlSection);
    }
    const urlGranularity = params.get('decoupage');
    if (urlGranularity === 'quarter' || urlGranularity === 'year') {
      this.consultationGranularity.set(urlGranularity);
    }
  }

  async ngAfterViewInit(): Promise<void> {
    await this.initialize();
  }

  /**
   * État partageable dans l'adresse de la page : rubrique ouverte, période
   * (annees) et découpage des consultations (decoupage).
   */
  private syncUrl(): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        rubrique: this.activeSection() === 'Patients' ? null : SECTION_URL_VALUES[this.activeSection()],
        annees: this.years(),
        decoupage: this.consultationGranularity() === 'month' ? null : this.consultationGranularity()
      },
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
  }

  ngOnDestroy(): void {
    this.destroyCharts();
  }

  async refresh(): Promise<void> {
    await this.loadStatistics();
  }

  async onScopeModeChange(rawValue: string): Promise<void> {
    const nextMode: StatisticsScopeMode = rawValue === 'consolidated' ? 'consolidated' : 'active-office';
    this.scopeMode.set(nextMode);
    if (nextMode === 'consolidated') {
      this.selectedOfficeId.set(null);
    } else if (this.selectedOfficeId() == null) {
      this.selectedOfficeId.set(this.auth.activeOfficeId());
    }
    await this.loadStatistics();
  }

  async onOfficeChange(rawValue: string): Promise<void> {
    const value = Number(rawValue);
    const nextOfficeId = Number.isInteger(value) && value > 0 ? value : null;
    if (nextOfficeId === this.selectedOfficeId()) {
      return;
    }

    this.auth.setActiveOfficeId(nextOfficeId);
  }

  async onYearsChange(rawValue: string): Promise<void> {
    const value = Number(rawValue);
    const normalized = Number.isInteger(value) && value > 0 ? Math.min(Math.max(value, 1), 10) : 5;
    this.years.set(normalized);
    this.selectedYears.set(this.buildFallbackYears(normalized));
    this.syncUrl();
    await this.loadStatistics();
  }

  async onGranularityChange(rawValue: string): Promise<void> {
    const nextGranularity: StatisticsGranularity = rawValue === 'quarter' || rawValue === 'year' ? rawValue : 'month';
    this.consultationGranularity.set(nextGranularity);
    this.syncUrl();
    await this.loadStatistics();
  }

  async onUserChange(rawValue: string): Promise<void> {
    const value = Number(rawValue);
    this.selectedUserId.set(Number.isInteger(value) && value > 0 ? value : null);
    await this.loadStatistics();
  }

  showSection(section: StatisticsSection): void {
    this.activeSection.set(section);
    this.syncUrl();
    const payload = this.payload();
    if (!payload) {
      return;
    }

    afterNextRender(
      () => this.renderCharts(payload),
      { injector: this.injector }
    );
  }

  isSectionActive(section: StatisticsSection): boolean {
    return this.activeSection() === section;
  }

  /** Clavier : flèches gauche / droite, Début et Fin passent d'une rubrique à l'autre. */
  onTabKeydown(event: KeyboardEvent): void {
    const index = SECTION_ORDER.indexOf(this.activeSection());
    let next = index;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      next = (index + 1) % SECTION_ORDER.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      next = (index - 1 + SECTION_ORDER.length) % SECTION_ORDER.length;
    } else if (event.key === 'Home') {
      next = 0;
    } else if (event.key === 'End') {
      next = SECTION_ORDER.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    const section = SECTION_ORDER[next];
    this.showSection(section);
    document.getElementById(`stats-tab-${section}`)?.focus();
  }

  /**
   * Déplace un bloc d'un cran dans sa rubrique (équivalent clavier et tactile
   * du glisser-déposer), puis annonce sa nouvelle position.
   */
  moveCard(cardId: StatisticsCardId, direction: -1 | 1): void {
    const visibleIds = this.visibleCards().map((card) => card.id);
    const position = visibleIds.indexOf(cardId);
    const neighbourId = visibleIds[position + direction];
    if (position < 0 || !neighbourId) {
      return;
    }

    this.cards.update((items) => {
      const from = items.findIndex((item) => item.id === cardId);
      const to = items.findIndex((item) => item.id === neighbourId);
      if (from < 0 || to < 0) {
        return items;
      }
      const next = [...items];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });

    const newPosition = position + direction + 1;
    this.reorderMessage.set(
      `« ${STATISTICS_CARD_DEFINITIONS[cardId].title} » est maintenant en position ${newPosition} sur ${visibleIds.length}.`
    );

    // Le bloc a changé de place dans la page : on garde le focus sur son bouton.
    afterNextRender(
      () => {
        const card = this.pageRoot()?.nativeElement.querySelector(`[data-card-id="${cardId}"]`);
        const same = card?.querySelector<HTMLButtonElement>(`[data-move="${direction < 0 ? 'up' : 'down'}"]:not(:disabled)`);
        const other = card?.querySelector<HTMLButtonElement>('[data-move]:not(:disabled)');
        (same ?? other)?.focus();
      },
      { injector: this.injector }
    );
  }

  async toggleYear(year: number): Promise<void> {
    const current = this.selectedYears();
    const isSelected = current.includes(year);

    if (isSelected && current.length === 1) {
      return;
    }

    const next = isSelected
      ? current.filter((value) => value !== year)
      : [...current, year].sort((left, right) => right - left);

    this.selectedYears.set(next);
    await this.loadStatistics();
  }

  toggleCard(cardId: StatisticsCardId): void {
    this.cards.update((items) => items.map((item) => item.id === cardId ? { ...item, collapsed: !item.collapsed } : item));
    if (this.maximizedCardId() === cardId) {
      this.maximizedCardId.set(null);
    }
    queueMicrotask(() => {
      const payload = this.payload();
      if (payload) {
        this.renderCharts(payload);
      }
    });
  }

  onCardDragStart(cardId: StatisticsCardId): void {
    this.draggedCardId.set(cardId);
  }

  onCardDragEnd(): void {
    this.draggedCardId.set(null);
  }

  allowCardDrop(event: DragEvent): void {
    event.preventDefault();
  }

  onCardDragOver(event: DragEvent, targetCardId: StatisticsCardId): void {
    event.preventDefault();
    this.reorderDraggedCard(targetCardId);
  }

  onCardDrop(event: DragEvent, targetCardId: StatisticsCardId): void {
    event.preventDefault();
    this.reorderDraggedCard(targetCardId);
    this.draggedCardId.set(null);
  }

  isDraggedCard(cardId: StatisticsCardId): boolean {
    return this.draggedCardId() === cardId;
  }

  isChartCard(cardId: StatisticsCardId): boolean {
    return CHART_CARD_IDS.has(cardId);
  }

  toggleCardMaximization(cardId: StatisticsCardId): void {
    this.maximizedCardId.update((current) => current === cardId ? null : cardId);
    queueMicrotask(() => this.resizeCharts());
  }

  clearCardMaximization(): void {
    if (!this.maximizedCardId()) {
      return;
    }

    this.maximizedCardId.set(null);
    queueMicrotask(() => this.resizeCharts());
  }

  isCardMaximized(cardId: StatisticsCardId): boolean {
    return this.maximizedCardId() === cardId;
  }

  private reorderDraggedCard(targetCardId: StatisticsCardId): void {
    const draggedCardId = this.draggedCardId();
    if (!draggedCardId || draggedCardId === targetCardId) {
      return;
    }

    this.cards.update((items) => {
      const draggedSection = STATISTICS_CARD_DEFINITIONS[draggedCardId].section;
      const targetSection = STATISTICS_CARD_DEFINITIONS[targetCardId].section;
      if (draggedSection !== this.activeSection() || targetSection !== this.activeSection()) {
        return items;
      }

      const draggedIndex = items.findIndex((item) => item.id === draggedCardId);
      const targetIndex = items.findIndex((item) => item.id === targetCardId);
      if (draggedIndex < 0 || targetIndex < 0 || draggedIndex === targetIndex) {
        return items;
      }

      const next = [...items];
      const [moved] = next.splice(draggedIndex, 1);
      const adjustedTargetIndex = draggedIndex < targetIndex ? targetIndex - 1 : targetIndex;
      if (adjustedTargetIndex === draggedIndex) {
        return items;
      }
      next.splice(adjustedTargetIndex, 0, moved);
      return next;
    });
  }

  private resizeCharts(): void {
    for (const chart of this.charts.values()) {
      chart.resize();
    }
  }

  formatAge(age: number | null): string {
    return age == null ? '—' : `${age}\u00a0ans`;
  }

  /** Axe et infobulle des graphiques de montants, en euros. */
  private readonly moneyTicks = {
    callback: (value: string | number) => `${Number(value).toLocaleString('fr-FR')}\u00a0€`
  };
  private readonly moneyTooltip = {
    callbacks: {
      label: (ctx: { dataset: { label?: string }; parsed: { y: number | null } }) =>
        `${ctx.dataset.label ?? ''}\u00a0: ${this.eurFormatter.format(ctx.parsed.y ?? 0)}`
    }
  };

  formatCurrency(cents: number): string {
    return this.eurFormatter.format(cents / 100);
  }

  isYearSelected(year: number): boolean {
    return this.selectedYears().includes(year);
  }

  hasDistributionData(points: DistributionPoint[]): boolean {
    return points.some((point) => point.count > 0);
  }

  hasYearSeriesData(series: StatisticsYearSeries[]): boolean {
    return series.some((year) => year.points.some((point) => point.value > 0));
  }

  hasValueSeriesData(points: StatisticsValuePoint[]): boolean {
    return points.some((point) => point.value > 0);
  }

  hasAgeSeriesData(points: StatisticsAgeSexPoint[]): boolean {
    return points.some((point) => point.totalCount > 0);
  }

  isUserCard(cardId: StatisticsCardId): boolean {
    return cardId.startsWith('user-');
  }

  getUserCardEmptyMessage(): string {
    return this.canViewPeerStatistics()
      ? 'Pas encore de chiffres pour ce praticien sur la période affichée.'
      : 'Pas encore de chiffres vous concernant sur la période affichée.';
  }

  private async initialize(): Promise<void> {
    // Période reprise depuis l'adresse de la page si elle y figure
    const urlYears = Number(this.route.snapshot.queryParamMap.get('annees'));
    const hasUrlYears = Number.isInteger(urlYears) && urlYears >= 1 && urlYears <= 10;

    try {
      const profile = await this.api.getMyUserProfile();
      const defaultYears = Number(profile?.defaultYearsForStatistics ?? 5);
      const normalizedYears = hasUrlYears
        ? urlYears
        : Number.isInteger(defaultYears) ? Math.min(Math.max(defaultYears, 1), 10) : 5;
      this.years.set(normalizedYears);
      this.selectedYears.set(this.buildFallbackYears(normalizedYears));
    } catch {
      const fallbackYears = hasUrlYears ? urlYears : 5;
      this.years.set(fallbackYears);
      this.selectedYears.set(this.buildFallbackYears(fallbackYears));
    }

    await this.loadStatistics();
  }

  private async loadStatistics(): Promise<void> {
    this.isLoading.set(true);
    this.errorMessage.set('');

    try {
      const payload = await this.api.getStatistics({
        scopeMode: this.scopeMode(),
        officeId: this.scopeMode() === 'active-office' ? this.selectedOfficeId() : null,
        years: this.years(),
        yearlyBreakdownYears: this.selectedYears(),
        consultationGranularity: this.consultationGranularity(),
        userId: this.selectedUserId()
      });

      this.payload.set(payload);
      this.selectedYears.set(payload.filters.selectedYears);
      this.selectedUserId.set(payload.scope.selectedUserId);
      if (payload.scope.mode === 'active-office') {
        this.selectedOfficeId.set(payload.scope.selectedOfficeId);
      }

      afterNextRender(
        () => this.renderCharts(payload),
        { injector: this.injector }
      );
    } catch {
      this.payload.set(null);
      this.destroyCharts();
      this.errorMessage.set('Les statistiques n’ont pas pu s’afficher. Vérifiez votre connexion puis cliquez sur «\u00a0Réessayer\u00a0».');
    } finally {
      this.isLoading.set(false);
    }
  }

  // ── Tableaux équivalents aux graphiques ─────────────────────────────────────
  private distributionTable(points: DistributionPoint[], unit: string): ChartTable | undefined {
    if (!this.hasDistributionData(points)) {
      return undefined;
    }

    const total = points.reduce((sum, point) => sum + point.count, 0);
    return {
      headers: ['Catégorie', unit, 'Part'],
      rows: points.map((point) => [
        DISPLAY_LABELS[point.label] ?? point.label,
        this.numberFormatter.format(point.count),
        this.percentFormatter.format(total > 0 ? point.count / total : 0)
      ])
    };
  }

  private ageTable(points: StatisticsAgeSexPoint[]): ChartTable | undefined {
    if (!this.hasAgeSeriesData(points)) {
      return undefined;
    }

    return {
      headers: ['Tranche d’âge', 'Femmes', 'Hommes', 'Non renseigné', 'Total'],
      rows: points.map((point) => [
        point.label,
        this.numberFormatter.format(point.femaleCount),
        this.numberFormatter.format(point.maleCount),
        this.numberFormatter.format(point.unknownCount),
        this.numberFormatter.format(point.totalCount)
      ])
    };
  }

  private valueTable(points: StatisticsValuePoint[], label: string, money = false): ChartTable | undefined {
    if (!this.hasValueSeriesData(points)) {
      return undefined;
    }

    return {
      headers: ['Période', label],
      rows: points.map((point) => [point.label, this.formatChartValue(point.value, money)])
    };
  }

  private yearSeriesTable(series: StatisticsYearSeries[], money = false): ChartTable | undefined {
    if (!this.hasYearSeriesData(series)) {
      return undefined;
    }

    const labels = series[0]?.points.map((point) => point.label) ?? [];
    return {
      headers: ['Mois', ...series.map((yearSeries) => String(yearSeries.year))],
      rows: labels.map((label, index) => [
        label,
        ...series.map((yearSeries) => this.formatChartValue(yearSeries.points[index]?.value ?? 0, money))
      ])
    };
  }

  private formatChartValue(value: number, money: boolean): string {
    return money ? this.formatCurrency(value) : this.numberFormatter.format(value);
  }

  // ── Couleurs des graphiques selon le thème ──────────────────────────────────
  private chartTheme = { dark: false, text: '#5b6b78', grid: 'rgba(0, 0, 0, 0.1)', surface: '#ffffff' };

  /** Lit les couleurs du thème en cours (une seule fois par rendu des graphiques). */
  private readChartTheme(): void {
    const root = document.documentElement;
    const styles = getComputedStyle(root);
    const token = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
    const dark = root.getAttribute('data-theme') === 'dark' || root.getAttribute('data-bs-theme') === 'dark';
    this.chartTheme = {
      dark,
      text: token('--text-soft', dark ? '#aab4c0' : '#5b6b78'),
      grid: token('--border', dark ? '#252f3b' : '#dbe4ea'),
      surface: token('--surface', dark ? '#171d25' : '#ffffff')
    };
  }

  private themed(color: string): string {
    return this.chartTheme.dark ? DARK_CHART_COLORS[color] ?? color : color;
  }

  /** Axes lisibles en thème clair comme en thème sombre. */
  private themedScale<T extends object>(scale: T): T & { ticks: object; grid: object } {
    const ticks = (scale as { ticks?: object }).ticks ?? {};
    return {
      ...scale,
      ticks: { ...ticks, color: this.chartTheme.text },
      grid: { color: this.chartTheme.grid }
    };
  }

  private renderCharts(payload: StatisticsPayload): void {
    this.destroyCharts();
    this.readChartTheme();

    this.createDoughnutChart('patients-sex-chart', payload.patients.bySex, ['#3478f6', '#f25f5c', '#7f8c8d']);
    this.createStackedAgeChart('patients-age-chart', payload.patients.byAgeRangeAndSex);
    this.createLineChart('consultations-evolution-chart', payload.consultations.evolution, 'Consultations', '#3478f6');
    this.createMultiYearLineChart('consultations-monthly-combined', payload.consultations.monthlyByYear, 'Consultations');
    this.createDoughnutChart('consultations-type-chart', payload.consultations.byType, ['#f59e0b', '#0b8a74']);
    this.createDoughnutChart('consultations-users-chart', payload.consultations.byUser, ['#3478f6', '#0b8a74', '#f25f5c', '#7f8c8d', '#8e6cff', '#f59e0b']);
    this.createLineChart('payments-revenue-evolution-chart', payload.payments.revenueEvolution, 'Chiffre d’affaires', '#3478f6', true);
    this.createMultiYearLineChart('payments-revenue-monthly-combined', payload.payments.revenueMonthlyByYear, 'Chiffre d’affaires', true);
    this.createLineChart('payments-profit-evolution-chart', payload.payments.profitEvolution, 'Bénéfices', '#0b8a74', true);
    this.createMultiYearLineChart('payments-profit-monthly-combined', payload.payments.profitMonthlyByYear, 'Bénéfices', true);
    this.createDoughnutChart('payments-methods-chart', payload.payments.paymentMethods, ['#3478f6', '#0b8a74', '#f25f5c', '#f59e0b', '#7f8c8d']);

    if (payload.userStats) {
      this.createLineChart('user-revenue-evolution-chart', payload.userStats.revenueEvolution, 'Chiffre d’affaires', '#4d92d1', true);
      this.createMultiYearLineChart('user-revenue-monthly-combined', payload.userStats.revenueMonthlyByYear, 'Chiffre d’affaires', true);
      this.createLineChart('user-profit-evolution-chart', payload.userStats.profitEvolution, 'Bénéfices', '#3ca374', true);
      this.createMultiYearLineChart('user-profit-monthly-combined', payload.userStats.profitMonthlyByYear, 'Bénéfices', true);
      this.createLineChart('user-consultations-evolution-chart', payload.userStats.consultationEvolution, 'Consultations', '#f25f5c');
      this.createMultiYearLineChart('user-consultations-monthly-combined', payload.userStats.consultationMonthlyByYear, 'Consultations');
      this.createDoughnutChart('user-payment-methods-chart', payload.userStats.paymentMethods, ['#4d92d1', '#3ca374', '#f25f5c', '#f59e0b', '#7f8c8d']);
    }
  }

  private createDoughnutChart(chartKey: string, points: DistributionPoint[], colors: string[]): void {
    if (!this.hasDistributionData(points)) {
      return;
    }

    const canvas = this.findCanvas(chartKey);
    if (!canvas) {
      return;
    }

    const chart = new ChartJs(canvas, {
      type: 'doughnut',
      data: {
        labels: points.map((point) => DISPLAY_LABELS[point.label] ?? point.label),
        datasets: [{
          data: points.map((point) => point.count),
          backgroundColor: colors.map((color) => this.themed(color)),
          // Liseré de la couleur du fond : les parts se distinguent sans la couleur
          borderColor: this.chartTheme.surface,
          borderWidth: 2
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        color: this.chartTheme.text,
        plugins: {
          legend: {
            position: 'bottom'
          }
        }
      }
    });

    this.charts.set(chartKey, chart);
  }

  private createLineChart(chartKey: string, points: StatisticsValuePoint[], label: string, color: string, money = false): void {
    if (!this.hasValueSeriesData(points)) {
      return;
    }

    const canvas = this.findCanvas(chartKey);
    if (!canvas) {
      return;
    }

    const chart = new ChartJs(canvas, {
      type: 'line',
      data: {
        labels: points.map((point) => point.label),
        datasets: [{
          label,
          // Les montants arrivent en centimes : on les affiche en euros.
          data: points.map((point) => (money ? point.value / 100 : point.value)),
          borderColor: this.themed(color),
          backgroundColor: `${this.themed(color)}22`,
          fill: true,
          tension: 0.3
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        color: this.chartTheme.text,
        plugins: {
          legend: {
            display: true
          },
          ...(money ? { tooltip: this.moneyTooltip } : {})
        },
        scales: {
          x: this.themedScale({}),
          y: this.themedScale({
            beginAtZero: true,
            ticks: money ? this.moneyTicks : { precision: 0 }
          })
        }
      }
    });

    this.charts.set(chartKey, chart);
  }

  private createBarChart(chartKey: string, points: StatisticsValuePoint[], label: string, color: string): void {
    if (!this.hasValueSeriesData(points)) {
      return;
    }

    const canvas = this.findCanvas(chartKey);
    if (!canvas) {
      return;
    }

    const chart = new ChartJs(canvas, {
      type: 'bar',
      data: {
        labels: points.map((point) => point.label),
        datasets: [{
          label,
          data: points.map((point) => point.value),
          backgroundColor: color
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            display: false
          }
        },
        scales: {
          y: {
            beginAtZero: true,
            ticks: {
              precision: 0
            }
          }
        }
      }
    });

    this.charts.set(chartKey, chart);
  }

  private createMultiYearLineChart(chartKey: string, series: StatisticsYearSeries[], datasetPrefix: string, money = false): void {
    if (!this.hasYearSeriesData(series)) {
      return;
    }

    const canvas = this.findCanvas(chartKey);
    if (!canvas) {
      return;
    }

    const labels = series[0]?.points.map((point) => point.label) ?? [];
    const palette = ['#3478f6', '#0b8a74', '#f25f5c', '#f59e0b', '#7f8c8d', '#8e6cff', '#00a8cc', '#6a4c93'];
    const datasets = series.map((yearSeries, index) => ({
      label: `${datasetPrefix} ${yearSeries.year}`,
      data: yearSeries.points.map((point) => (money ? point.value / 100 : point.value)),
      borderColor: this.themed(palette[index % palette.length]),
      backgroundColor: `${this.themed(palette[index % palette.length])}22`,
      // Forme de point et tracé propres à chaque année : lisible sans la couleur
      pointStyle: SERIES_POINT_STYLES[index % SERIES_POINT_STYLES.length],
      pointRadius: 4,
      pointHoverRadius: 6,
      borderDash: SERIES_DASHES[index % SERIES_DASHES.length],
      fill: false,
      tension: 0.3
    }));

    const chart = new ChartJs(canvas, {
      type: 'line',
      data: {
        labels,
        datasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        color: this.chartTheme.text,
        plugins: {
          legend: { labels: { usePointStyle: true } },
          ...(money ? { tooltip: this.moneyTooltip } : {})
        },
        scales: {
          x: this.themedScale({}),
          y: this.themedScale({
            beginAtZero: true,
            ticks: money ? this.moneyTicks : { precision: 0 }
          })
        }
      }
    });

    this.charts.set(chartKey, chart);
  }

  private createStackedAgeChart(chartKey: string, points: StatisticsAgeSexPoint[]): void {
    if (!this.hasAgeSeriesData(points)) {
      return;
    }

    const canvas = this.findCanvas(chartKey);
    if (!canvas) {
      return;
    }

    const chart = new ChartJs(canvas, {
      type: 'bar',
      data: {
        labels: points.map((point) => point.label),
        datasets: [
          {
            label: 'Femmes',
            data: points.map((point) => point.femaleCount),
            backgroundColor: this.themed('#f25f5c'),
            borderColor: this.chartTheme.surface,
            borderWidth: 1
          },
          {
            label: 'Hommes',
            data: points.map((point) => point.maleCount),
            backgroundColor: this.themed('#3478f6'),
            borderColor: this.chartTheme.surface,
            borderWidth: 1
          },
          {
            label: 'Non renseigné',
            data: points.map((point) => point.unknownCount),
            backgroundColor: this.themed('#7f8c8d'),
            borderColor: this.chartTheme.surface,
            borderWidth: 1
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        color: this.chartTheme.text,
        scales: {
          x: this.themedScale({ stacked: true }),
          y: this.themedScale({
            stacked: true,
            beginAtZero: true,
            ticks: {
              precision: 0
            }
          })
        }
      }
    });

    this.charts.set(chartKey, chart);
  }

  private findCanvas(chartKey: string): HTMLCanvasElement | null {
    const root = this.pageRoot()?.nativeElement;
    if (!root) {
      return null;
    }

    return root.querySelector(`canvas[data-chart-key="${chartKey}"]`);
  }

  private destroyCharts(): void {
    for (const chart of this.charts.values()) {
      chart.destroy();
    }
    this.charts.clear();
  }

  private buildFallbackYears(years: number): number[] {
    const currentYear = new Date().getFullYear();
    return Array.from({ length: Math.min(Math.max(years, 1), 10) }, (_value, index) => currentYear - index);
  }
}