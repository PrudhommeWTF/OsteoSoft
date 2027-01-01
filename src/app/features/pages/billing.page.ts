import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnDestroy, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { ApiService } from '../../core/api.service';
import {
  BillingDepositCandidate,
  BillingDepositDetail,
  BillingDepositListItem,
  BillingForecastPayload,
  BillingInsightsPayload,
  BillingOperation,
  BillingOperationsPayload,
  WaivedRetrocession,
  BillingUserOption,
  MyUserProfile,
  OfficeOption
} from '../../core/api.types';
import { AuthService } from '../../core/auth.service';
import { BsTooltipDirective } from '../../core/bs-tooltip.directive';
import { PdfBuilderService } from '../../core/pdf-builder.service';
import { DateRangePickerComponent, DateRangeValue } from '../../shared/date-range-picker/date-range-picker.component';
import { DatePickerComponent } from '../../shared/date-picker/date-picker.component';

type ExportHistoryItem = {
  id: string;
  sessionId: string;
  label: string;
  operationsFormat: 'json' | 'excel';
  status: 'success' | 'error';
  createdAt: string;
};

type TrashExportItem = ExportHistoryItem & {
  deletedAt: string;
};

type DepositCandidateGroup = {
  groupRef: string | null;
  paymentMethod: string;
  bankName: string;
  chequeNumber: string;
  paidAt: string | null;
  invoices: BillingDepositCandidate[];
  totalAmountCents: number;
};

@Component({
  selector: 'app-billing-page',
  imports: [FormsModule, RouterLink, BsTooltipDirective, DateRangePickerComponent, DatePickerComponent],
  templateUrl: './billing.page.html',
  styleUrl: './billing.page.scss',
  host: {
    '(document:click)': 'closeActionMenus()'
  },
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class BillingPage implements OnDestroy {
  private static readonly EXPORT_HISTORY_STORAGE_KEY = 'billing-export-history-v1';
  private static readonly EXPORT_HISTORY_EXPIRATION_DAYS = 30;
  // Messages de droits : disent quoi faire, pas seulement ce qui est refusé.
  private static readonly NO_MANAGE_RIGHT_MESSAGE =
    'Votre compte n\'a pas le droit de modifier la comptabilité. Demandez l\'accès au responsable du cabinet.';
  private static readonly NO_EXPORT_RIGHT_MESSAGE =
    'Votre compte n\'a pas le droit d\'exporter la comptabilité. Demandez l\'accès au responsable du cabinet.';
  private static readonly RETRY_HINT = 'Vérifiez votre connexion puis réessayez.';
  private exportToastTimeout: ReturnType<typeof setTimeout> | null = null;

  private readonly api = inject(ApiService);
  private readonly authService = inject(AuthService);
  private readonly pdfBuilder = inject(PdfBuilderService);
  private readonly router = inject(Router);
  // Facultatif : absent dans les tests unitaires qui ne montent pas le routeur.
  private readonly route = inject(ActivatedRoute, { optional: true });

  // Affichage à l'écran uniquement (les PDF et exports gardent formatCurrency, sans espace insécable fine).
  private static readonly SCREEN_RATE_FORMAT = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 2 });
  private static readonly SCREEN_SIGNED_PERCENT_FORMAT = new Intl.NumberFormat('fr-FR', {
    style: 'percent',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: 'always'
  });
  private readonly screenMoneyFormats = new Map<string, Intl.NumberFormat>();

  // Vrai après un clic sur « Enregistrer » : on signale alors le premier champ à corriger.
  private readonly expenseSubmitAttempted = signal(false);

  readonly stats = signal<BillingOperationsPayload['stats'] | null>(null);
  readonly waivedRetrocessions = signal<WaivedRetrocession[]>([]);
  /** Le responsable du cabinet (ou un compte qui ne consulte pas) peut regarder les autres praticiens. */
  readonly canViewPeers = signal(false);
  readonly operations = signal<BillingOperation[]>([]);
  readonly unbilledConsultations = signal<BillingOperation[]>([]);
  readonly showConsultationHour = signal(true);
  readonly offices = signal<OfficeOption[]>([]);
  readonly users = signal<BillingUserOption[]>([]);
  readonly billingInsights = signal<BillingInsightsPayload | null>(null);
  readonly billingForecast = signal<BillingForecastPayload | null>(null);
  readonly debtorSearch = signal('');
  readonly debtorSort = signal<'name' | 'invoices' | 'outstanding'>('outstanding');
  readonly debtorSortDirection = signal<'asc' | 'desc'>('desc');
  readonly debtorPage = signal(1);
  readonly debtorPageSize = signal(5);
  readonly exportHistoryPage = signal(1);
  readonly exportHistoryPageSize = signal(10);

  readonly fromDate = signal('');
  readonly toDate = signal('');
  readonly selectedOfficeId = signal<number | null>(this.authService.activeOfficeId());
  readonly isAllOfficesOverride = signal(false);
  /** null tant que le serveur n'a pas répondu : il choisit alors le praticien connecté. */
  readonly selectedUserId = signal<number | 'all' | null>(null);
  readonly pointageFilter = signal<'all' | 'todo' | 'done'>('all');
  readonly operationsSortDirection = signal<'asc' | 'desc'>('desc');
  readonly isLoading = signal(false);
  readonly isSaving = signal(false);
  readonly isSnapshotExporting = signal(false);
  readonly errorMessage = signal('');
  readonly successMessage = signal('');
  readonly exportHistory = signal<ExportHistoryItem[]>([]);
  readonly exportHistoryFilter = signal<'all' | 'success' | 'error'>('all');
  readonly exportHistoryFormatFilter = signal<'all' | 'json' | 'excel'>('all');
  readonly exportHistorySort = signal<'date-desc' | 'date-asc' | 'status' | 'relevance'>('date-desc');
  readonly exportHistorySearch = signal('');
  readonly selectedExportIds = signal<Set<string>>(new Set());
  readonly exportToastMessage = signal('');
  readonly exportToastType = signal<'success' | 'error'>('success');
  readonly isExportToastVisible = signal(false);
  readonly isDeleteExportConfirmVisible = signal(false);
  readonly deleteExportConfirmCount = signal(0);
  readonly exportTrash = signal<TrashExportItem[]>([]);
  readonly isTrashActionConfirmVisible = signal(false);
  readonly trashActionType = signal<'restore-all' | 'empty' | null>(null);

  private readonly EXPORT_TRASH_STORAGE_KEY = 'osteo_export_trash';
  private readonly EXPORT_TRASH_EXPIRATION_DAYS = 7;

  readonly expenseOccurredAt = signal(this.defaultNowDateTimeLocal());
  readonly expenseTitle = signal('');
  readonly expenseAmount = signal('');
  readonly expensePaymentMethod = signal('');
  readonly expenseNotes = signal('');
  readonly isExpenseModalOpen = signal(false);

  readonly depositOccurredAt = signal(this.defaultNowDateTimeLocal());
  readonly depositType = signal<'cheque' | 'especes'>('cheque');
  readonly depositTitle = signal('');
  readonly depositAmount = signal('');
  readonly depositNotes = signal('');
  readonly depositCode = signal('');
  readonly depositBankName = signal('');
  readonly depositAccountLabel = signal('');
  readonly isDepositListModalOpen = signal(false);
  readonly isDepositEditorModalOpen = signal(false);
  readonly depositModalType = signal<'cheque' | 'especes'>('cheque');
  readonly depositEditorCandidateIds = signal<string[]>([]);
  readonly editingDepositId = signal<number | null>(null);
  readonly deposits = signal<BillingDepositListItem[]>([]);
  readonly depositCandidates = signal<BillingDepositCandidate[]>([]);
  readonly depositCandidateSearch = signal('');
  /** État de la fenêtre du bordereau à son ouverture. */
  private depositEditorBaseline: string | null = null;
  readonly isLoadingDeposits = signal(false);
  readonly isLoadingDepositCandidates = signal(false);
  readonly isDepositMenuOpen = signal(false);
  readonly isExportMenuOpen = signal(false);
  readonly currentUserProfile = signal<MyUserProfile | null>(null);

  readonly canExportBilling = computed(() => this.authService.hasPermission('export-billing'));
  readonly canOpenPatient = computed(() => this.authService.hasPermission('read-patient-record'));
  // Même droit que la page de consultation.
  readonly canOpenConsultation = computed(() => this.authService.hasPermission('create-consultation'));
  readonly canManageBilling = computed(() => this.authService.hasPermission('mark-payment'));

  private readonly activeOfficeSyncEffect = effect(() => {
    const activeOfficeId = this.authService.activeOfficeId();
    if (this.isAllOfficesOverride()) {
      return;
    }

    if (this.selectedOfficeId() === activeOfficeId) {
      return;
    }

    this.selectedOfficeId.set(activeOfficeId);
    this.selectedUserId.set(null);
    this.debtorPage.set(1);
    void this.load();
  });

  // Premier champ à corriger dans la fenêtre « dépense » (mêmes règles que saveExpense).
  readonly expenseInvalidFieldId = computed(() => {
    if (!this.expenseSubmitAttempted()) {
      return null;
    }
    if (!this.expenseTitle().trim()) {
      return 'billing-expense-title';
    }
    const amount = Number(this.expenseAmount());
    return !Number.isFinite(amount) || amount <= 0 ? 'billing-expense-amount' : null;
  });

  // Fenêtre affichée au premier plan (identifiant de son conteneur), ou null si aucune.
  readonly topOpenModalId = computed(() => {
    if (this.isDepositEditorModalOpen()) {
      return 'billing-deposit-editor-modal';
    }
    if (this.isDepositListModalOpen()) {
      return 'billing-deposit-list-modal';
    }
    if (this.isExpenseModalOpen()) {
      return 'billing-expense-modal';
    }
    return null;
  });

  // Accessibilité : la fenêtre ouverte reçoit le focus, puis on le rend au bouton d'origine à la fermeture.
  private modalReturnFocusElement: HTMLElement | null = null;
  private readonly modalFocusEffect = effect(() => {
    const modalId = this.topOpenModalId();
    if (typeof document === 'undefined') {
      return;
    }
    if (modalId === null) {
      const origin = this.modalReturnFocusElement;
      this.modalReturnFocusElement = null;
      if (origin?.isConnected) {
        // Un élément de menu refermé n'est plus focalisable : on revient au bouton du menu.
        const target = origin.offsetParent === null
          ? origin.closest('.dropdown')?.querySelector<HTMLElement>('.dropdown-toggle') ?? origin
          : origin;
        setTimeout(() => target.focus());
      }
      return;
    }
    if (this.modalReturnFocusElement === null && document.activeElement instanceof HTMLElement) {
      this.modalReturnFocusElement = document.activeElement;
    }
    setTimeout(() => document.getElementById(modalId)?.focus());
  });

  readonly selectedDepositCandidates = computed(() => {
    const selected = new Set(this.depositEditorCandidateIds());
    return this.depositCandidates().filter((item) => selected.has(item.operationId));
  });

  readonly compatibleDepositCandidates = computed(() => {
    const type = this.depositType();
    return this.depositCandidates().filter((item) => this.isCandidateCompatibleWithDepositType(item.paymentMethod, type));
  });

  readonly filteredDepositCandidates = computed(() => {
    const query = this.depositCandidateSearch().trim().toLowerCase();
    const rows = this.compatibleDepositCandidates();
    if (!query) {
      return rows;
    }

    return rows.filter((item) => {
      const patient = String(item.patientName ?? '').toLowerCase();
      const invoice = String(item.invoiceNumber ?? '').toLowerCase();
      const method = String(item.paymentMethod ?? '').toLowerCase();
      const comment = String(item.comment ?? '').toLowerCase();
      return patient.includes(query) || invoice.includes(query) || method.includes(query) || comment.includes(query);
    });
  });

  readonly groupedDepositCandidates = computed(() => {
    const candidates = this.filteredDepositCandidates();
    const groups = new Map<string, DepositCandidateGroup>();

    for (const candidate of candidates) {
      // Use groupRef if available, otherwise use a unique key per invoice
      const key = candidate.groupRef ?? `ungrouped:${candidate.sourceId}`;
      if (!groups.has(key)) {
        groups.set(key, {
          groupRef: candidate.groupRef,
          paymentMethod: candidate.paymentMethod,
          bankName: candidate.bankName,
          chequeNumber: candidate.chequeNumber,
          paidAt: candidate.paidAt,
          invoices: [],
          totalAmountCents: 0
        });
      }
      const group = groups.get(key)!;
      group.invoices.push(candidate);
      group.totalAmountCents += candidate.amountCents;
    }

    // Sort groups by paidAt descending, then by first invoice date
    return Array.from(groups.values()).sort((a, b) => {
      const aDate = new Date(a.paidAt || a.invoices[0]?.occurredAt || '');
      const bDate = new Date(b.paidAt || b.invoices[0]?.occurredAt || '');
      return bDate.getTime() - aDate.getTime();
    });
  });

  readonly selectedDepositCandidateCount = computed(() => this.selectedDepositCandidates().length);

  readonly incompatibleSelectedDepositCandidates = computed(() => {
    const type = this.depositType();
    return this.selectedDepositCandidates().filter((item) => !this.isCandidateCompatibleWithDepositType(item.paymentMethod, type));
  });

  readonly hasIncompatibleSelectedDepositCandidates = computed(() => {
    return this.incompatibleSelectedDepositCandidates().length > 0;
  });

  readonly isAllFilteredDepositCandidatesSelected = computed(() => {
    const filtered = this.filteredDepositCandidates();
    if (filtered.length === 0) {
      return false;
    }
    const selected = new Set(this.depositEditorCandidateIds());
    return filtered.every((item) => selected.has(item.operationId));
  });

  readonly selectedDepositCandidateAmountCents = computed(() => {
    return this.selectedDepositCandidates().reduce((sum, item) => sum + item.amountCents, 0);
  });

  readonly pointedCount = computed(() => this.operations().filter((operation) => operation.isPointed).length);

  readonly visibleOperations = computed(() => {
    const filter = this.pointageFilter();
    const direction = this.operationsSortDirection() === 'asc' ? 1 : -1;
    // Une séance sans facture n'a rien à pointer : elle ne figure que dans « Toutes ».
    const shown = filter === 'all'
      ? [...this.operations(), ...this.unbilledConsultations()]
      : this.operations().filter((operation) => operation.isPointed === (filter === 'done'));
    return shown
      .sort((a, b) => direction * (new Date(this.operationMoment(a)).getTime() - new Date(this.operationMoment(b)).getTime()));
  });

  /** « 30 % pour Sophie » si toutes les factures ont la même rétrocession, sinon seulement les noms. */
  readonly retrocessionGivenLabel = computed(() => {
    const given = this.operations().filter((operation) => operation.retrocessionCents > 0);
    const labels = [...new Set(given.map((operation) => this.retrocessionLabel(operation)))];
    return labels.length === 1 ? labels[0] : `pour ${[...new Set(given.map((operation) => operation.retrocessionShortName))].join(', ')}`;
  });

  readonly expenseCount = computed(() => this.operations().filter((operation) => operation.sourceType === 'expense').length);

  readonly subtitle = computed(() => {
    const stats = this.stats();
    if (this.selectedUserId() === 'all') return 'Les opérations de tous les praticiens, et ce qu\'il reste après rétrocession.';
    if (stats && stats.retrocessionReceivedCents > 0 && stats.retrocessionGivenCents === 0) return 'Vos opérations, et les rétrocessions que vous recevez.';
    return stats && stats.retrocessionGivenCents > 0 ? 'Vos opérations, et ce qu\'il vous reste après rétrocession.' : 'Vos recettes et vos dépenses.';
  });

  readonly filteredTopDebtors = computed(() => {
    const topDebtors = this.billingInsights()?.receivables?.topDebtors ?? [];
    const query = this.debtorSearch().trim().toLowerCase();
    if (!query) {
      return topDebtors;
    }

    return topDebtors.filter((item) => String(item.patientName ?? '').toLowerCase().includes(query));
  });

  readonly sortedTopDebtors = computed(() => {
    const rows = [...this.filteredTopDebtors()];
    const direction = this.debtorSortDirection() === 'asc' ? 1 : -1;
    const sortBy = this.debtorSort();

    rows.sort((left, right) => {
      if (sortBy === 'name') {
        return direction * String(left.patientName ?? '').localeCompare(String(right.patientName ?? ''), 'fr');
      }
      if (sortBy === 'invoices') {
        return direction * ((Number(left.invoiceCount ?? 0) - Number(right.invoiceCount ?? 0)) || String(left.patientName ?? '').localeCompare(String(right.patientName ?? ''), 'fr'));
      }
      return direction * ((Number(left.totalOutstandingCents ?? 0) - Number(right.totalOutstandingCents ?? 0)) || String(left.patientName ?? '').localeCompare(String(right.patientName ?? ''), 'fr'));
    });

    return rows;
  });

  readonly debtorTotalPages = computed(() => {
    const pageSize = Math.max(1, Number(this.debtorPageSize() ?? 5));
    return Math.max(1, Math.ceil(this.sortedTopDebtors().length / pageSize));
  });

  readonly pagedTopDebtors = computed(() => {
    const pageSize = Math.max(1, Number(this.debtorPageSize() ?? 5));
    const page = Math.min(Math.max(1, this.debtorPage()), this.debtorTotalPages());
    const start = (page - 1) * pageSize;
    return this.sortedTopDebtors().slice(start, start + pageSize);
  });

  readonly filteredExportHistory = computed(() => {
    const statusFilter = this.exportHistoryFilter();
    const formatFilter = this.exportHistoryFormatFilter();

    const statusFiltered = statusFilter === 'all'
      ? this.exportHistory()
      : this.exportHistory().filter((item) => item.status === statusFilter);

    if (formatFilter === 'all') {
      return statusFiltered;
    }

    return statusFiltered.filter((item) =>
      item.operationsFormat === formatFilter
    );
  });

  readonly searchedExportHistory = computed(() => {
    const query = this.exportHistorySearch().trim().toLowerCase();
    const searched = query.length === 0
      ? this.filteredExportHistory()
      : this.filteredExportHistory().filter((item) => {
        const label = String(item.label ?? '').toLowerCase();
        const sessionId = String(item.sessionId ?? '').toLowerCase();
        return label.includes(query) || sessionId.includes(query);
      });

    const rows = [...searched];
    const sort = this.exportHistorySort();
    
    if (sort === 'relevance' && query.length > 0) {
      return rows.sort((left, right) => {
        const leftScore = this.calculateRelevanceScore(left, query);
        const rightScore = this.calculateRelevanceScore(right, query);
        if (leftScore !== rightScore) {
          return rightScore - leftScore;
        }
        return new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
      });
    }
    
    if (sort === 'date-asc') {
      return rows.sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime());
    }
    if (sort === 'status') {
      return rows.sort((left, right) => {
        if (left.status === right.status) {
          return new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
        }
        return left.status === 'error' ? -1 : 1;
      });
    }
    return rows.sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime());
  });

  readonly totalExportHistoryPages = computed(() => {
    const total = this.searchedExportHistory().length;
    const pageSize = this.exportHistoryPageSize();
    return Math.max(1, Math.ceil(total / pageSize));
  });

  readonly displayedExportHistory = computed(() => {
    const searched = this.searchedExportHistory();
    const page = this.exportHistoryPage();
    const pageSize = this.exportHistoryPageSize();
    const start = (page - 1) * pageSize;
    const end = start + pageSize;
    return searched.slice(start, end);
  });

  readonly visibleExportIds = computed(() => {
    return new Set(this.displayedExportHistory().map((item) => item.id));
  });

  readonly isAllVisibleSelected = computed(() => {
    const visible = this.visibleExportIds();
    if (visible.size === 0) {
      return false;
    }
    const selected = this.selectedExportIds();
    return Array.from(visible).every((id) => selected.has(id));
  });

  readonly selectedExportCount = computed(() => {
    return this.selectedExportIds().size;
  });

  readonly hasActiveExportSearch = computed(() => {
    return this.exportHistorySearch().trim().length > 0;
  });

  readonly exportHistoryStats = computed(() => {
    const items = this.exportHistory();
    const total = items.length;
    const successful = items.filter((item) => item.status === 'success').length;
    const failed = items.filter((item) => item.status === 'error').length;
    const successRate = total === 0 ? 0 : Math.round((successful / total) * 100);

    const excelCount = items.filter((item) =>
      item.operationsFormat === 'excel'
    ).length;
    const jsonCount = items.filter((item) =>
      item.operationsFormat === 'json'
    ).length;

    return {
      total,
      successful,
      failed,
      successRate,
      excelCount,
      jsonCount,
    };
  });

  readonly exportHistoryTrends = computed(() => {
    const rows = this.exportHistory();
    const now = new Date();
    const dayMs = 24 * 60 * 60 * 1000;
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const weekStart = todayStart - (6 * dayMs);

    let todayCount = 0;
    let last7DaysCount = 0;

    for (const item of rows) {
      const createdAt = new Date(item.createdAt).getTime();
      if (Number.isNaN(createdAt)) {
        continue;
      }
      if (createdAt >= todayStart) {
        todayCount += 1;
      }
      if (createdAt >= weekStart) {
        last7DaysCount += 1;
      }
    }

    const stats = this.exportHistoryStats();
    const dominantFormat = stats.excelCount === stats.jsonCount
      ? 'Mixte'
      : (stats.excelCount > stats.jsonCount ? 'Excel' : 'JSON');

    return {
      todayCount,
      last7DaysCount,
      trashCount: this.activeExportTrash().length,
      dominantFormat
    };
  });

  readonly activeExportTrash = computed(() => {
    const trash = this.exportTrash();
    const now = new Date();
    const expirationMs = this.EXPORT_TRASH_EXPIRATION_DAYS * 24 * 60 * 60 * 1000;

    return trash.filter((item) => {
      const deletedTime = new Date(item.deletedAt).getTime();
      const ageMs = now.getTime() - deletedTime;
      return ageMs < expirationMs;
    });
  });

  constructor() {
    this.restoreExportHistory();
    this.restoreExportTrash();

    const now = new Date();
    this.fromDate.set(this.toDateInputValue(new Date(now.getFullYear(), now.getMonth(), 1)));
    this.toDate.set(this.toDateInputValue(new Date(now.getFullYear(), now.getMonth() + 1, 0)));
    this.restoreStateFromUrl();
    void this.load();
  }

  // Période partagée dans l'adresse (?du=…&au=…) : un lien
  // copié, un rechargement ou le bouton Précédent retrouvent le même écran.
  private restoreStateFromUrl(): void {
    const params = this.route?.snapshot.queryParamMap;
    if (!params) {
      return;
    }
    const isIsoDate = (value: string | null): value is string =>
      !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(value).getTime());
    const from = params.get('du');
    const to = params.get('au');
    if (isIsoDate(from) && isIsoDate(to) && from <= to) {
      this.fromDate.set(from);
      this.toDate.set(to);
    }
  }

  private syncStateToUrl(queryParams: Record<string, string | null>): void {
    if (!this.route) {
      return;
    }
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl: true
    }).catch(() => undefined);
  }

  ngOnDestroy(): void {
    if (this.exportToastTimeout != null) {
      clearTimeout(this.exportToastTimeout);
      this.exportToastTimeout = null;
    }
    this.activeOfficeSyncEffect.destroy();
  }

  async onDateRangeChange(range?: DateRangeValue): Promise<void> {
    if (range) {
      this.fromDate.set(range.from);
      this.toDate.set(range.to);
      this.syncStateToUrl({ du: range.from || null, au: range.to || null });
    }
    this.debtorPage.set(1);
    await this.load();
  }

  async onOfficeChange(value: string): Promise<void> {
    const parsed = Number(value);
    const nextOfficeId = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
    if (nextOfficeId === null) {
      if (this.isAllOfficesOverride() && this.selectedOfficeId() === null) {
        return;
      }

      this.isAllOfficesOverride.set(true);
      this.selectedOfficeId.set(null);
      this.selectedUserId.set(null);
      this.debtorPage.set(1);
      await this.load();
      return;
    }

    this.isAllOfficesOverride.set(false);
    if (nextOfficeId === this.selectedOfficeId() && this.authService.activeOfficeId() === nextOfficeId) {
      return;
    }

    if (this.authService.activeOfficeId() === nextOfficeId) {
      this.selectedOfficeId.set(nextOfficeId);
      this.selectedUserId.set(null);
      this.debtorPage.set(1);
      await this.load();
      return;
    }

    this.authService.setActiveOfficeId(nextOfficeId);
  }

  async onUserChange(value: string): Promise<void> {
    const parsed = Number(value);
    this.selectedUserId.set(Number.isInteger(parsed) && parsed > 0 ? parsed : 'all');
    this.debtorPage.set(1);
    await this.load();
  }

  retrocessionLabel(operation: BillingOperation): string {
    return `${BillingPage.SCREEN_RATE_FORMAT.format(operation.retrocessionPercent / 100)} pour ${operation.retrocessionShortName}`;
  }

  /** « Retirée le 1 janv. 2027 par Camille Morel » */
  waivedLabel({ at, by }: { at: string; by: string }): string {
    return `Retirée le ${this.formatDay(at)}${by ? ` par ${by}` : ''}`;
  }

  /** Coche affichée tout de suite, remise comme avant si le serveur refuse. */
  async togglePointed(operation: BillingOperation, pointed: boolean): Promise<void> {
    const mark = (value: boolean) => this.operations.update((items) =>
      items.map((item) => item.id === operation.id ? { ...item, isPointed: value } : item));
    this.errorMessage.set('');
    mark(pointed);
    try {
      await this.api.setBillingOperationPointed(operation.id, pointed);
    } catch {
      mark(!pointed);
      this.errorMessage.set(`Le pointage n'a pas pu être enregistré. ${BillingPage.RETRY_HINT}`);
    }
  }

  toggleDepositMenu(): void {
    const nextState = !this.isDepositMenuOpen();
    this.isDepositMenuOpen.set(nextState);
    if (nextState) {
      this.isExportMenuOpen.set(false);
    }
  }

  toggleExportMenu(): void {
    if (!this.canExportBilling()) {
      this.isExportMenuOpen.set(false);
      return;
    }

    const nextState = !this.isExportMenuOpen();
    this.isExportMenuOpen.set(nextState);
    if (nextState) {
      this.isDepositMenuOpen.set(false);
    }
  }

  closeActionMenus(): void {
    this.isDepositMenuOpen.set(false);
    this.isExportMenuOpen.set(false);
  }

  // Échap ferme la fenêtre, sauf si un calendrier est ouvert par-dessus.
  onModalEscape(event: Event, close: () => void): void {
    const host = event.currentTarget as HTMLElement | null;
    if (host?.querySelector('.os-dp-popup')) {
      return;
    }
    close.call(this);
  }

  // Échap dans un menu de l'en-tête : on le referme et on rend le focus à son bouton.
  closeActionMenu(event: Event, toggle: HTMLElement): void {
    if (!this.isDepositMenuOpen() && !this.isExportMenuOpen()) {
      return;
    }
    event.stopPropagation();
    this.closeActionMenus();
    toggle.focus();
  }

  // Entrée dans un champ ou clic sur le bouton principal d'une fenêtre. On ignore l'envoi
  // tant qu'un calendrier est ouvert par-dessus (Entrée y sert à choisir une date).
  onModalSubmit(event: Event, action: () => unknown): void {
    const form = event.target as HTMLElement | null;
    if (form?.querySelector('.os-dp-popup') || this.isSaving()) {
      return;
    }
    void action.call(this);
  }

  async submitExpense(): Promise<void> {
    this.expenseSubmitAttempted.set(true);
    const invalidFieldId = this.expenseInvalidFieldId();
    await this.saveExpense();
    this.focusFieldById(invalidFieldId);
  }

  private focusFieldById(fieldId: string | null): void {
    if (!fieldId || typeof document === 'undefined') {
      return;
    }
    setTimeout(() => document.getElementById(fieldId)?.focus());
  }

  openExpenseModal(): void {
    if (!this.canManageBilling()) {
      this.errorMessage.set(BillingPage.NO_MANAGE_RIGHT_MESSAGE);
      return;
    }

    this.closeActionMenus();
    this.expenseOccurredAt.set(this.defaultNowDateTimeLocal());
    this.expenseTitle.set('');
    this.expenseAmount.set('');
    this.expensePaymentMethod.set('');
    this.expenseNotes.set('');
    this.expenseSubmitAttempted.set(false);
    this.errorMessage.set('');
    this.successMessage.set('');
    this.isExpenseModalOpen.set(true);
  }

  closeExpenseModal(forceClose = false): void {
    // La date est préremplie : seuls les champs saisis à la main comptent.
    const hasTypedSomething = [this.expenseTitle(), this.expenseAmount(), this.expensePaymentMethod(), this.expenseNotes()]
      .some((value) => String(value ?? '').trim() !== '');
    if (!forceClose && hasTypedSomething && !window.confirm('Fermer sans enregistrer\u00a0?\n\nCe que vous avez saisi sera perdu.')) {
      return;
    }

    this.isExpenseModalOpen.set(false);
  }

  async saveExpense(): Promise<void> {
    if (!this.canManageBilling()) {
      this.errorMessage.set(BillingPage.NO_MANAGE_RIGHT_MESSAGE);
      return;
    }

    const title = this.expenseTitle().trim();
    const amount = Number(this.expenseAmount());
    if (!title || !Number.isFinite(amount) || amount <= 0) {
      this.errorMessage.set(!title
        ? 'Indiquez à quoi correspond la dépense (par exemple\u00a0: loyer, fournitures).'
        : 'Indiquez le montant de la dépense (un nombre supérieur à 0).');
      return;
    }

    this.isSaving.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    try {
      await this.api.createBillingExpense({
        occurredAt: this.fromDateTimeLocalValue(this.expenseOccurredAt()) ?? new Date().toISOString(),
        officeId: this.selectedOfficeId(),
        ownerUserId: this.selectedOwnerId(),
        title,
        amount,
        currency: 'EUR',
        paymentMethod: this.expensePaymentMethod().trim(),
        notes: this.expenseNotes().trim()
      });
      this.successMessage.set('Dépense enregistrée.');
      this.closeExpenseModal(true);
      await this.load();
    } catch {
      this.errorMessage.set(`La dépense n'a pas pu être enregistrée. ${BillingPage.RETRY_HINT}`);
    } finally {
      this.isSaving.set(false);
    }
  }

  async deleteExpense(expense: BillingOperation): Promise<void> {
    if (!this.canManageBilling() || this.isSaving()) {
      return;
    }
    if (!window.confirm(
      `Supprimer la dépense «\u00a0${expense.title}\u00a0» de ${this.formatMoney(expense.debitCents, expense.currency)}, du ${this.formatDay(expense.occurredAt)}\u00a0?\n\n`
      + 'Elle sera retirée de vos comptes et de vos statistiques. Cette action est définitive.'
    )) {
      return;
    }

    this.isSaving.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    try {
      await this.api.deleteBillingExpense(expense.sourceId);
      this.successMessage.set('Dépense supprimée.');
      await this.load();
    } catch (error) {
      // Refus du serveur (dépense pointée, d'un autre praticien) : son message dit quoi faire.
      const refusal = error instanceof HttpErrorResponse && [403, 409].includes(error.status) ? error.error?.message : null;
      this.errorMessage.set(refusal || `La dépense n'a pas pu être supprimée. ${BillingPage.RETRY_HINT}`);
    } finally {
      this.isSaving.set(false);
    }
  }

  async openDepositModal(type: 'cheque' | 'especes'): Promise<void> {
    if (!this.canManageBilling()) {
      this.errorMessage.set(BillingPage.NO_MANAGE_RIGHT_MESSAGE);
      return;
    }

    this.closeActionMenus();
    this.depositModalType.set(type);
    this.errorMessage.set('');
    this.successMessage.set('');
    this.isDepositListModalOpen.set(true);
    await this.loadDeposits(type);
  }

  closeDepositListModal(): void {
    this.isDepositListModalOpen.set(false);
  }

  async openDepositEditorModal(mode: 'create' | 'edit', deposit?: BillingDepositListItem): Promise<void> {
    if (!this.canManageBilling()) {
      this.errorMessage.set(BillingPage.NO_MANAGE_RIGHT_MESSAGE);
      return;
    }

    const type = this.depositModalType();
    this.depositEditorBaseline = null;
    this.editingDepositId.set(mode === 'edit' ? (deposit?.id ?? null) : null);

    if (mode === 'create') {
      await this.ensureCurrentUserProfile();
    }

    const now = this.defaultNowDateTimeLocal();
    const occurredAt = mode === 'edit' ? this.toDateTimeLocalValue(deposit?.occurredAt ?? '') || now : now;
    this.depositOccurredAt.set(occurredAt);
    this.depositType.set(type);
    this.depositTitle.set(mode === 'edit' ? String(deposit?.title ?? '') : (type === 'especes' ? 'Remise d\'especes' : 'Remise de cheques'));
    if (mode === 'edit') {
      this.depositCode.set(String(deposit?.code ?? ''));
      this.depositBankName.set(String(deposit?.bankName ?? ''));
      this.depositAccountLabel.set(String(deposit?.accountLabel ?? ''));
    } else {
      this.applyCreateDepositUserDefaults();
    }
    this.depositNotes.set(mode === 'edit' ? String(deposit?.notes ?? '') : '');
    this.depositAmount.set(mode === 'edit' ? (Number(deposit?.amountCents ?? 0) / 100).toFixed(2) : '0.00');
    this.depositEditorCandidateIds.set(mode === 'edit' ? [...(deposit?.operationIds ?? [])] : []);
    this.depositCandidateSearch.set('');

    this.isDepositEditorModalOpen.set(true);
    if (mode === 'create') {
      await this.loadDepositCandidates(type);
      this.pruneIncompatibleDepositSelections();
      this.syncDepositAmountFromCandidates();
    } else {
      await this.loadDepositCandidates(type, this.editingDepositId());
    }
    // État de départ, une fois les valeurs proposées chargées.
    if (this.isDepositEditorModalOpen()) {
      this.depositEditorBaseline = this.buildDepositEditorSnapshot();
    }
  }

  /** Tout ce que la fenêtre du bordereau permet de modifier, pour savoir si quelque chose a changé. */
  private buildDepositEditorSnapshot(): string {
    return JSON.stringify([
      this.depositOccurredAt(),
      this.depositTitle(),
      this.depositCode(),
      this.depositBankName(),
      this.depositAccountLabel(),
      this.depositNotes(),
      this.depositAmount(),
      [...this.depositEditorCandidateIds()].sort()
    ]);
  }

  closeDepositEditorModal(forceClose = false): void {
    const hasChanges = this.depositEditorBaseline !== null && this.depositEditorBaseline !== this.buildDepositEditorSnapshot();
    if (!forceClose && hasChanges && !window.confirm('Fermer sans enregistrer\u00a0?\n\nCe que vous avez saisi sera perdu.')) {
      return;
    }

    this.depositEditorBaseline = null;
    this.isDepositEditorModalOpen.set(false);
  }

  onDepositOccurredAtInput(value: string): void {
    const normalized = String(value ?? '');
    this.depositOccurredAt.set(normalized);
    if (this.editingDepositId() == null) {
      this.applyCreateDepositUserDefaults();
    }
  }

  toggleDepositCandidate(operationId: string, checked: boolean): void {
    const candidate = this.depositCandidates().find((item) => item.operationId === operationId);
    if (checked && candidate && !this.isCandidateCompatibleWithDepositType(candidate.paymentMethod, this.depositType())) {
      this.showExportToast('Ce paiement ne correspond pas à ce type de remise (chèques ou espèces).', 'error');
      return;
    }

    const current = this.depositEditorCandidateIds();
    if (checked) {
      if (!current.includes(operationId)) {
        this.depositEditorCandidateIds.set([...current, operationId]);
      }
      this.syncDepositAmountFromCandidates();
      return;
    }
    this.depositEditorCandidateIds.set(current.filter((id) => id !== operationId));
    this.syncDepositAmountFromCandidates();
  }

  toggleDepositGroup(group: DepositCandidateGroup, checked: boolean): void {
    const groupIds = group.invoices.map((inv) => inv.operationId);
    const current = new Set(this.depositEditorCandidateIds());
    
    if (checked) {
      groupIds.forEach((id) => current.add(id));
    } else {
      groupIds.forEach((id) => current.delete(id));
    }
    
    this.depositEditorCandidateIds.set(Array.from(current));
    this.syncDepositAmountFromCandidates();
  }

  toggleSelectAllFilteredDepositCandidates(checked: boolean): void {
    const ids = this.filteredDepositCandidates().map((item) => item.operationId);
    const current = new Set(this.depositEditorCandidateIds());
    if (checked) {
      ids.forEach((id) => current.add(id));
    } else {
      ids.forEach((id) => current.delete(id));
    }
    this.depositEditorCandidateIds.set(Array.from(current));
    this.syncDepositAmountFromCandidates();
  }

  onDepositCandidateSearchInput(value: string): void {
    this.depositCandidateSearch.set(String(value ?? ''));
  }

  async saveDepositEditor(): Promise<void> {
    if (!this.canManageBilling()) {
      this.errorMessage.set(BillingPage.NO_MANAGE_RIGHT_MESSAGE);
      return;
    }

    const isEditing = this.editingDepositId() != null;
    if (!isEditing && this.depositEditorCandidateIds().length === 0) {
      this.errorMessage.set('Cochez au moins un paiement à déposer pour créer le bordereau.');
      return;
    }
    if (!isEditing && this.hasIncompatibleSelectedDepositCandidates()) {
      this.errorMessage.set('Certains paiements cochés ne correspondent pas à ce type de remise. Décochez-les puis réessayez.');
      return;
    }

    const rawAmountStr = String(this.depositAmount() ?? '').replace(',', '.');
    const amount = isEditing
      ? Number(rawAmountStr)
      : Number((this.selectedDepositCandidateAmountCents() / 100).toFixed(2));

    if (!Number.isFinite(amount) || amount <= 0) {
      this.errorMessage.set('Indiquez le montant de la remise (un nombre supérieur à 0).');
      return;
    }

    this.isSaving.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    try {
      const editingId = this.editingDepositId();
      if (editingId) {
        await this.api.updateBillingDeposit(editingId, {
          occurredAt: this.fromDateTimeLocalValue(this.depositOccurredAt()) ?? new Date().toISOString(),
          code: this.depositCode().trim(),
          bankName: this.depositBankName().trim(),
          accountLabel: this.depositAccountLabel().trim(),
          title: this.depositTitle().trim(),
          notes: this.depositNotes().trim(),
          amount,
          operationIds: this.depositEditorCandidateIds()
        });
        this.successMessage.set('Bordereau mis à jour.');
      } else {
        await this.api.createBillingDeposit({
          occurredAt: this.fromDateTimeLocalValue(this.depositOccurredAt()) ?? new Date().toISOString(),
          officeId: this.selectedOfficeId(),
          ownerUserId: this.selectedOwnerId(),
          type: this.depositModalType(),
          depositCode: this.depositCode().trim(),
          bankName: this.depositBankName().trim(),
          accountLabel: this.depositAccountLabel().trim(),
          amount,
          currency: 'EUR',
          operationIds: this.depositEditorCandidateIds()
        });
        this.successMessage.set('Bordereau enregistré.');
      }

      this.closeDepositEditorModal(true);
      await this.loadDeposits(this.depositModalType());
      await this.load();
    } catch {
      this.errorMessage.set(`Le bordereau n'a pas pu être enregistré. ${BillingPage.RETRY_HINT}`);
    } finally {
      this.isSaving.set(false);
    }
  }

  async deleteDeposit(depositId: number): Promise<void> {
    if (!this.canManageBilling()) {
      this.errorMessage.set(BillingPage.NO_MANAGE_RIGHT_MESSAGE);
      return;
    }

    const deposit = this.deposits().find((item) => item.id === depositId);
    const depositName = String(deposit?.title || deposit?.code || '').trim();
    const isCash = (deposit?.type ?? this.depositModalType()) === 'especes';
    const confirmed = window.confirm(
      `Supprimer le bordereau${depositName ? ` «\u00a0${depositName}\u00a0»` : ''}\u00a0?\n\n`
      + (isCash
        ? 'Les espèces qu\'il contient redeviendront «\u00a0à déposer\u00a0». '
        : 'Les chèques qu\'il contient redeviendront «\u00a0à déposer\u00a0». ')
      + 'Cette action est définitive.'
    );
    if (!confirmed) {
      return;
    }

    this.isSaving.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    try {
      await this.api.deleteBillingDeposit(depositId);
      this.successMessage.set('Bordereau supprimé.');
      await this.loadDeposits(this.depositModalType());
      await this.load();
    } catch {
      this.errorMessage.set(`Le bordereau n'a pas pu être supprimé. ${BillingPage.RETRY_HINT}`);
    } finally {
      this.isSaving.set(false);
    }
  }

  async downloadDepositSourceDocument(deposit: BillingDepositListItem): Promise<void> {
    this.errorMessage.set('');
    try {
      const url = URL.createObjectURL(await this.api.getBillingDepositSourceDocument(deposit.id));
      const link = document.createElement('a');
      link.href = url;
      link.download = `bordereau-origine-${deposit.code || deposit.id}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      this.errorMessage.set('Le bordereau d\'origine n\'a pas pu être téléchargé. Réessayez dans un instant.');
    }
  }

  async downloadDepositPdf(depositId: number): Promise<void> {
    this.errorMessage.set('');
    try {
      const [detail, profile] = await Promise.all([
        this.api.getBillingDepositDetail(depositId),
        this.api.getMyUserProfile().catch(() => null)
      ]);
      const JsPdf = await this.loadJsPdf();
      const pdf = this.buildDepositPdf(detail, JsPdf, profile);
      pdf.save(`bordereau-${detail.deposit.code || depositId}.pdf`);
    } catch {
      this.errorMessage.set('Le PDF du bordereau n\'a pas pu être créé. Réessayez dans un instant.');
    }
  }

  private async loadDeposits(type: 'cheque' | 'especes'): Promise<void> {
    this.isLoadingDeposits.set(true);
    try {
      const rows = await this.api.getBillingDeposits(type, this.selectedOfficeId(), this.selectedUserId());
      this.deposits.set(rows);
    } catch {
      this.errorMessage.set(`La liste des remises n'a pas pu être chargée. ${BillingPage.RETRY_HINT}`);
    } finally {
      this.isLoadingDeposits.set(false);
    }
  }

  private async loadDepositCandidates(type: 'cheque' | 'especes', currentDepositId?: number | null): Promise<void> {
    this.isLoadingDepositCandidates.set(true);
    try {
      const rows = await this.api.getBillingDepositCandidates(type, this.selectedOfficeId(), currentDepositId, this.selectedUserId());
      this.depositCandidates.set(rows);
    } catch {
      this.errorMessage.set(`Les paiements à déposer n'ont pas pu être chargés. ${BillingPage.RETRY_HINT}`);
    } finally {
      this.isLoadingDepositCandidates.set(false);
    }
  }

  private syncDepositAmountFromCandidates(): void {
    if (this.editingDepositId() != null) {
      return;
    }
    const amount = this.selectedDepositCandidateAmountCents() / 100;
    this.depositAmount.set(amount.toFixed(2));
  }

  private pruneIncompatibleDepositSelections(): void {
    const type = this.depositType();
    const allowedIds = new Set(
      this.depositCandidates()
        .filter((item) => this.isCandidateCompatibleWithDepositType(item.paymentMethod, type))
        .map((item) => item.operationId)
    );

    const next = this.depositEditorCandidateIds().filter((id) => allowedIds.has(id));
    if (next.length !== this.depositEditorCandidateIds().length) {
      this.depositEditorCandidateIds.set(next);
    }
  }

  private isCandidateCompatibleWithDepositType(paymentMethod: string, type: 'cheque' | 'especes'): boolean {
    const normalized = this.normalizePaymentMethod(paymentMethod);
    if (!normalized) {
      return false;
    }

    if (type === 'cheque') {
      return normalized.includes('cheque') || normalized.includes('chq') || normalized.includes('check');
    }

    return normalized.includes('espece') || normalized.includes('cash') || normalized.includes('liquide');
  }

  private normalizePaymentMethod(value: string): string {
    const source = String(value ?? '').toLowerCase().trim();
    if (!source) {
      return '';
    }
    return source
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  private toDateTimeLocalValue(value: string): string {
    const date = new Date(String(value ?? '').trim());
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}`;
  }

  private async loadJsPdf(): Promise<typeof import('jspdf').jsPDF> {
    const module = await import('jspdf');
    return module.jsPDF;
  }

  private buildDepositPdf(detail: BillingDepositDetail, JsPdf: typeof import('jspdf').jsPDF, profile: MyUserProfile | null = null) {
    const pdf = new JsPdf({ unit: 'mm', format: 'a4' });
    const margin = 14;
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const contentWidth = pageWidth - margin * 2;
    let y = margin;

    const writeLine = (text: string, fontSize = 10, spacing = 5, bold = false): void => {
      const normalized = String(text ?? '').trim();
      if (!normalized) {
        return;
      }
      pdf.setFont('helvetica', bold ? 'bold' : 'normal');
      pdf.setFontSize(fontSize);
      const lines = pdf.splitTextToSize(normalized, contentWidth) as string[];
      pdf.text(lines, margin, y);
      y += lines.length * spacing;
    };

    writeLine(detail.office.name || 'Cabinet', 14, 6, true);
    writeLine([detail.office.address1, detail.office.address2].filter(Boolean).join(' - '), 10, 5);
    writeLine(`${detail.office.postalCode} ${detail.office.city} ${detail.office.country}`.trim(), 10, 5);
    writeLine([detail.office.phone, detail.office.email].filter(Boolean).join(' - '), 10, 6);

    y += 3;
    pdf.setDrawColor(210, 219, 230);
    pdf.line(margin, y, pageWidth - margin, y);
    y += 7;

    writeLine(`Bordereau ${detail.deposit.type === 'especes' ? 'd\'espèces' : 'de chèques'}`, 13, 6, true);
    writeLine(`Code: ${detail.deposit.code || '-'}   Date: ${this.formatDateTime(detail.deposit.occurredAt)}`);
    writeLine(`Banque: ${detail.deposit.bankName || '-'}   Compte: ${detail.deposit.accountLabel || '-'}`);
    writeLine(`Montant: ${this.formatCurrency(detail.deposit.amountCents, detail.deposit.currency)}`, 10, 6, true);

    pdf.setFont('helvetica', 'bold');
    pdf.text('Consultations / paiements rattachés', margin, y);
    y += 6;

    for (const item of detail.items) {
      const line = `${this.formatDateTime(item.occurredAt)} | ${item.invoiceNumber || '-'} | ${item.patientName} | ${this.formatCurrency(item.amountCents, item.currency)}`;
      writeLine(line, 9, 4.5);
      if (y > 280) {
        pdf.addPage();
        y = margin;
      }
    }

    this.pdfBuilder.writeUnifiedFooter(pdf, { margin, pageWidth, pageHeight, profile, office: null });

    return pdf;
  }

  async exportOperations(format: 'json' | 'excel', mode: 'standard' | 'analytical' = 'standard'): Promise<void> {
    this.closeActionMenus();
    if (!this.canExportBilling()) {
      this.errorMessage.set(BillingPage.NO_EXPORT_RIGHT_MESSAGE);
      return;
    }

    this.isSaving.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    try {
      const blob = await this.api.exportBillingOperations(format, {
        ...this.buildFilters(),
        mode
      });
      const extension = format === 'json' ? 'json' : 'csv';
      const fileName = `comptabilite-${mode}-${new Date().toISOString().slice(0, 10)}.${extension}`;
      this.downloadBlob(blob, fileName);
      this.successMessage.set('Export terminé\u00a0: le fichier est dans vos téléchargements.');
    } catch {
      this.errorMessage.set(`L'export n'a pas pu être créé. ${BillingPage.RETRY_HINT}`);
    } finally {
      this.isSaving.set(false);
    }
  }

  async exportRecettesJournal(): Promise<void> {
    this.closeActionMenus();
    if (!this.canExportBilling()) {
      this.errorMessage.set(BillingPage.NO_EXPORT_RIGHT_MESSAGE);
      return;
    }

    this.isSaving.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    try {
      const filters = this.buildFilters();
      const blob = await this.api.exportRecettesJournal({
        from: filters.from,
        to: filters.to,
        officeId: filters.officeId,
        userId: filters.userId
      });
      const fileName = `livre-recettes-${new Date().toISOString().slice(0, 10)}.csv`;
      this.downloadBlob(blob, fileName);
      this.successMessage.set('Livre des recettes exporté\u00a0: le fichier est dans vos téléchargements.');
    } catch {
      this.errorMessage.set(`Le livre des recettes n'a pas pu être exporté. ${BillingPage.RETRY_HINT}`);
    } finally {
      this.isSaving.set(false);
    }
  }

  async exportSnapshotPack(format: 'json' | 'excel'): Promise<void> {
    this.closeActionMenus();
    if (!this.canExportBilling()) {
      this.errorMessage.set(BillingPage.NO_EXPORT_RIGHT_MESSAGE);
      this.showExportToast('Export non autorisé pour votre compte.', 'error');
      return;
    }
    if (this.isSnapshotExporting()) {
      this.errorMessage.set('Un export complet est déjà en cours. Patientez quelques instants.');
      this.showExportToast('Un export complet est déjà en cours.', 'error');
      return;
    }

    const createdAt = new Date().toISOString();
    const sessionId = this.buildExportSessionId();
    const label = `Export complet ${format === 'json' ? 'JSON' : 'CSV'}`;

    this.isSnapshotExporting.set(true);
    this.isSaving.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    try {
      const blob = await this.api.exportBillingOperations(format, {
        ...this.buildFilters(),
        mode: 'analytical'
      });

      const extension = format === 'json' ? 'json' : 'csv';
      const datePart = new Date().toISOString().slice(0, 10);
      this.downloadBlob(blob, `snapshot-comptabilite-analytical-${datePart}-${sessionId}.${extension}`);
      this.successMessage.set(`${label} téléchargé\u00a0: le fichier est dans vos téléchargements.`);
      this.showExportToast('Export complet terminé.', 'success');
      this.pushExportHistory({
        id: `${createdAt}-success-${Math.random().toString(36).slice(2, 8)}`,
        sessionId,
        label,
        operationsFormat: format,
        status: 'success',
        createdAt
      });
    } catch {
      this.errorMessage.set(`L'export complet n'a pas pu être créé. ${BillingPage.RETRY_HINT}`);
      this.showExportToast('L\'export complet a échoué.', 'error');
      this.pushExportHistory({
        id: `${createdAt}-error-${Math.random().toString(36).slice(2, 8)}`,
        sessionId,
        label,
        operationsFormat: format,
        status: 'error',
        createdAt
      });
    } finally {
      this.isSnapshotExporting.set(false);
      this.isSaving.set(false);
    }
  }

  onDebtorSearchInput(value: string): void {
    this.debtorSearch.set(String(value ?? ''));
    this.debtorPage.set(1);
  }

  setDebtorSort(sortBy: 'name' | 'invoices' | 'outstanding'): void {
    if (this.debtorSort() === sortBy) {
      this.debtorSortDirection.set(this.debtorSortDirection() === 'asc' ? 'desc' : 'asc');
    } else {
      this.debtorSort.set(sortBy);
      this.debtorSortDirection.set(sortBy === 'name' ? 'asc' : 'desc');
    }
    this.debtorPage.set(1);
  }

  previousDebtorPage(): void {
    this.debtorPage.set(Math.max(1, this.debtorPage() - 1));
  }

  nextDebtorPage(): void {
    this.debtorPage.set(Math.min(this.debtorTotalPages(), this.debtorPage() + 1));
  }

  debtorSortIcon(sortBy: 'name' | 'invoices' | 'outstanding'): string {
    if (this.debtorSort() !== sortBy) {
      return 'fa-sort';
    }
    return this.debtorSortDirection() === 'asc' ? 'fa-sort-up' : 'fa-sort-down';
  }

  /** Une consultation compte à son heure de passage, même facturée plus tard. */
  operationMoment(operation: BillingOperation): string {
    return operation.consultationAt || operation.occurredAt;
  }

  /** Moyen de paiement, ou pourquoi il n'y en a pas. */
  paymentLabel(operation: BillingOperation): string {
    if (operation.sourceType === 'consultation') return operation.isFree ? 'Gratuite' : 'Pas encore facturée';
    const methods = (operation.paymentMethods ?? []).join(' + ');
    if (methods || operation.sourceType !== 'invoice') return methods;
    if (operation.creditCents === 0) return 'Gratuite';
    return operation.remainingAmountCents >= operation.creditCents ? 'Non payée' : 'Non précisé';
  }

  toggleOperationsSort(): void {
    this.operationsSortDirection.update((direction) => direction === 'asc' ? 'desc' : 'asc');
  }

  formatTime(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(date);
  }

  formatDay(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
  }

  formatDateTime(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return value;
    }

    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  }

  // Réservé aux PDF et aux exports (jsPDF ne rend pas l'espace insécable fine d'Intl).
  formatCurrency(cents: number, currency = 'EUR'): string {
    return `${(Number(cents ?? 0) / 100).toFixed(2)} ${currency}`;
  }

  // Montant affiché à l'écran, à la française : « 60,00 € ».
  formatMoney(cents: number, currency = 'EUR'): string {
    const code = String(currency || 'EUR').trim().toUpperCase() || 'EUR';
    let format = this.screenMoneyFormats.get(code);
    if (!format) {
      try {
        format = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: code });
      } catch {
        // Devise inconnue d'Intl : on retombe sur l'euro plutôt que de casser l'affichage.
        format = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
      }
      this.screenMoneyFormats.set(code, format);
    }
    return format.format(Number(cents ?? 0) / 100);
  }

  // Évolution en pourcentage, avec son signe : « +12,50 % ».
  formatPercent(value: number): string {
    const normalized = Number.isFinite(value) ? value : 0;
    return BillingPage.SCREEN_SIGNED_PERCENT_FORMAT.format(normalized / 100);
  }

  debtorAriaSort(sortBy: 'name' | 'invoices' | 'outstanding'): 'ascending' | 'descending' | null {
    if (this.debtorSort() !== sortBy) {
      return null;
    }
    return this.debtorSortDirection() === 'asc' ? 'ascending' : 'descending';
  }

  private async load(): Promise<void> {
    this.isLoading.set(true);
    this.errorMessage.set('');
    try {
      const filters = this.buildFilters();
      const [operationsResult, insightsResult, forecastResult] = await Promise.allSettled([
        this.api.getBillingOperations(filters),
        this.api.getBillingInsights({
          from: filters.from,
          to: filters.to,
          officeId: filters.officeId,
          userId: filters.userId
        }),
        this.api.getBillingForecast(filters.officeId, filters.userId)
      ]);

      if (operationsResult.status === 'fulfilled') {
        this.applyPayload(operationsResult.value);
      } else {
        throw operationsResult.reason;
      }

      this.billingInsights.set(insightsResult.status === 'fulfilled' ? insightsResult.value : null);
      this.billingForecast.set(forecastResult.status === 'fulfilled' ? forecastResult.value : null);
    } catch {
      this.errorMessage.set(`Les opérations n'ont pas pu être chargées. ${BillingPage.RETRY_HINT}`);
    } finally {
      this.isLoading.set(false);
    }
  }

  private pushExportHistory(item: ExportHistoryItem): void {
    const next = [item, ...this.exportHistory()].slice(0, 100);
    this.exportHistory.set(next);
    this.persistExportHistory(next);
  }

  setExportHistoryFilter(filter: 'all' | 'success' | 'error'): void {
    this.exportHistoryFilter.set(filter);
    this.exportHistoryPage.set(1);
  }

  setExportHistoryFormatFilter(format: 'all' | 'json' | 'excel'): void {
    this.exportHistoryFormatFilter.set(format);
    this.exportHistoryPage.set(1);
  }

  setExportHistorySort(sort: 'date-desc' | 'date-asc' | 'status' | 'relevance'): void {
    this.exportHistorySort.set(sort);
    this.exportHistoryPage.set(1);
  }

  onExportHistorySearchInput(value: string): void {
    this.exportHistorySearch.set(String(value ?? ''));
    this.exportHistoryPage.set(1);
  }

  nextExportHistoryPage(): void {
    const current = this.exportHistoryPage();
    const total = this.totalExportHistoryPages();
    if (current < total) {
      this.exportHistoryPage.set(current + 1);
    }
  }

  prevExportHistoryPage(): void {
    const current = this.exportHistoryPage();
    if (current > 1) {
      this.exportHistoryPage.set(current - 1);
    }
  }

  clearExportHistory(): void {
    const count = this.exportHistory().length;
    if (count === 0) {
      return;
    }
    const confirmed = window.confirm(
      `Vider l'historique des exports (${count} ligne${count > 1 ? 's' : ''})\u00a0?\n\n`
      + 'La liste sera effacée sans passer par la corbeille. Cette action est définitive. '
      + 'Les fichiers déjà téléchargés sur votre ordinateur ne sont pas supprimés.'
    );
    if (!confirmed) {
      return;
    }

    this.exportHistory.set([]);
    this.persistExportHistory([]);
  }

  cleanupOldExportHistory(): void {
    const current = this.exportHistory();
    const cleaned = this.cleanupExpiredExportHistory(current);
    const removed = current.length - cleaned.length;
    
    if (removed > 0) {
      const confirmed = window.confirm(
        `Retirer de l'historique ${removed} export${removed > 1 ? 's' : ''} de plus de ${BillingPage.EXPORT_HISTORY_EXPIRATION_DAYS}\u00a0jours\u00a0?\n\n`
        + 'Ces lignes seront effacées sans passer par la corbeille. Cette action est définitive. '
        + 'Les fichiers déjà téléchargés sur votre ordinateur ne sont pas supprimés.'
      );
      if (!confirmed) {
        return;
      }

      this.exportHistory.set(cleaned);
      this.persistExportHistory(cleaned);
      this.showExportToast(`${removed} ancien(s) export(s) retiré(s) de l'historique.`, 'success');
    } else {
      this.showExportToast('Aucun export de plus de 30 jours à retirer.', 'success');
    }
  }

  async copyExportSessionId(sessionId: string): Promise<void> {
    const normalized = String(sessionId ?? '').trim();
    if (!normalized) {
      this.showExportToast('Cet export n\'a pas de référence à copier.', 'error');
      return;
    }

    try {
      await navigator.clipboard.writeText(normalized);
      this.showExportToast(`Référence ${normalized} copiée.`, 'success');
    } catch {
      this.showExportToast('La référence n\'a pas pu être copiée.', 'error');
    }
  }

  toggleExportIdSelection(id: string): void {
    const next = new Set(this.selectedExportIds());
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    this.selectedExportIds.set(next);
  }

  selectAllVisibleExportIds(): void {
    const visible = this.visibleExportIds();
    const next = new Set(this.selectedExportIds());
    visible.forEach((id) => next.add(id));
    this.selectedExportIds.set(next);
  }

  deselectAllVisibleExportIds(): void {
    const visible = this.visibleExportIds();
    const next = new Set(this.selectedExportIds());
    visible.forEach((id) => next.delete(id));
    this.selectedExportIds.set(next);
  }

  async copySelectedExportSessionIds(): Promise<void> {
    const selected = this.selectedExportIds();
    if (selected.size === 0) {
      this.showExportToast('Cochez d\'abord au moins un export.', 'error');
      return;
    }

    const allExports = this.exportHistory();
    const sessionIds = Array.from(selected)
      .map((id) => allExports.find((item) => item.id === id))
      .filter((item) => item != null)
      .map((item) => item!.sessionId)
      .join('\n');

    try {
      await navigator.clipboard.writeText(sessionIds);
      this.showExportToast(`${selected.size} référence(s) copiée(s).`, 'success');
    } catch {
      this.showExportToast('Les références n\'ont pas pu être copiées.', 'error');
    }
  }

  showDeleteExportConfirm(): void {
    const count = this.selectedExportIds().size;
    if (count === 0) {
      this.showExportToast('Cochez d\'abord au moins un export.', 'error');
      return;
    }
    this.deleteExportConfirmCount.set(count);
    this.isDeleteExportConfirmVisible.set(true);
  }

  cancelDeleteExportConfirm(): void {
    this.isDeleteExportConfirmVisible.set(false);
    this.deleteExportConfirmCount.set(0);
  }

  confirmDeleteSelectedExports(): void {
    const selected = this.selectedExportIds();
    if (selected.size === 0) {
      this.cancelDeleteExportConfirm();
      return;
    }

    const allExports = this.exportHistory();
    const toDelete = allExports.filter((item) => selected.has(item.id));
    const remaining = allExports.filter((item) => !selected.has(item.id));
    const removed = toDelete.length;

    const now = new Date().toISOString();
    const trashItems = toDelete.map((item) => ({
      ...item,
      deletedAt: now
    }));
    const currentTrash = this.exportTrash();
    this.exportTrash.set([...trashItems, ...currentTrash]);
    this.persistExportTrash([...trashItems, ...currentTrash]);

    this.exportHistory.set(remaining);
    this.persistExportHistory(remaining);
    this.selectedExportIds.set(new Set());
    this.cancelDeleteExportConfirm();
    this.showExportToast(`${removed} export(s) dans la corbeille. Récupérables pendant 7 jours.`, 'success');
  }

  showTrashActionConfirm(action: 'restore-all' | 'empty'): void {
    if (this.activeExportTrash().length === 0) {
      this.showExportToast('Aucun export dans la corbeille.', 'error');
      return;
    }
    this.trashActionType.set(action);
    this.isTrashActionConfirmVisible.set(true);
  }

  cancelTrashActionConfirm(): void {
    this.isTrashActionConfirmVisible.set(false);
    this.trashActionType.set(null);
  }

  confirmTrashAction(): void {
    const action = this.trashActionType();
    this.cancelTrashActionConfirm();
    if (action === 'restore-all') {
      this.restoreAllFromTrashNow();
      return;
    }
    if (action === 'empty') {
      this.emptyTrashNow();
    }
  }

  restoreFromTrash(trashItem: TrashExportItem): void {
    const restored: ExportHistoryItem = {
      id: trashItem.id,
      sessionId: trashItem.sessionId,
      label: trashItem.label,
      operationsFormat: trashItem.operationsFormat,
      status: trashItem.status,
      createdAt: trashItem.createdAt
    };

    const currentHistory = this.exportHistory();
    this.exportHistory.set([restored, ...currentHistory]);
    this.persistExportHistory([restored, ...currentHistory]);

    const currentTrash = this.exportTrash();
    const filtered = currentTrash.filter((item) => item.id !== trashItem.id);
    this.exportTrash.set(filtered);
    this.persistExportTrash(filtered);

    this.showExportToast('1 export restauré depuis la corbeille.', 'success');
  }

  restoreAllFromTrash(): void {
    this.showTrashActionConfirm('restore-all');
  }

  emptyTrash(): void {
    this.showTrashActionConfirm('empty');
  }

  private restoreAllFromTrashNow(): void {
    const trash = this.activeExportTrash();
    if (trash.length === 0) {
      this.showExportToast('Aucun export dans la corbeille.', 'error');
      return;
    }

    const restored = trash.map((item) => ({
      id: item.id,
      sessionId: item.sessionId,
      label: item.label,
      operationsFormat: item.operationsFormat,
      status: item.status,
      createdAt: item.createdAt
    }));

    const currentHistory = this.exportHistory();
    this.exportHistory.set([...restored, ...currentHistory]);
    this.persistExportHistory([...restored, ...currentHistory]);

    this.exportTrash.set([]);
    this.persistExportTrash([]);

    this.showExportToast(`${trash.length} export(s) restauré(s) depuis la corbeille.`, 'success');
  }

  private emptyTrashNow(): void {
    this.exportTrash.set([]);
    this.persistExportTrash([]);
    this.showExportToast('Corbeille vidée définitivement.', 'success');
  }

  private calculateRelevanceScore(item: ExportHistoryItem, query: string): number {
    const label = String(item.label ?? '').toLowerCase();
    const sessionId = String(item.sessionId ?? '').toLowerCase();

    if (sessionId.startsWith(query)) {
      return 50;
    }
    if (label.startsWith(query)) {
      return 40;
    }

    const labelWords = label.split(/\s+/);
    for (const word of labelWords) {
      if (word.startsWith(query)) {
        return 30;
      }
    }

    if (sessionId.includes(query)) {
      return 20;
    }
    if (label.includes(query)) {
      return 10;
    }

    return 0;
  }

  exportHistoryCsv(): void {
    const rows = this.searchedExportHistory();
    if (rows.length === 0) {
      this.showExportToast('Aucun élément à exporter.', 'error');
      return;
    }

    const header = ['Date', 'SessionId', 'Label', 'OperationsFormat', 'Status'];
    const csvRows = rows.map((item) => [
      item.createdAt,
      item.sessionId,
      item.label,
      item.operationsFormat,
      item.status
    ]);
    const csv = [header, ...csvRows]
      .map((line) => line.map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`).join(';'))
      .join('\n');

    const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' });
    this.downloadBlob(blob, `export-history-${new Date().toISOString().slice(0, 10)}.csv`);
    this.showExportToast(`${rows.length} export(s) en CSV.`, 'success');
  }

  exportHistoryJson(): void {
    const rows = this.searchedExportHistory();
    if (rows.length === 0) {
      this.showExportToast('Aucun élément à exporter.', 'error');
      return;
    }

    const payload = rows.map((item) => ({
      createdAt: item.createdAt,
      sessionId: item.sessionId,
      label: item.label,
      operationsFormat: item.operationsFormat,
      status: item.status
    }));

    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    this.downloadBlob(blob, `export-history-${new Date().toISOString().slice(0, 10)}.json`);
    this.showExportToast(`${rows.length} export(s) en JSON.`, 'success');
  }

  exportSelectedHistoryCsv(): void {
    const selected = this.selectedExportIds();
    if (selected.size === 0) {
      this.showExportToast('Cochez d\'abord au moins un export.', 'error');
      return;
    }

    const rows = this.searchedExportHistory().filter((item) => selected.has(item.id));
    if (rows.length === 0) {
      this.showExportToast('Aucun élément à exporter.', 'error');
      return;
    }

    const header = ['Date', 'SessionId', 'Label', 'OperationsFormat', 'Status'];
    const csvRows = rows.map((item) => [
      item.createdAt,
      item.sessionId,
      item.label,
      item.operationsFormat,
      item.status
    ]);
    const csv = [header, ...csvRows]
      .map((line) => line.map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`).join(';'))
      .join('\n');

    const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' });
    this.downloadBlob(blob, `export-history-selected-${new Date().toISOString().slice(0, 10)}.csv`);
    this.showExportToast(`${rows.length} export(s) sélectionné(s) en CSV.`, 'success');
  }

  exportSelectedHistoryJson(): void {
    const selected = this.selectedExportIds();
    if (selected.size === 0) {
      this.showExportToast('Cochez d\'abord au moins un export.', 'error');
      return;
    }

    const rows = this.searchedExportHistory().filter((item) => selected.has(item.id));
    if (rows.length === 0) {
      this.showExportToast('Aucun élément à exporter.', 'error');
      return;
    }

    const payload = rows.map((item) => ({
      createdAt: item.createdAt,
      sessionId: item.sessionId,
      label: item.label,
      operationsFormat: item.operationsFormat,
      status: item.status
    }));

    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    this.downloadBlob(blob, `export-history-selected-${new Date().toISOString().slice(0, 10)}.json`);
    this.showExportToast(`${rows.length} export(s) sélectionné(s) en JSON.`, 'success');
  }

  private showExportToast(message: string, type: 'success' | 'error'): void {
    this.exportToastMessage.set(message);
    this.exportToastType.set(type);
    this.isExportToastVisible.set(true);

    if (this.exportToastTimeout != null) {
      clearTimeout(this.exportToastTimeout);
      this.exportToastTimeout = null;
    }

    this.exportToastTimeout = setTimeout(() => {
      this.isExportToastVisible.set(false);
      this.exportToastTimeout = null;
    }, 3000);
  }

  private persistExportHistory(items: ExportHistoryItem[]): void {
    try {
      localStorage.setItem(BillingPage.EXPORT_HISTORY_STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignore storage failures.
    }
  }

  private restoreExportHistory(): void {
    try {
      const raw = localStorage.getItem(BillingPage.EXPORT_HISTORY_STORAGE_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as ExportHistoryItem[];
      if (!Array.isArray(parsed)) {
        return;
      }
      const sanitized: ExportHistoryItem[] = parsed
        .filter((item) => item && typeof item === 'object')
        .slice(0, 100)
        .map((item) => ({
          id: String(item.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
          sessionId: String(item.sessionId ?? this.buildExportSessionId()),
          label: String(item.label ?? 'Export complet'),
          operationsFormat: item.operationsFormat === 'json' ? 'json' as const : 'excel' as const,
          status: item.status === 'error' ? 'error' as const : 'success' as const,
          createdAt: String(item.createdAt ?? new Date().toISOString())
        }));
      
      const cleaned = this.cleanupExpiredExportHistory(sanitized);
      this.exportHistory.set(cleaned);
    } catch {
      this.exportHistory.set([]);
    }
  }

  private buildExportSessionId(): string {
    return Math.random().toString(36).slice(2, 8).toUpperCase();
  }

  private cleanupExpiredExportHistory(items: ExportHistoryItem[]): ExportHistoryItem[] {
    const now = new Date();
    const expirationMs = BillingPage.EXPORT_HISTORY_EXPIRATION_DAYS * 24 * 60 * 60 * 1000;
    
    return items.filter((item) => {
      try {
        const createdTime = new Date(item.createdAt).getTime();
        return now.getTime() - createdTime < expirationMs;
      } catch {
        return false;
      }
    });
  }

  private persistExportTrash(items: TrashExportItem[]): void {
    try {
      localStorage.setItem(this.EXPORT_TRASH_STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignore storage failures.
    }
  }

  private restoreExportTrash(): void {
    try {
      const raw = localStorage.getItem(this.EXPORT_TRASH_STORAGE_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as TrashExportItem[];
      if (!Array.isArray(parsed)) {
        return;
      }
      const sanitized: TrashExportItem[] = parsed
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({
          id: String(item.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
          sessionId: String(item.sessionId ?? this.buildExportSessionId()),
          label: String(item.label ?? 'Export complet'),
          operationsFormat: item.operationsFormat === 'json' ? 'json' as const : 'excel' as const,
          status: item.status === 'error' ? 'error' as const : 'success' as const,
          createdAt: String(item.createdAt ?? new Date().toISOString()),
          deletedAt: String(item.deletedAt ?? new Date().toISOString())
        }));

      const now = new Date();
      const expirationMs = this.EXPORT_TRASH_EXPIRATION_DAYS * 24 * 60 * 60 * 1000;
      const active = sanitized.filter((item) => {
        try {
          const deletedTime = new Date(item.deletedAt).getTime();
          return now.getTime() - deletedTime < expirationMs;
        } catch {
          return false;
        }
      });

      this.exportTrash.set(active);
    } catch {
      this.exportTrash.set([]);
    }
  }

  private applyPayload(payload: BillingOperationsPayload): void {
    this.closeActionMenus();
    this.stats.set(payload.stats ?? null);
    this.waivedRetrocessions.set(payload.waivedRetrocessions ?? []);
    this.canViewPeers.set(payload.canViewPeers === true);
    this.operations.set(payload.operations ?? []);
    this.unbilledConsultations.set(payload.unbilledConsultations ?? []);
    this.showConsultationHour.set(payload.showConsultationHour ?? true);
    this.offices.set(payload.offices ?? []);
    this.users.set(payload.users ?? []);

    const officeIds = new Set((payload.offices ?? []).map((office) => office.id));
    if (this.selectedOfficeId() != null && !officeIds.has(this.selectedOfficeId()!)) {
      this.selectedOfficeId.set(null);
    }

    this.selectedUserId.set(payload.selectedOwnerUserId ?? 'all');
  }

  private selectedOwnerId(): number | null {
    const selected = this.selectedUserId();
    return selected === 'all' ? null : selected;
  }

  private buildFilters(): { from: string; to: string; officeId: number | null; userId: number | 'all' | null } {
    return {
      from: this.fromDate(),
      to: this.toDate(),
      officeId: this.selectedOfficeId(),
      userId: this.selectedUserId()
    };
  }

  private toDateInputValue(value: Date): string {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private async ensureCurrentUserProfile(): Promise<MyUserProfile | null> {
    const existing = this.currentUserProfile();
    if (existing) {
      return existing;
    }

    try {
      const profile = await this.api.getMyUserProfile();
      this.currentUserProfile.set(profile);
      return profile;
    } catch {
      return null;
    }
  }

  private applyCreateDepositUserDefaults(): void {
    if (this.editingDepositId() != null) {
      return;
    }

    const profile = this.currentUserProfile();
    const bankName = String(profile?.bankName ?? '').trim();
    const iban = String(profile?.iban ?? '').trim();
    const code = this.buildCreateDepositCode(profile, this.depositOccurredAt());

    this.depositCode.set(code);
    this.depositBankName.set(bankName);
    this.depositAccountLabel.set(iban);
  }

  private buildCreateDepositCode(profile: MyUserProfile | null, occurredAtLocal: string): string {
    const trigram = this.buildUserTrigram(profile);
    const dayToken = this.formatDepositDateToken(occurredAtLocal);
    return `${trigram}-${dayToken}`;
  }

  private buildUserTrigram(profile: MyUserProfile | null): string {
    const seed = [
      String(profile?.lastName ?? ''),
      String(profile?.firstName ?? ''),
      this.authService.username()
    ]
      .join('')
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Z0-9]/g, '');

    if (seed.length >= 3) {
      return seed.slice(0, 3);
    }

    if (seed.length === 2) {
      return `${seed}X`;
    }

    if (seed.length === 1) {
      return `${seed}XX`;
    }

    return 'USR';
  }

  private formatDepositDateToken(localDateTimeValue: string): string {
    const date = new Date(String(localDateTimeValue ?? '').trim());
    const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
    const yyyy = String(safeDate.getFullYear());
    const mm = String(safeDate.getMonth() + 1).padStart(2, '0');
    const dd = String(safeDate.getDate()).padStart(2, '0');
    return `${yyyy}${mm}${dd}`;
  }

  private defaultNowDateTimeLocal(): string {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}`;
  }

  private fromDateTimeLocalValue(value: string): string | null {
    const normalized = String(value ?? '').trim();
    if (!normalized) {
      return null;
    }

    const date = new Date(normalized);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  private downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
