import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
  viewChild,
  WritableSignal
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { jsPDF } from 'jspdf';
import { DateBound } from '../../shared/date-picker/date-picker.component';

import { ApiService } from '../../core/api.service';
import {
  ConsultationContextPayload,
  CreatePatientConsultationPayload,
  ConsultationDocumentUploadPayload,
  ConsultationRecord,
  ConsultationReasonItem,
  ConsultationUpdatePayload,
  LocationPair,
  OfficeConsultationProfile,
  Patient,
  PatientAntecedentRecord,
  PatientAuditLog,
  PatientDetail,
  PatientDocumentSummary,
  MyUserProfile,
  Office,
  PeoplePickerContact,
  Practitioner,
  UserAgendaPreferences
} from '../../core/api.types';
import { AuthService } from '../../core/auth.service';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { HtmlSanitizerService } from '../../core/html-sanitizer.service';
import { TopbarService } from '../../core/topbar.service';
import { BsTooltipDirective } from '../../core/bs-tooltip.directive';
import { PdfBuilderService, PAYMENT_PENDING_LABEL } from '../../core/pdf-builder.service';
import { ConsultationCanvasComponent } from '../consultation-canvas/consultation-canvas.component';
import { DatePickerComponent } from '../../shared/date-picker/date-picker.component';
import { PatientEmailService } from '../../core/patient-email.service';
import { RelatedPatient, formatRelatedPeople, relatedEntryName, relatedEntryRelation } from '../../core/related-people';

declare const bootstrap: any;

type AntecedentPrecision = 'date' | 'month' | 'year';
type ConsultationEditorSection = 'motifMainHtml' | 'testsHtml' | 'schemaHtml' | 'treatmentsHtml' | 'remarksHtml';
type ConsultationModalTab = 'consultation' | 'documents' | 'courriers' | 'paiement';
type ConsultationAutoSaveState = 'idle' | 'saving' | 'saved' | 'error' | 'disabled';
type ConsultationModalMode = 'edit' | 'create';

type ConsultationReasonSelection = {
  checked: boolean;
  value: string;
  important: boolean;
};

type ConsultationUploadDocument = Omit<ConsultationDocumentUploadPayload, 'documentRef'> & {
  documentRef: string;
  tempKey: string;
};

type ConsultationTimelineGroup = {
  key: string;
  label: string;
  consultations: ConsultationRecord[];
  collapseId: string;
  initiallyOpen: boolean;
  isRecent: boolean;
};

type AntecedentTimelineItem = {
  id: string;
  category: string;
  description: string;
  dateDisplay: string;
  precision: AntecedentPrecision;
  sortKey: number;
  important: boolean;
};

type ConsultationPaymentStatus = 'paid' | 'partial' | 'pending';

type ConsultationPaymentEntry = {
  id: string;
  amount: number;
  currency: string;
  method: string;
  bankName: string;
  chequeNumber: string;
  comment: string;
  paidAt: string;
};

type OfficePatientLetterTemplate = {
  kind: 'payment-reminder' | 'patient-template';
  title: string;
  content: string;
};

type ConsultationBillingState = {
  consultationId: number;
  billingInvoiceId: number | null;
  invoiceNumber: string;
  totalAmount: number;
  currency: string;
  issuedAt: string;
  internalComment: string;
  practitionerName: string;
  invoiceDocumentRef: string;
  paymentStatus: ConsultationPaymentStatus;
  payments: ConsultationPaymentEntry[];
};

const CONSULTATION_BILLING_STORAGE_KEY = 'osteosoft:consultation-billing:v1';
const DEFAULT_PAYMENT_REMINDER_LETTER_TITLE = 'Relance de règlement';
const DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT = `{$CIVILITE},

Suite à la consultation ostéopathique du {$DATECONSULTATION}, il apparaît que la somme de {$MONTANTCONSULTATION} {$DEVISE} n'a pas été réglée à ce jour. Si ceci n'est pas une erreur de ma part, je vous prie de bien vouloir régulariser cette situation par retour de courrier.

Je vous remercie par avance, et vous prie d'agréer mes sincères salutations.`;

type PatientTab = 'consultations' | 'corps' | 'facturation';

// Valeurs du paramètre d'URL ?onglet= (l'onglet Consultations est celui par défaut, sans paramètre).
const PATIENT_TAB_TO_PARAM: Record<PatientTab, string> = {
  consultations: 'consultations',
  corps: 'suivi',
  facturation: 'facturation'
};
const PATIENT_TAB_FROM_PARAM: Record<string, PatientTab | undefined> = {
  consultations: 'consultations',
  suivi: 'corps',
  facturation: 'facturation'
};

@Component({
  selector: 'app-patient-detail-page',
  imports: [RouterLink, ReactiveFormsModule, BsTooltipDirective, DatePickerComponent, DialogFocusDirective],
  templateUrl: './patient-detail.page.html',
  styleUrl: './patient-detail.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PatientDetailPage implements OnInit, OnDestroy {
  private readonly api = inject(ApiService);
  private readonly authService = inject(AuthService);
  private readonly htmlSanitizer = inject(HtmlSanitizerService);
  private readonly pdfBuilder = inject(PdfBuilderService);
  readonly email = inject(PatientEmailService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder);
  private readonly topbar = inject(TopbarService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly amountFormatter = new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  private readonly consultationModalRef = viewChild<ElementRef<HTMLDivElement>>('consultationModal');
  private readonly consultationMotifMainEditorRef = viewChild<ElementRef<HTMLDivElement>>('consultationMotifMainEditor');
  private readonly consultationTestsEditorRef = viewChild<ElementRef<HTMLDivElement>>('consultationTestsEditor');
  private readonly consultationTreatmentsEditorRef = viewChild<ElementRef<HTMLDivElement>>('consultationTreatmentsEditor');
  private readonly consultationRemarksEditorRef = viewChild<ElementRef<HTMLDivElement>>('consultationRemarksEditor');

  private pendingFocusedConsultationId: number | null = null;
  private relatedSearchDebounceId: ReturnType<typeof setTimeout> | null = null;
  private relatedSearchRequestId = 0;
  private primaryDoctorSearchDebounceId: ReturnType<typeof setTimeout> | null = null;
  private primaryDoctorSearchRequestId = 0;
  private patientAutosaveTimer: ReturnType<typeof setInterval> | null = null;
  private consultationAutosaveTimer: ReturnType<typeof setInterval> | null = null;
  private consultationAutosaveStatusTimer: ReturnType<typeof setInterval> | null = null;
  private autosaveToastHideTimer: ReturnType<typeof setTimeout> | null = null;
  private autosaveToastLastShownAt = 0;
  private isPersistingConsultationDraft = false;
  private pendingConsultationDraftSave = false;

  readonly isLoading = signal(true);
  readonly patient = signal<PatientDetail | null>(null);
  readonly consultations = signal<ConsultationRecord[]>([]);
  readonly patientDocuments = signal<PatientDocumentSummary[]>([]);
  readonly preferences = signal<UserAgendaPreferences | null>(null);

  readonly isSaving = signal(false);
  readonly saveError = signal('');
  readonly isLoadingDocuments = signal(false);
  readonly documentActionError = signal('');
  readonly isAutoSavingPatient = signal(false);
  readonly isUploadingPatientDocuments = signal(false);
  readonly isPatientDocumentDragOver = signal(false);
  readonly isUploadingConsultationDocuments = signal(false);
  readonly documentSavingRefs = signal<Record<string, boolean>>({});
  readonly showAuditModal = signal(false);
  readonly isLoadingAuditLogs = signal(false);
  readonly auditLoadError = signal('');
  readonly auditLogs = signal<PatientAuditLog[]>([]);
  readonly activeConsultation = signal<ConsultationRecord | null>(null);
  readonly consultationModalMode = signal<ConsultationModalMode>('edit');
  readonly isSavingConsultation = signal(false);
  readonly isCreatingConsultation = signal(false);
  readonly isGeneratingConsultationPdf = signal(false);
  readonly consultationSaveError = signal('');
  readonly consultationPdfError = signal('');
  readonly consultationActiveTab = signal<ConsultationModalTab>('consultation');
  readonly consultationAutosaveState = signal<ConsultationAutoSaveState>('idle');
  readonly consultationLastSavedAt = signal<number | null>(null);
  readonly consultationAutosaveNowTick = signal(Date.now());
  readonly consultationOfficeId = signal<number | null>(null);
  readonly consultationOfficeName = signal<string | null>(null);
  readonly practitioners = signal<Practitioner[]>([]);
  readonly consultationOfficeProfiles = signal<OfficeConsultationProfile[]>([]);
  readonly consultationReasonSelections = signal<Record<string, ConsultationReasonSelection>>({});
  readonly consultationPendingDocuments = signal<ConsultationUploadDocument[]>([]);
  readonly isConsultationDocumentDragOver = signal(false);
  readonly isLoadingConsultationContext = signal(false);
  private loadConsultationContextPromise: Promise<void> | null = null;
  private hydrateConsultationBillingStatePromises: Map<number, Promise<void>> = new Map();
  readonly consultationMotifMainHtml = signal('');
  readonly consultationTestsHtml = signal('');
  readonly consultationSchemaHtml = signal('');
  readonly consultationTreatmentsHtml = signal('');
  readonly consultationRemarksHtml = signal('');
  readonly consultationBillingChoice = signal<'bill' | 'free' | null>(null);
  readonly isConsultationBillingModalOpen = signal(false);
  readonly isGeneratingConsultationInvoice = signal(false);
  readonly consultationBillingServiceOptions = signal<Array<{ label: string; amountHt: number; tvaRate: number }>>([]);
  readonly consultationBillingPaymentMethodOptions = signal<string[]>([]);
  readonly consultationBillingStates = signal<Record<number, ConsultationBillingState>>({});
  readonly isConsultationPaymentModalOpen = signal(false);
  readonly isSavingConsultationPayment = signal(false);
  readonly editingConsultationPaymentId = signal<string | null>(null);
  readonly consultationOfficePatientLetterTemplates = signal<OfficePatientLetterTemplate[]>([]);
  readonly isPatientLetterComposeModalOpen = signal(false);
  readonly isSavingPatientLetterPdf = signal(false);
  readonly patientLetterComposeError = signal('');
  readonly autosaveToastVisible = signal(false);
  readonly autosaveToastMessage = signal('');

  readonly activePatientTab = signal<PatientTab>('consultations');
  readonly isEditPanelOpen = signal(false);
  readonly expandedGroups = signal<Record<string, boolean>>({});
  readonly expandedConsultationIds = signal<Set<number>>(new Set());

  readonly showRelatedPicker = signal(false);
  readonly relatedSearch = signal('');
  readonly relatedSearchResults = signal<Patient[]>([]);
  readonly selectedRelatedPatients = signal<RelatedPatient[]>([]);
  /** Proches affichés sur la fiche (hors modification). */
  readonly viewRelatedPatients = signal<RelatedPatient[]>([]);
  readonly isSearchingRelated = signal(false);
  readonly primaryDoctorSearch = signal('');
  readonly primaryDoctorSuggestions = signal<PeoplePickerContact[]>([]);
  readonly isSearchingPrimaryDoctor = signal(false);
  // Aucun contact du carnet ne correspond au nom saisi : il y sera ajouté à l'enregistrement.
  readonly primaryDoctorIsNew = signal(false);
  readonly locationPairs = signal<LocationPair[]>([]);
  readonly postalCodeSuggestions = signal<string[]>([]);
  readonly citySuggestions = signal<string[]>([]);
  readonly showPostalCodeSuggestions = signal(false);
  readonly showCitySuggestions = signal(false);
  readonly isAntecedentModalOpen = signal(false);
  readonly antecedentError = signal('');
  readonly antecedentDatePrecision = signal<AntecedentPrecision>('date');
  readonly antecedentDateDisplay = signal('');
  readonly antecedentDateCtrl = new FormControl<string | null>(null);
  private antecedentModalBaseline: string | null = null;
  readonly todayNgbDate: DateBound = (() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
  })();
  readonly antecedentCategory = signal('');
  readonly antecedentDescription = signal('');
  readonly antecedentImportant = signal(false);
  readonly editingAntecedentId = signal<string | null>(null);
  readonly structuredAntecedents = signal<AntecedentTimelineItem[] | null>(null);
  readonly antecedentCategoryOptions = signal<string[]>([
    'Cardiologie',
    'Endocrinologie',
    'Gastro-entérologie',
    'Neurologie',
    'Orthopédie',
    'Psychologie',
    'Pneumologie',
    'Rhumatologie'
  ]);

  readonly isWithdrawingConsent = signal(false);
  readonly withdrawConsentError = signal('');
  readonly withdrawConsentSuccess = signal('');
  readonly isDownloadingConsentPdf = signal(false);

  private readonly editSex = signal<PatientDetail['sex']>('Non renseigne');
  private isSynchronizingLocationFields = false;

  readonly editForm = this.fb.nonNullable.group({
    lastName: ['', [Validators.required, Validators.maxLength(100)]],
    firstName: ['', [Validators.required, Validators.maxLength(100)]],
    sex: ['Non renseigne' as PatientDetail['sex']],
    birthDate: ['', Validators.maxLength(20)],
    mobilePhone: ['', Validators.maxLength(50)],
    landlinePhone: ['', Validators.maxLength(50)],
    email: ['', Validators.maxLength(150)],
    address1: ['', Validators.maxLength(150)],
    address2: ['', Validators.maxLength(150)],
    postalCode: ['', Validators.maxLength(20)],
    city: ['', Validators.maxLength(100)],
    country: ['', Validators.maxLength(80)],
    maritalStatus: ['Non renseigne' as PatientDetail['maritalStatus']],
    childrenCount: [0, [Validators.min(0), Validators.max(50)]],
    occupationOrSchool: ['', Validators.maxLength(200)],
    hobbies: ['', Validators.maxLength(500)],
    primaryDoctor: ['', Validators.maxLength(160)],
    socialSecurityNumber: ['', Validators.maxLength(32)],
    insuranceNumber: ['', Validators.maxLength(120)],
    referredBy: ['', Validators.maxLength(160)],
    manualPreference: ['Non renseigne' as PatientDetail['manualPreference']],
    generalRemarks: ['', Validators.maxLength(5000)],
    relatedPeople: ['', Validators.maxLength(1000)],
    medicalHistory: ['', Validators.maxLength(5000)],
    isDeceased: [false]
  });

  /** ISO date (yyyy-mm-dd) derived from the edit form birth date control */
  private readonly birthDateIso = toSignal(
    this.editForm.controls.birthDate.valueChanges,
    { initialValue: this.editForm.controls.birthDate.value ?? '' }
  );

  /** Today's date in YYYY-MM-DD format — used as max for the birth date input */
  readonly todayIso = new Date().toISOString().slice(0, 10);

  readonly consultationEditForm = this.fb.nonNullable.group({
    startedAtLocal: ['', [Validators.required]],
    practitioner: ['', [Validators.maxLength(160)]],
    title: ['', [Validators.maxLength(200)]],
    important: [false],
    heightCm: [''],
    weightKg: [''],
    evaBefore: [0, [Validators.min(0), Validators.max(10)]],
    evaAfter: [0, [Validators.min(0), Validators.max(10)]],
    profile: ['Adulte', [Validators.maxLength(120)]]
  });

  readonly consultationBillingForm = this.fb.nonNullable.group({
    serviceLabel: ['Consultation d\'ostéopathie'],
    quantity: [1],
    amountHt: [55],
    tvaRate: [0],
    sex: ['Non renseigne'],
    lastName: [''],
    firstName: [''],
    mobilePhone: [''],
    email: [''],
    birthDate: [''],
    address1: [''],
    address2: [''],
    postalCode: [''],
    city: [''],
    country: ['France'],
    socialSecurityNumber: [''],
    insurance: [''],
    documentName: ['Facture acquittee'],
    additionalMentions: ['Non renseigne'],
    includeSignature: [true],
    internalComment: [''],
    paymentMethod: [PAYMENT_PENDING_LABEL]
  });

  readonly consultationPaymentEditForm = this.fb.nonNullable.group({
    amount: ['0'],
    method: [''],
    bankName: [''],
    chequeNumber: [''],
    comment: [''],
    paidAtLocal: ['']
  });

  readonly patientLetterComposeForm = this.fb.nonNullable.group({
    date: [''],
    templateIndex: [''],
    subject: ['', [Validators.maxLength(200)]],
    recipient: ['', [Validators.maxLength(1000)]],
    content: ['', [Validators.maxLength(20000)]]
  });

  private readonly consultationProfileValue = toSignal(
    this.consultationEditForm.controls.profile.valueChanges,
    { initialValue: this.consultationEditForm.controls.profile.value }
  );
  private readonly consultationHeightValue = toSignal(
    this.consultationEditForm.controls.heightCm.valueChanges,
    { initialValue: this.consultationEditForm.controls.heightCm.value }
  );
  private readonly consultationWeightValue = toSignal(
    this.consultationEditForm.controls.weightKg.valueChanges,
    { initialValue: this.consultationEditForm.controls.weightKg.value }
  );

  readonly canEditPatient = computed(() => this.authService.hasPermission('create-patient-record'));
  readonly canDeletePatient = computed(() => this.authService.hasPermission('delete-patient-record'));
  readonly canCreateConsultation = computed(() => this.authService.hasPermission('create-consultation'));
  readonly canCreateAppointment = computed(() => this.authService.hasPermission('create-appointment') && this.authService.hasPermission('read-agenda'));
  /** Vrai quand on arrive juste après la création de la fiche (bandeau « et maintenant ? »). */
  readonly isJustCreated = signal(false);
  readonly canInvoiceConsultation = computed(() => this.authService.hasPermission('invoice-consultation'));
  readonly canCancelInvoice = computed(() => this.authService.hasPermission('cancel-invoice'));
  readonly canManagePayments = computed(() => this.authService.hasPermission('mark-payment'));

  readonly sexIcon = computed(() => {
    const sex = this.patient()?.sex;
    if (sex === 'Femme') return 'fa-solid fa-venus';
    if (sex === 'Homme') return 'fa-solid fa-mars';
    return 'fa-solid fa-genderless';
  });

  readonly sexColorClass = computed(() => {
    const sex = this.patient()?.sex;
    if (sex === 'Femme') return 'text-danger';
    if (sex === 'Homme') return 'text-primary';
    return 'text-secondary';
  });

  readonly editSexValue = this.editSex.asReadonly();

  readonly birthDateLabel = computed(() => {
    const birthDate = this.patient()?.birthDate;
    return birthDate ? this.formatLongDate(birthDate) : '';
  });

  readonly editAgeText = computed(() => {
    const birthDate = this.birthDateIso();
    if (!birthDate) {
      return '';
    }

    const date = new Date(birthDate);
    if (Number.isNaN(date.getTime())) {
      return '';
    }

    const now = new Date();
    let age = now.getFullYear() - date.getFullYear();
    const beforeBirthday =
      now.getMonth() < date.getMonth() ||
      (now.getMonth() === date.getMonth() && now.getDate() < date.getDate());
    if (beforeBirthday) {
      age -= 1;
    }

    return age >= 0 ? `${age}\u00a0ans` : '';
  });

  readonly antecedents = computed(() => {
    const structured = this.structuredAntecedents();
    if (structured !== null) {
      return structured;
    }
    return this.parseAntecedents(this.patient()?.medicalHistory ?? '');
  });

  readonly consultationRecords = computed(() =>
    this.consultations().filter((item) => {
      const recordType = (item as Partial<ConsultationRecord>).type;
      return recordType !== 'appointment';
    })
  );

  readonly consultationTimelineGroups = computed((): ConsultationTimelineGroup[] => {
    const preferences = this.preferences();
    const order = preferences?.consultationOrder ?? 'Antichronologique';
    const threshold = Math.max(0, preferences?.groupConsultationsByYearFrom ?? 10);
    const currentYear = new Date().getFullYear();

    const sorted = [...this.consultationRecords()].sort((left, right) => {
      const leftValue = new Date(left.startedAt).getTime();
      const rightValue = new Date(right.startedAt).getTime();
      return order === 'Chronologique' ? leftValue - rightValue : rightValue - leftValue;
    });

    const ungrouped: ConsultationRecord[] = [];
    const groupedByYear = new Map<number, ConsultationRecord[]>();

    for (const consultation of sorted) {
      const startedAt = new Date(consultation.startedAt);
      const year = startedAt.getFullYear();
      const ageInYears = Number.isNaN(startedAt.getTime()) ? 0 : currentYear - year;
      const shouldGroup = threshold === 0 || ageInYears >= threshold;

      if (shouldGroup && Number.isInteger(year)) {
        const items = groupedByYear.get(year) ?? [];
        items.push(consultation);
        groupedByYear.set(year, items);
      } else {
        ungrouped.push(consultation);
      }
    }

    const groups: ConsultationTimelineGroup[] = [];
    if (order === 'Antichronologique' && ungrouped.length > 0) {
      groups.push({
        key: 'recent',
        label: 'Consultations récentes',
        consultations: ungrouped,
        collapseId: 'consultation-recent-group',
        initiallyOpen: true,
        isRecent: true
      });
    }

    const yearGroups = [...groupedByYear.entries()]
      .sort((left, right) => (order === 'Chronologique' ? left[0] - right[0] : right[0] - left[0]))
      .map(([year, consultations]) => ({
        key: `year-${year}`,
        label: String(year),
        consultations,
        collapseId: `consultation-year-${year}`,
        initiallyOpen: false,
        isRecent: false
      }));

    groups.push(...yearGroups);

    if (order === 'Chronologique' && ungrouped.length > 0) {
      groups.push({
        key: 'recent',
        label: 'Consultations récentes',
        consultations: ungrouped,
        collapseId: 'consultation-recent-group',
        initiallyOpen: groups.length === 0,
        isRecent: true
      });
    }

    if (groups.length === 0 && ungrouped.length > 0) {
      groups.push({
        key: 'all',
        label: 'Consultations',
        consultations: ungrouped,
        collapseId: 'consultation-all-group',
        initiallyOpen: true,
        isRecent: true
      });
    }

    if (groups.length > 0 && !groups.some((group) => group.initiallyOpen)) {
      groups[0] = { ...groups[0], initiallyOpen: true };
    }

    return groups;
  });

  readonly totalConsultationCount = computed(() => this.consultationRecords().length);

  readonly patientInitials = computed(() => {
    const name = this.patient()?.fullName ?? '';
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  });

  readonly fullAddress = computed(() => {
    const p = this.patient();
    if (!p) return '';
    return [p.address1, p.address2, [p.postalCode, p.city].filter(Boolean).join(' '), p.country]
      .filter(Boolean)
      .join(', ');
  });

  readonly patientTotalPaidLabel = computed(() => {
    const total = Object.values(this.consultationBillingStates())
      .reduce((sum, s) => sum + s.payments.reduce((ps, pmt) => ps + (Number(pmt.amount) || 0), 0), 0);
    return this.formatAmountFr(total) + '\u00a0€';
  });

  readonly patientTotalDueLabel = computed(() => {
    const total = Object.values(this.consultationBillingStates())
      .reduce((sum, s) => {
        const paid = s.payments.reduce((ps, pmt) => ps + (Number(pmt.amount) || 0), 0);
        return sum + Math.max(0, s.totalAmount - paid);
      }, 0);
    return this.formatAmountFr(total) + '\u00a0€';
  });

  readonly invoiceRows = computed(() =>
    Object.values(this.consultationBillingStates())
      .filter(s => s.billingInvoiceId !== null)
      .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt))
      .map(s => {
        return {
          consultationId: s.consultationId,
          invoiceNumber: s.invoiceNumber || `#${s.billingInvoiceId}`,
          issuedAt: this.formatShortDate(s.issuedAt),
          amount: this.formatAmountFr(s.totalAmount) + '\u00a0€',
          statusLabel: s.paymentStatus === 'paid' ? 'Réglée' : s.paymentStatus === 'partial' ? 'Partiel' : 'En attente',
          statusCls: s.paymentStatus === 'paid' ? 'ok' : s.paymentStatus === 'partial' ? 'warn' : 'danger'
        };
      })
  );

  readonly auditRows = computed(() => {
    return this.auditLogs().flatMap((log) =>
      log.changes.map((change) => ({
        id: `${log.id}-${change.field}`,
        createdAt: log.createdAt,
        username: log.username,
        field: change.field,
        before: change.before,
        after: change.after
      }))
    );
  });

  readonly consultationModalTitle = computed(() => {
    if (this.consultationModalMode() === 'create') {
      return 'Nouvelle consultation';
    }

    const consultation = this.activeConsultation();
    if (!consultation) {
      return 'Consultation';
    }

    return consultation.title.trim() || this.formatConsultationDate(consultation.startedAt);
  });

  readonly consultationStartedAtLabel = computed(() => {
    const raw = this.consultationEditForm.controls.startedAtLocal.value;
    const normalized = this.fromDateTimeLocalValue(raw) ?? new Date().toISOString();
    const parsed = new Date(normalized);
    const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    return new Intl.DateTimeFormat('fr-FR', {
      weekday: 'long',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  });

  readonly activeConsultationDocuments = computed(() => {
    const consultationId = this.activeConsultation()?.id;
    if (!consultationId) {
      return [];
    }

    return this.patientDocuments().filter((document) => document.consultationId === consultationId);
  });

  readonly activeConsultationLetters = computed(() => {
    const consultationId = this.activeConsultation()?.id;
    if (!consultationId) {
      return [];
    }

    return this.patientDocuments().filter(
      (document) => document.consultationId === consultationId && document.documentType === 'letter'
    );
  });

  readonly consultationPendingLetters = computed(() =>
    this.consultationPendingDocuments().filter((doc) => doc.documentType === 'letter')
  );

  readonly consultationPendingNonLetterDocuments = computed(() =>
    this.consultationPendingDocuments().filter((doc) => doc.documentType !== 'letter')
  );

  readonly practitionerPickerOptions = computed(() => {
    return this.practitioners().map((practitioner) => {
      const displayName = String(practitioner.displayName ?? '').trim() || practitioner.username;
      const label = `${displayName} - ${practitioner.role}`;
      return {
        username: practitioner.username,
        displayName,
        label
      };
    });
  });

  readonly consultationProfileOptions = computed(() => {
    return this.consultationOfficeProfiles().map((profile) => profile.name);
  });

  readonly consultationProfileReasons = computed(() => {
    const selectedProfile = String(this.consultationProfileValue() ?? '').trim();
    if (!selectedProfile) {
      return [];
    }

    const profile = this.consultationOfficeProfiles().find((item) => item.name === selectedProfile);
    if (!profile) {
      return [];
    }

    return profile.reasons
      .map((reason) => String(reason ?? '').trim())
      .filter((reason, index, all) => Boolean(reason) && all.indexOf(reason) === index);
  });

  readonly consultationReasonItems = computed(() => {
    return this.consultationProfileReasons().map((reason) => {
      const selection = this.consultationReasonSelections()[reason] ?? {
        checked: false,
        value: '',
        important: false
      };

      return {
        reason,
        checked: selection.checked,
        value: selection.value,
        important: selection.important
      };
    });
  });

  readonly consultationSelectedReasonItems = computed((): ConsultationReasonItem[] => {
    return this.consultationReasonItems()
      .filter((item) => item.checked)
      .map((item) => ({
        label: item.reason,
        value: item.value.trim(),
        important: item.important
      }));
  });

  readonly consultationFormBmi = computed(() => {
    const height = this.parseNullableNumber(this.consultationHeightValue());
    const weight = this.parseNullableNumber(this.consultationWeightValue());
    if (!height || !weight || height <= 0 || weight <= 0) {
      return null;
    }

    const value = weight / ((height / 100) ** 2);
    return Number.isFinite(value) ? value.toFixed(1) : null;
  });

  readonly consultationBillingTotalTtc = computed(() => {
    const quantity = Math.max(0, Number(this.consultationBillingForm.controls.quantity.value) || 0);
    const amountHt = Math.max(0, Number(this.consultationBillingForm.controls.amountHt.value) || 0);
    const tvaRate = Math.max(0, Number(this.consultationBillingForm.controls.tvaRate.value) || 0);
    const total = quantity * amountHt * (1 + (tvaRate / 100));
    return Number.isFinite(total) ? Number(total.toFixed(2)) : 0;
  });

  readonly isConsultationBillingPaymentPending = computed(() => {
    const value = String(this.consultationBillingForm.controls.paymentMethod.value ?? '').trim();
    return !value || value === PAYMENT_PENDING_LABEL;
  });

  readonly activeConsultationBillingState = computed<ConsultationBillingState | null>(() => {
    const consultationId = this.activeConsultation()?.id;
    if (!consultationId) {
      return null;
    }

    return this.consultationBillingStates()[consultationId] ?? null;
  });

  readonly consultationAutosaveStatusText = computed(() => {
    if (this.consultationModalMode() === 'create') {
      const frequency = this.preferences()?.patientAutoSaveFrequency ?? 'Jamais';
      if (frequency === 'Jamais') {
        return 'Sauvegarde automatique désactivée dans votre profil';
      }

      const state = this.consultationAutosaveState();
      if (state === 'saving') {
        return `Sauvegarde du brouillon en cours (${frequency})`;
      }
      if (state === 'error') {
        return `Échec de la sauvegarde du brouillon (${frequency})`;
      }

      const savedAt = this.consultationLastSavedAt();
      if (!savedAt) {
        return `Nouvelle consultation — brouillon auto activé (${frequency})`;
      }

      const elapsedSeconds = Math.max(0, Math.floor((Date.now() - savedAt) / 1000));
      if (elapsedSeconds < 5) {
        return `Brouillon sauvegardé à l'instant (${frequency})`;
      }
      if (elapsedSeconds < 60) {
        return `Brouillon sauvegardé il y a ${elapsedSeconds}s (${frequency})`;
      }

      const elapsedMinutes = Math.floor(elapsedSeconds / 60);
      if (elapsedMinutes < 60) {
        return `Brouillon sauvegardé il y a ${elapsedMinutes} min (${frequency})`;
      }

      const elapsedHours = Math.floor(elapsedMinutes / 60);
      return `Brouillon sauvegardé il y a ${elapsedHours} h (${frequency})`;
    }

    this.consultationAutosaveNowTick();
    const frequency = this.preferences()?.patientAutoSaveFrequency ?? 'Jamais';
    const state = this.consultationAutosaveState();

    if (frequency === 'Jamais') {
      return 'Sauvegarde automatique désactivée dans votre profil';
    }

    if (state === 'saving') {
      return `Sauvegarde automatique en cours (${frequency})`;
    }

    if (state === 'error') {
      return `Échec de la sauvegarde automatique (${frequency})`;
    }

    const savedAt = this.consultationLastSavedAt();
    if (!savedAt) {
      return `Sauvegarde automatique active (${frequency})`;
    }

    const elapsedSeconds = Math.max(0, Math.floor((Date.now() - savedAt) / 1000));
    if (elapsedSeconds < 5) {
      return `Dernière sauvegarde à l'instant (${frequency})`;
    }
    if (elapsedSeconds < 60) {
      return `Dernière sauvegarde il y a ${elapsedSeconds}s (${frequency})`;
    }

    const elapsedMinutes = Math.floor(elapsedSeconds / 60);
    if (elapsedMinutes < 60) {
      return `Dernière sauvegarde il y a ${elapsedMinutes} min (${frequency})`;
    }

    const elapsedHours = Math.floor(elapsedMinutes / 60);
    return `Dernière sauvegarde il y a ${elapsedHours} h (${frequency})`;
  });

  readonly consultationAutosaveBadgeClass = computed(() => {
    if (this.consultationModalMode() === 'create') {
      const state = this.consultationAutosaveState();
      if (state === 'saving') {
        return 'text-bg-info';
      }
      if (state === 'error') {
        return 'text-bg-danger';
      }
      if (state === 'disabled') {
        return 'text-bg-secondary';
      }
      return 'text-bg-primary';
    }

    const state = this.consultationAutosaveState();
    if (state === 'saving') {
      return 'text-bg-info';
    }
    if (state === 'error') {
      return 'text-bg-danger';
    }
    if (state === 'disabled') {
      return 'text-bg-secondary';
    }
    return 'text-bg-success';
  });

  ngOnInit(): void {
    const id = Number(this.route.snapshot.paramMap.get('id'));
    const consultationIdRaw = this.route.snapshot.queryParamMap.get('consultationId');
    const consultationId = Number(consultationIdRaw);
    this.pendingFocusedConsultationId = Number.isInteger(consultationId) && consultationId > 0 ? consultationId : null;
    this.isJustCreated.set(this.route.snapshot.queryParamMap.get('nouveau') === '1');
    // Onglet porté par l'URL (?onglet=facturation) : lien partagé, rechargement et bouton Précédent y reviennent.
    const tabFromUrl = PATIENT_TAB_FROM_PARAM[String(this.route.snapshot.queryParamMap.get('onglet') ?? '')];
    if (tabFromUrl) {
      this.activePatientTab.set(tabFromUrl);
    }

    this.topbar.set([]);

    void this.loadLocationPairs();
    void this.load(id);

    this.antecedentDateCtrl.valueChanges.subscribe((val) => {
      if (!val) {
        this.antecedentDateDisplay.set('');
        return;
      }
      // Derive precision from value format
      const parts = val.split('-');
      if (parts.length === 1 && parts[0].length === 4) {
        // val = 'YYYY' → year precision
        this.antecedentDatePrecision.set('year');
        this.antecedentDateDisplay.set(val);
      } else if (parts.length === 2) {
        // val = 'YYYY-MM' → month precision
        this.antecedentDatePrecision.set('month');
        const [y, m] = parts;
        this.antecedentDateDisplay.set(y && m ? `${m.padStart(2, '0')}/${y}` : val);
      } else if (parts.length === 3) {
        // val = 'YYYY-MM-DD' → date precision
        this.antecedentDatePrecision.set('date');
        this.antecedentDateDisplay.set(`${parts[2]}/${parts[1]}/${parts[0]}`);
      }
    });
  }

  ngOnDestroy(): void {
    this.topbar.clear();
    this.stopPatientAutosave();
    this.stopConsultationAutosave();
    this.clearAutosaveToastTimer();

    if (this.relatedSearchDebounceId !== null) {
      clearTimeout(this.relatedSearchDebounceId);
    }
  }

  onPostalCodeInput(value: string): void {
    this.updateLocationSuggestions(value, this.editForm.controls.city.value);
    this.syncCityFromPostalCode(value);
    this.showPostalCodeSuggestions.set(Boolean(value.trim()) && this.postalCodeSuggestions().length > 0);
  }

  onCityInput(value: string): void {
    this.updateLocationSuggestions(this.editForm.controls.postalCode.value, value);
    this.syncPostalCodeFromCity(value);
    this.showCitySuggestions.set(Boolean(value.trim()) && this.citySuggestions().length > 0);
  }

  onPostalCodeFocus(): void {
    const value = this.editForm.controls.postalCode.value;
    this.updateLocationSuggestions(value, this.editForm.controls.city.value);
    this.showPostalCodeSuggestions.set(Boolean(value.trim()) && this.postalCodeSuggestions().length > 0);
  }

  onCityFocus(): void {
    const value = this.editForm.controls.city.value;
    this.updateLocationSuggestions(this.editForm.controls.postalCode.value, value);
    this.showCitySuggestions.set(Boolean(value.trim()) && this.citySuggestions().length > 0);
  }

  onPostalCodeBlur(event?: FocusEvent): void {
    this.syncCityFromPostalCode(this.editForm.controls.postalCode.value);
    // Au clavier, le focus passe dans la liste de suggestions : on la laisse ouverte.
    if (this.isFocusMovingToSuggestions(event)) return;
    setTimeout(() => this.showPostalCodeSuggestions.set(false), 120);
  }

  onCityBlur(event?: FocusEvent): void {
    this.syncPostalCodeFromCity(this.editForm.controls.city.value);
    if (this.isFocusMovingToSuggestions(event)) return;
    setTimeout(() => this.showCitySuggestions.set(false), 120);
  }

  onPrimaryDoctorBlur(event?: FocusEvent): void {
    if (this.isFocusMovingToSuggestions(event)) return;
    this.primaryDoctorSuggestions.set([]);
  }

  private isFocusMovingToSuggestions(event?: FocusEvent): boolean {
    return Boolean((event?.relatedTarget as HTMLElement | null)?.closest('.autocomplete-list'));
  }

  /** Ferme une liste de suggestions quand le focus clavier la quitte. */
  onSuggestionsFocusOut(event: FocusEvent, kind: 'postalCode' | 'city' | 'primaryDoctor'): void {
    const list = event.currentTarget as HTMLElement;
    if (list.contains(event.relatedTarget as Node | null)) return;
    if (kind === 'postalCode') {
      this.showPostalCodeSuggestions.set(false);
    } else if (kind === 'city') {
      this.showCitySuggestions.set(false);
    } else {
      this.primaryDoctorSuggestions.set([]);
    }
  }

  /** Change d'onglet et l'inscrit dans l'URL (l'onglet par défaut n'écrit rien). */
  selectPatientTab(tab: PatientTab): void {
    this.activePatientTab.set(tab);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { onglet: tab === 'consultations' ? null : PATIENT_TAB_TO_PARAM[tab] },
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
  }

  /** Flèches gauche/droite, Début, Fin : navigation clavier dans la barre d'onglets. */
  onPatientTabKeydown(event: KeyboardEvent): void {
    const order: PatientTab[] = ['consultations', 'corps', 'facturation'];
    const index = order.indexOf(this.activePatientTab());
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % order.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + order.length) % order.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = order.length - 1;
    else return;

    event.preventDefault();
    this.selectPatientTab(order[next]);
    const tablist = event.currentTarget as HTMLElement;
    setTimeout(() => tablist.querySelector<HTMLElement>(`#pd-tab-${order[next]}`)?.focus(), 0);
  }

  /** Bouton « Enregistrer » ou touche Entrée : signale un champ mal rempli au lieu de rester muet. */
  async submitEdit(): Promise<void> {
    if (this.editForm.invalid) {
      this.editForm.markAllAsTouched();
      this.saveError.set('Un champ est mal rempli (adresse e-mail, par exemple). Vérifiez votre saisie.');
      setTimeout(() => document.querySelector<HTMLElement>('#patient-edit-form .ng-invalid:not(form)')?.focus(), 0);
      return;
    }
    await this.saveEdit();
  }

  applyPostalCodeSuggestion(postalCode: string): void {
    this.editForm.controls.postalCode.setValue(postalCode);
    this.syncCityFromPostalCode(postalCode);
    this.showPostalCodeSuggestions.set(false);
  }

  applyCitySuggestion(city: string): void {
    this.editForm.controls.city.setValue(city);
    this.syncPostalCodeFromCity(city);
    this.showCitySuggestions.set(false);
  }

  setEditSex(value: PatientDetail['sex']): void {
    this.editForm.controls.sex.setValue(value);
    this.editSex.set(value);
    this.cdr.markForCheck();
  }

  private readonly MONTH_SHORT = ['janv', 'févr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'];

  goBack(): void {
    void this.router.navigate(['/patients']);
  }

  /** Ouvre l'agenda avec la fenêtre « Nouveau rendez-vous » déjà remplie pour ce patient. */
  async bookAppointment(): Promise<void> {
    const patient = this.patient();
    if (!patient) {
      return;
    }
    await this.router.navigate(['/agenda']);
    this.topbar.requestNewAppointment({
      id: patient.id,
      fullName: patient.fullName,
      phone: patient.mobilePhone || patient.landlinePhone || patient.phone || ''
    });
  }

  getConsultationDateParts(startedAt: string): { day: string; mon: string; time: string } {
    const d = new Date(startedAt);
    if (Number.isNaN(d.getTime())) return { day: '?', mon: '?', time: '' };
    return {
      day: String(d.getDate()),
      mon: this.MONTH_SHORT[d.getMonth()],
      time: d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    };
  }

  sanitizeHtml(html: string): string {
    return this.htmlSanitizer.sanitize(html || '');
  }

  formatAmount(amount: number): string {
    return this.formatAmountFr(amount);
  }

  toggleConsultationExpand(id: number): void {
    this.expandedConsultationIds.update(s => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  isConsultationExpanded(id: number): boolean {
    return this.expandedConsultationIds().has(id);
  }

  openConsultationById(id: number): void {
    const consultation = this.consultationRecords().find(c => c.id === id);
    if (consultation) {
      this.openConsultationModal(consultation);
    }
  }

  toggleGroupExpand(key: string, initiallyOpen: boolean): void {
    this.expandedGroups.update(groups => {
      const current = key in groups ? groups[key] : initiallyOpen;
      return { ...groups, [key]: !current };
    });
  }

  isGroupExpanded(key: string, initiallyOpen: boolean): boolean {
    const groups = this.expandedGroups();
    return key in groups ? groups[key] : initiallyOpen;
  }

  openAntecedentModal(): void {
    this.isAntecedentModalOpen.set(true);
    this.antecedentError.set('');
    this.editingAntecedentId.set(null);
    this.antecedentDatePrecision.set('date');
    this.antecedentDateDisplay.set('');
    this.antecedentDateCtrl.setValue(null, { emitEvent: false });
    this.antecedentCategory.set('');
    this.antecedentDescription.set('');
    this.antecedentImportant.set(false);
    this.antecedentModalBaseline = this.buildAntecedentModalSnapshot();
  }

  openAntecedentEditModal(id: string): void {
    const current = this.antecedents().find((item) => item.id === id);
    if (!current) {
      return;
    }

    this.isAntecedentModalOpen.set(true);
    this.antecedentError.set('');
    this.editingAntecedentId.set(current.id);
    this.antecedentDatePrecision.set(current.precision);
    this.antecedentDateDisplay.set(current.dateDisplay);
    // Restore ctrl value as ISO string so flexible picker can restore its state
    if (current.precision === 'date' && current.dateDisplay) {
      const parts = current.dateDisplay.split('/');
      this.antecedentDateCtrl.setValue(`${parts[2]}-${parts[1]}-${parts[0]}`, { emitEvent: false });
    } else if (current.precision === 'month' && current.dateDisplay) {
      const [mm, yyyy] = current.dateDisplay.split('/');
      this.antecedentDateCtrl.setValue(yyyy && mm ? `${yyyy}-${mm.padStart(2, '0')}` : null, { emitEvent: false });
    } else if (current.precision === 'year' && current.dateDisplay) {
      this.antecedentDateCtrl.setValue(current.dateDisplay, { emitEvent: false });
    } else {
      this.antecedentDateCtrl.setValue(null, { emitEvent: false });
    }
    this.antecedentCategory.set(current.category);
    this.antecedentDescription.set(current.description === 'Détail non renseigné' ? '' : current.description);
    this.antecedentImportant.set(current.important);
    this.antecedentModalBaseline = this.buildAntecedentModalSnapshot();
  }

  /** Contenu de la fenêtre « antécédent », pour savoir si quelque chose a été saisi depuis son ouverture. */
  private buildAntecedentModalSnapshot(): string {
    return JSON.stringify([
      this.antecedentDatePrecision(),
      this.antecedentDateDisplay().trim(),
      this.antecedentCategory().trim(),
      this.antecedentDescription().trim(),
      this.antecedentImportant()
    ]);
  }

  closeAntecedentModal(forceClose = false): void {
    if (!forceClose && this.antecedentModalBaseline !== null
      && this.antecedentModalBaseline !== this.buildAntecedentModalSnapshot()
      && !window.confirm('Fermer sans enregistrer ?\n\nCe que vous avez saisi sera perdu.')) {
      return;
    }

    this.antecedentModalBaseline = null;
    this.isAntecedentModalOpen.set(false);
    this.antecedentError.set('');
    this.editingAntecedentId.set(null);
  }

  setAntecedentCategory(value: string): void {
    this.antecedentCategory.set(value);
  }

  setAntecedentDescription(value: string): void {
    this.antecedentDescription.set(value);
  }

  setAntecedentImportant(value: boolean): void {
    this.antecedentImportant.set(value);
  }

  addAntecedent(): void {
    if (!this.canEditPatient()) {
      return;
    }
    const dateDisplay = this.antecedentDateDisplay().trim();
    const category = this.antecedentCategory().trim();
    const description = this.antecedentDescription().trim();

    if (!dateDisplay || !category) {
      this.antecedentError.set('La date et le type d\'antécédent sont obligatoires.');
      const fieldId = dateDisplay ? 'antecedentCategory' : 'antecedentDateInput';
      setTimeout(() => {
        const host = document.getElementById(fieldId);
        (host?.matches('input') ? host : host?.querySelector<HTMLElement>('button, input'))?.focus();
      }, 0);
      return;
    }

    const precision = this.antecedentDatePrecision();
    const sortKey = this.buildAntecedentSortKey(precision, dateDisplay);
    if (sortKey === null) {
      this.antecedentError.set('Le format de date est invalide pour la précision choisie.');
      return;
    }

    const editingId = this.editingAntecedentId();
    const normalizedDescription = description || 'Détail non renseigné';
    const nextItem: AntecedentTimelineItem = {
      id: editingId ?? this.createTempKey('antecedent'),
      category,
      description: normalizedDescription,
      dateDisplay,
      precision,
      sortKey,
      important: this.antecedentImportant()
    };

    const baseItems = this.antecedents();
    const items = (editingId
      ? baseItems.map((item) => (item.id === editingId ? nextItem : item))
      : [...baseItems, nextItem]
    ).sort((left, right) => right.sortKey - left.sortKey);

    this.syncMedicalHistoryFromAntecedents(items);
    this.ensureAntecedentOption(category);
    this.closeAntecedentModal(true);
  }

  removeAntecedent(id: string): void {
    if (!this.canEditPatient()) {
      return;
    }
    const target = this.antecedents().find((item) => item.id === id);
    if (target && !window.confirm(
      `Supprimer l'antécédent « ${target.category} »${target.dateDisplay ? ` (${this.getAntecedentDateLabel(target)})` : ''} ?\n\n`
      + 'Sa description sera effacée de la fiche du patient. Cette action est définitive.'
    )) {
      return;
    }
    const next = this.antecedents().filter((item) => item.id !== id);
    this.syncMedicalHistoryFromAntecedents(next);
  }

  getAntecedentDateLabel(item: AntecedentTimelineItem): string {
    if (!item.dateDisplay) {
      return 'Date non renseignée';
    }
    if (item.precision === 'month') {
      return `Mois ${item.dateDisplay}`;
    }
    if (item.precision === 'year') {
      return `Année ${item.dateDisplay}`;
    }
    return item.dateDisplay;
  }

  toggleRelatedPicker(): void {
    this.showRelatedPicker.update((value) => !value);
    if (!this.showRelatedPicker()) {
      this.relatedSearch.set('');
      this.relatedSearchResults.set([]);
    }
  }

  onRelatedSearchChange(value: string): void {
    this.relatedSearch.set(value);
    if (this.relatedSearchDebounceId !== null) {
      clearTimeout(this.relatedSearchDebounceId);
      this.relatedSearchDebounceId = null;
    }

    const term = value.trim();
    if (term.length < 2) {
      this.relatedSearchResults.set([]);
      this.isSearchingRelated.set(false);
      return;
    }

    this.isSearchingRelated.set(true);
    this.relatedSearchDebounceId = setTimeout(() => {
      void this.searchRelatedPatients(term);
    }, 250);
  }

  onPrimaryDoctorSearchChange(value: string): void {
    this.primaryDoctorSearch.set(value);
    this.editForm.controls.primaryDoctor.setValue(value.trim());
    this.primaryDoctorIsNew.set(false);

    if (this.primaryDoctorSearchDebounceId !== null) {
      clearTimeout(this.primaryDoctorSearchDebounceId);
      this.primaryDoctorSearchDebounceId = null;
    }

    const term = value.trim();
    if (term.length < 2) {
      this.primaryDoctorSuggestions.set([]);
      this.isSearchingPrimaryDoctor.set(false);
      return;
    }

    this.isSearchingPrimaryDoctor.set(true);
    this.primaryDoctorSearchDebounceId = setTimeout(() => {
      void this.searchPrimaryDoctorSuggestions(term);
    }, 250);
  }

  applyPrimaryDoctorSuggestion(contact: PeoplePickerContact): void {
    this.editForm.controls.primaryDoctor.setValue(contact.fullName);
    this.primaryDoctorSearch.set(contact.fullName);
    this.primaryDoctorSuggestions.set([]);
    this.primaryDoctorIsNew.set(false);
  }

  addRelatedPatient(patient: Patient): void {
    this.selectedRelatedPatients.update((items) => {
      if (items.some((item) => item.id === patient.id)) {
        return items;
      }

      return [...items, { ...patient, relation: '' }];
    });

    this.relatedSearch.set('');
    this.relatedSearchResults.set([]);
    this.syncRelatedPeopleField();
  }

  setRelatedRelation(patientId: number, relation: string): void {
    this.selectedRelatedPatients.update((items) => items.map((item) => (item.id === patientId ? { ...item, relation } : item)));
    this.syncRelatedPeopleField();
  }

  removeRelatedPatient(patientId: number): void {
    const person = this.selectedRelatedPatients().find((item) => item.id === patientId);
    if (person && !window.confirm(
      `Retirer ${this.formatRelatedPatientLabel(person)} des proches de ce patient ?\n\n`
      + 'Seul le lien entre les deux fiches est retiré : la fiche de cette personne n\'est pas supprimée, et vous pourrez la rajouter avec la recherche.'
    )) {
      return;
    }
    this.selectedRelatedPatients.update((items) => items.filter((item) => item.id !== patientId));
    this.syncRelatedPeopleField();
  }

  openRelatedPatient(patientId: number): void {
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return;
    }

    void this.router.navigate(['/patients', patientId]);
  }

  async saveEdit(options?: { isAutoSave?: boolean }): Promise<void> {
    const isAutoSave = options?.isAutoSave === true;
    if (!this.canEditPatient()) {
      return;
    }
    if (this.editForm.invalid || (isAutoSave ? this.isAutoSavingPatient() : this.isSaving())) {
      return;
    }

    const patient = this.patient();
    if (!patient) {
      return;
    }

    if (isAutoSave) {
      if (!this.editForm.dirty || this.isSaving()) {
        return;
      }
      this.isAutoSavingPatient.set(true);
    } else {
      this.isSaving.set(true);
      this.saveError.set('');
    }

    const payload = this.buildPatientUpdatePayload();

    try {
      await this.api.updatePatient(patient.id, payload);
      this.applyPatientSnapshot(payload);

      if (isAutoSave) {
        this.editForm.markAsPristine();
        this.showAutosaveToast('Fiche patient sauvegardée automatiquement');
      } else {
        await this.load(patient.id);
      }
    } catch {
      if (!isAutoSave) {
        this.saveError.set('Une erreur est survenue lors de la sauvegarde.');
      }
    } finally {
      if (isAutoSave) {
        this.isAutoSavingPatient.set(false);
      } else {
        this.isSaving.set(false);
      }
    }
  }

  async openAuditModal(): Promise<void> {
    const patient = this.patient();
    if (!patient) {
      return;
    }

    this.showAuditModal.set(true);
    this.isLoadingAuditLogs.set(true);
    this.auditLoadError.set('');

    try {
      const logs = await this.api.getPatientAuditLogs(patient.id);
      this.auditLogs.set(logs);
    } catch {
      this.auditLoadError.set('Impossible de charger l\'historique des changements.');
      this.auditLogs.set([]);
    } finally {
      this.isLoadingAuditLogs.set(false);
    }
  }

  closeAuditModal(): void {
    this.showAuditModal.set(false);
  }

  async withdrawConsent(): Promise<void> {
    const patientId = this.patient()?.id;
    if (!patientId) {
      return;
    }

    if (!window.confirm(
      'Enregistrer le retrait du consentement de ce patient ?\n\n'
      + 'La date du retrait sera notée dans son dossier. Cette action ne peut pas être annulée depuis cet écran.'
    )) {
      return;
    }

    this.withdrawConsentError.set('');
    this.withdrawConsentSuccess.set('');
    this.isWithdrawingConsent.set(true);

    try {
      const result = await this.api.withdrawPatientConsent(patientId);
      this.patient.update((p) => p ? { ...p, consentWithdrawnAt: result.consentWithdrawnAt } : p);
      this.withdrawConsentSuccess.set('Le retrait du consentement a été enregistré.');
    } catch {
      this.withdrawConsentError.set('Impossible d\'enregistrer le retrait du consentement.');
    } finally {
      this.isWithdrawingConsent.set(false);
    }
  }

  async downloadConsentForm(): Promise<void> {
    if (this.isDownloadingConsentPdf()) {
      return;
    }
    this.isDownloadingConsentPdf.set(true);

    try {
      const [offices, profile] = await Promise.all([
        this.api.getOffices().catch(() => [] as Office[]),
        this.api.getMyUserProfile().catch(() => null as MyUserProfile | null)
      ]);
      const office = this.resolveConsultationBillingOffice(offices);
      const patientName = String(this.patient()?.fullName ?? '').trim();

      const blob = this.pdfBuilder.buildConsentFormPdfBlob(office, profile, patientName);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `formulaire_consentement_rgpd${patientName ? '_' + this.toFileSlug(patientName) : ''}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      // Silently ignore errors on PDF generation
    } finally {
      this.isDownloadingConsentPdf.set(false);
    }
  }

  async sendPatientDocument(patientDocument: PatientDocumentSummary): Promise<void> {
    const patient = this.patient();
    if (!patient) return;
    this.documentActionError.set('');
    try {
      const detail = await this.api.getPatientDocument(patientDocument.documentRef);
      await this.email.compose(patient, `le document « ${patientDocument.title || patientDocument.fileName} »`, detail.fileName, detail.contentBase64, detail.mimeType);
    } catch {
      this.documentActionError.set('Impossible de préparer ce document pour l’envoi.');
    }
  }

  async openPatientDocument(patientDocument: PatientDocumentSummary, forceDownload = false): Promise<void> {
    this.documentActionError.set('');

    try {
      const detail = await this.api.getPatientDocument(patientDocument.documentRef);
      const blob = this.base64ToBlob(detail.contentBase64, detail.mimeType || 'application/octet-stream');
      const url = URL.createObjectURL(blob);
      const preferDownload = forceDownload || this.preferences()?.pdfDisplayMode === 'download';
      const shouldOpenInBrowser = !preferDownload && this.canOpenInBrowser(detail.mimeType);

      if (shouldOpenInBrowser) {
        window.open(url, '_blank', 'noopener,noreferrer');
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        return;
      }

      const anchor = globalThis.document.createElement('a');
      anchor.href = url;
      anchor.download = detail.fileName;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      this.documentActionError.set('Impossible d’ouvrir ce document pour le moment.');
    }
  }

  async onConsultationDocumentFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const files = input?.files;
    if (!files || files.length === 0) {
      return;
    }

    this.isConsultationDocumentDragOver.set(false);

    if (this.consultationModalMode() === 'create') {
      await this.addPendingConsultationDocuments(Array.from(files));
    } else {
      await this.uploadConsultationDocuments(Array.from(files));
    }

    input.value = '';
  }

  async onPatientDocumentFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const files = input?.files;
    if (!files || files.length === 0) {
      return;
    }

    this.isPatientDocumentDragOver.set(false);
    await this.uploadPatientDocuments(Array.from(files));
    input.value = '';
  }

  onPatientDocumentDragOver(event: DragEvent): void {
    event.preventDefault();
    this.isPatientDocumentDragOver.set(true);
  }

  onPatientDocumentDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.isPatientDocumentDragOver.set(false);
  }

  async onPatientDocumentDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.isPatientDocumentDragOver.set(false);

    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) {
      return;
    }

    await this.uploadPatientDocuments(Array.from(files));
  }

  onConsultationDocumentDragOver(event: DragEvent): void {
    event.preventDefault();
    this.isConsultationDocumentDragOver.set(true);
  }

  onConsultationDocumentDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.isConsultationDocumentDragOver.set(false);
  }

  async onConsultationDocumentDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.isConsultationDocumentDragOver.set(false);

    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) {
      return;
    }

    if (this.consultationModalMode() === 'create') {
      await this.addPendingConsultationDocuments(Array.from(files));
    } else {
      await this.uploadConsultationDocuments(Array.from(files));
    }
  }

  removePendingConsultationDocument(tempKey: string): void {
    this.consultationPendingDocuments.update((items) => items.filter((item) => item.tempKey !== tempKey));
  }

  updatePendingConsultationDocumentTitle(tempKey: string, title: string): void {
    this.consultationPendingDocuments.update((items) =>
      items.map((item) => (item.tempKey === tempKey ? { ...item, title } : item))
    );
  }

  updatePendingConsultationDocumentComment(tempKey: string, comment: string): void {
    this.consultationPendingDocuments.update((items) =>
      items.map((item) => (item.tempKey === tempKey ? { ...item, comment } : item))
    );
  }

  async saveConsultationDocumentMeta(documentRef: string, title: string, comment: string): Promise<void> {
    if (!this.canEditPatient()) {
      return;
    }
    this.documentActionError.set('');
    this.documentSavingRefs.update((items) => ({ ...items, [documentRef]: true }));

    try {
      const updated = await this.api.updatePatientDocument(documentRef, { title, comment });
      this.patientDocuments.update((items) =>
        items.map((item) => (item.documentRef === documentRef ? { ...item, ...updated } : item))
      );
    } catch {
      this.documentActionError.set('Impossible de mettre à jour le document.');
    } finally {
      this.documentSavingRefs.update((items) => {
        const next = { ...items };
        delete next[documentRef];
        return next;
      });
    }
  }

  async deleteConsultationDocument(documentRef: string): Promise<void> {
    if (!this.canEditPatient()) {
      return;
    }
    this.documentActionError.set('');
    this.documentSavingRefs.update((items) => ({ ...items, [documentRef]: true }));

    try {
      await this.api.deletePatientDocument(documentRef);
      this.patientDocuments.update((items) => items.filter((item) => item.documentRef !== documentRef));
      const currentStates = this.consultationBillingStates();
      const nextStates: Record<number, ConsultationBillingState> = {};
      let changed = false;

      for (const [key, value] of Object.entries(currentStates)) {
        if (value.invoiceDocumentRef === documentRef) {
          changed = true;
          continue;
        }

        nextStates[Number(key)] = value;
      }

      if (changed) {
        this.consultationBillingStates.set(nextStates);
        this.persistConsultationBillingStates();
      }
    } catch {
      this.documentActionError.set('Impossible de supprimer le document.');
    } finally {
      this.documentSavingRefs.update((items) => {
        const next = { ...items };
        delete next[documentRef];
        return next;
      });
    }
  }

  isDocumentSaving(documentRef: string): boolean {
    return Boolean(this.documentSavingRefs()[documentRef]);
  }

  private getConsultationModalInstance(): any {
    const modalElement = this.consultationModalRef()?.nativeElement;
    if (!modalElement) {
      return null;
    }
    return bootstrap.Modal.getOrCreateInstance(modalElement, { focus: false });
  }

  openConsultationModal(consultation: ConsultationRecord): void {
    if (consultation.type === 'appointment') {
      return;
    }

    this.activeConsultation.set(consultation);
    this.consultationModalMode.set('edit');
    this.consultationSaveError.set('');
    this.consultationActiveTab.set('consultation');
    this.consultationAutosaveState.set('idle');
    this.consultationLastSavedAt.set(null);
    this.consultationReasonSelections.set({});
    this.consultationPendingDocuments.set([]);
    this.consultationMotifMainHtml.set(consultation.motifMainHtml);
    this.consultationTestsHtml.set(consultation.testsHtml);
    this.consultationSchemaHtml.set(consultation.schemaHtml);
    this.consultationTreatmentsHtml.set(consultation.treatmentsHtml);
    this.consultationRemarksHtml.set(consultation.remarksHtml);
    this.consultationEditForm.reset({
      startedAtLocal: this.toDateTimeLocalValue(consultation.startedAt),
      practitioner: consultation.practitioner,
      title: consultation.title,
      important: consultation.important,
      heightCm: consultation.heightCm != null ? String(consultation.heightCm) : '',
      weightKg: consultation.weightKg != null ? String(consultation.weightKg) : '',
      evaBefore: consultation.evaBefore,
      evaAfter: consultation.evaAfter,
      profile: consultation.profile || 'Adulte'
    });

    this.hydrateConsultationReasonsFromRecord(consultation.reasonItems);
    void this.loadConsultationContext();
    void this.hydrateConsultationBillingState(consultation);

    this.cdr.detectChanges();

    queueMicrotask(() => {
      this.hydrateConsultationEditorsFromState();

      this.getConsultationModalInstance()?.show();

      this.startConsultationAutosave();
    });
  }

  async openNewConsultationModal(): Promise<void> {
    const patientId = this.patient()?.id;
    if (!patientId) {
      return;
    }

    this.stopConsultationAutosave();
    this.consultationModalMode.set('create');
    this.activeConsultation.set(null);
    this.consultationSaveError.set('');
    this.consultationActiveTab.set('consultation');
    this.consultationAutosaveState.set('idle');
    this.consultationLastSavedAt.set(null);
    this.consultationReasonSelections.set({});
    this.consultationPendingDocuments.set([]);
    this.isConsultationDocumentDragOver.set(false);
    this.consultationMotifMainHtml.set('');
    this.consultationTestsHtml.set('');
    this.consultationSchemaHtml.set('');
    this.consultationTreatmentsHtml.set('');
    this.consultationRemarksHtml.set('');

    await this.loadConsultationContext();

    const defaultProfile = this.consultationProfileOptions()[0] ?? '';
    const nowIso = new Date().toISOString();
    const defaultPractitioner = this.getDefaultConsultationPractitioner(this.practitioners());
    this.consultationEditForm.reset({
      startedAtLocal: this.toDateTimeLocalValue(nowIso),
      practitioner: defaultPractitioner?.displayName ?? defaultPractitioner?.username ?? '',
      title: '',
      important: false,
      heightCm: '',
      weightKg: '',
      evaBefore: 0,
      evaAfter: 0,
      profile: defaultProfile
    });

    this.setConsultationProfile(defaultProfile);

    try {
      const draft = await this.api.getNewConsultationDraft(patientId);
      if (draft?.payload) {
        const payload = draft.payload;
        const draftStartedAt = this.fromDateTimeLocalValue(this.toDateTimeLocalValue(payload.startedAt)) ?? payload.startedAt;
        this.consultationEditForm.reset({
          startedAtLocal: this.toDateTimeLocalValue(draftStartedAt),
          practitioner: payload.practitioner,
          title: payload.title,
          important: payload.important,
          heightCm: payload.heightCm != null ? String(payload.heightCm) : '',
          weightKg: payload.weightKg != null ? String(payload.weightKg) : '',
          evaBefore: payload.evaBefore,
          evaAfter: payload.evaAfter,
          profile: payload.profile || defaultProfile
        });
        this.consultationOfficeId.set(payload.officeId ?? this.consultationOfficeId());
        this.setConsultationProfile(payload.profile || defaultProfile);
        this.hydrateConsultationReasonsFromRecord(payload.reasonItems ?? []);
        this.consultationMotifMainHtml.set(payload.motifMainHtml ?? '');
        this.consultationTestsHtml.set(payload.testsHtml ?? '');
        this.consultationSchemaHtml.set(payload.schemaHtml ?? '');
        this.consultationTreatmentsHtml.set(payload.treatmentsHtml ?? '');
        this.consultationRemarksHtml.set(payload.remarksHtml ?? '');
        this.consultationPendingDocuments.set(
          (payload.consultationDocuments ?? []).map((doc) => ({
            tempKey: this.createTempKey('consultation-doc-draft'),
            documentRef: doc.documentRef || this.createDocumentRef(),
            fileName: doc.fileName,
            mimeType: doc.mimeType,
            sizeBytes: doc.sizeBytes,
            title: doc.title,
            comment: doc.comment,
            contentBase64: doc.contentBase64,
            documentType: doc.documentType
          }))
        );

        const updatedAtMs = Number(new Date(String(draft.updatedAt ?? '').replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, '$1T$2Z')));
        if (!Number.isNaN(updatedAtMs)) {
          this.consultationLastSavedAt.set(updatedAtMs);
          this.consultationAutosaveState.set('saved');
        }
      }
    } catch {
      // Keep modal creation resilient if draft loading fails.
    }

    this.cdr.detectChanges();

    queueMicrotask(() => {
      this.hydrateConsultationEditorsFromState();
      this.getConsultationModalInstance()?.show();
      this.startConsultationAutosave();
    });
  }

  private getDefaultConsultationPractitioner(practitioners: Practitioner[]): { username: string; displayName: string } | null {
    const sessionUsername = this.authService.username().trim().toLowerCase();
    const normalizedPractitioners = Array.isArray(practitioners) ? practitioners : [];
    if (sessionUsername) {
      const sessionMatch = normalizedPractitioners.find((item) => item.username.trim().toLowerCase() === sessionUsername);
      if (sessionMatch) {
        const displayName = String(sessionMatch.displayName ?? '').trim() || sessionMatch.username;
        return {
          username: sessionMatch.username,
          displayName
        };
      }

      return {
        username: this.authService.username().trim(),
        displayName: this.authService.username().trim()
      };
    }

    if (normalizedPractitioners[0]) {
      const displayName = String(normalizedPractitioners[0].displayName ?? '').trim() || normalizedPractitioners[0].username;
      return {
        username: normalizedPractitioners[0].username,
        displayName
      };
    }

    return null;
  }

  private applyDefaultConsultationPractitioner(force = false): void {
    const currentValue = String(this.consultationEditForm.controls.practitioner.value ?? '').trim();
    if (!force && currentValue) {
      return;
    }

    const practitioner = this.getDefaultConsultationPractitioner(this.practitioners());
    const nextValue = practitioner?.displayName ?? '';

    this.consultationEditForm.controls.practitioner.setValue(nextValue);
  }

  closeConsultationModal(): void {
    this.stopConsultationAutosave();
    this.isPatientLetterComposeModalOpen.set(false);
    this.getConsultationModalInstance()?.hide();
  }

  setConsultationTab(tab: ConsultationModalTab): void {
    this.consultationActiveTab.set(tab);
    if (tab === 'consultation') {
      this.cdr.detectChanges();
      queueMicrotask(() => this.hydrateConsultationEditorsFromState());
    }
  }

  async openPatientLetterComposeModal(): Promise<void> {
    await this.loadConsultationContext();

    const currentPatient = this.patient();
    if (!currentPatient) {
      return;
    }

    this.patientLetterComposeForm.reset({
      date: this.toDateInputValue(new Date().toISOString()),
      templateIndex: '',
      subject: '',
      recipient: this.buildPatientLetterRecipient(currentPatient),
      content: ''
    });
    this.patientLetterComposeError.set('');
    this.isPatientLetterComposeModalOpen.set(true);
  }

  closePatientLetterComposeModal(): void {
    this.patientLetterComposeError.set('');
    this.isPatientLetterComposeModalOpen.set(false);
  }

  async onPatientLetterTemplateChange(value: string): Promise<void> {
    this.patientLetterComposeForm.controls.templateIndex.setValue(value);
    const index = Number(value);
    if (!Number.isInteger(index) || index < 0) {
      this.patientLetterComposeForm.patchValue({
        subject: '',
        content: ''
      });
      return;
    }

    const template = this.consultationOfficePatientLetterTemplates()[index];
    if (!template) {
      return;
    }

    if (template.kind === 'payment-reminder') {
      await this.hydrateBillableConsultationsBillingStates();
    }

    const resolved = this.resolvePatientLetterTemplate(template);

    this.patientLetterComposeForm.patchValue({
      subject: resolved.subject,
      content: resolved.content
    });
  }

  async savePatientLetterAsPdfDocument(): Promise<void> {
    const currentPatient = this.patient();
    if (!currentPatient || this.isSavingPatientLetterPdf()) {
      return;
    }

    const raw = this.patientLetterComposeForm.getRawValue();
    const recipient = String(raw.recipient ?? '').trim();
    const content = String(raw.content ?? '').trim();
    if (!recipient || !content) {
      this.patientLetterComposeError.set('Le destinataire et le contenu sont obligatoires pour générer le PDF.');
      return;
    }

    this.patientLetterComposeError.set('');
    this.isSavingPatientLetterPdf.set(true);
    this.documentActionError.set('');

    try {
      const [offices, profile] = await Promise.all([
        this.api.getOffices().catch(() => [] as Office[]),
        this.api.getMyUserProfile().catch(() => null as MyUserProfile | null)
      ]);
      const office = this.resolveConsultationBillingOffice(offices);
      const pdfBlob = this.buildPatientLetterPdfBlob(office, profile);
      const contentBase64 = await this.blobToBase64(pdfBlob);
      const subject = String(raw.subject ?? '').trim() || 'Courrier patient';
      const letterDate = this.fromDateInputValue(String(raw.date ?? '').trim()) ?? new Date().toISOString();
      const fileName = `${this.toFileSlug(currentPatient.fullName)}_courrier_${this.toFileSlug(subject) || 'patient'}.pdf`;

      if (this.consultationModalMode() === 'create') {
        this.consultationPendingDocuments.update((items) => [
          ...items,
          {
            tempKey: this.createTempKey('letter'),
            documentRef: this.createDocumentRef(),
            fileName,
            mimeType: 'application/pdf',
            sizeBytes: pdfBlob.size,
            title: subject,
            comment: `Courrier patient du ${this.formatShortDate(letterDate)}`,
            contentBase64,
            documentType: 'letter'
          }
        ]);
        this.closePatientLetterComposeModal();
        return;
      }

      const created = await this.api.createPatientDocument(currentPatient.id, {
        consultationId: this.activeConsultation()?.id ?? null,
        officeId: this.consultationOfficeId(),
        fileName,
        mimeType: 'application/pdf',
        sizeBytes: pdfBlob.size,
        title: subject,
        comment: `Courrier patient du ${this.formatShortDate(letterDate)}`,
        contentBase64,
        documentType: 'letter'
      });

      this.patientDocuments.update((items) => [created, ...items]);
      this.closePatientLetterComposeModal();
    } catch {
      this.patientLetterComposeError.set('Impossible d\'enregistrer le courrier au format PDF.');
    } finally {
      this.isSavingPatientLetterPdf.set(false);
    }
  }

  setConsultationProfile(value: string): void {
    const selected = value.trim();
    this.consultationEditForm.controls.profile.setValue(selected);
    const availableReasons = new Set(this.consultationProfileReasons());
    this.consultationReasonSelections.update((items) => {
      const next: Record<string, ConsultationReasonSelection> = {};
      for (const reason of availableReasons) {
        const current = items[reason];
        next[reason] = current
          ? { ...current }
          : { checked: false, value: '', important: false };
      }
      return next;
    });
  }

  setConsultationReasonChecked(reason: string, checked: boolean): void {
    const normalized = reason.trim();
    if (!normalized) {
      return;
    }

    this.consultationReasonSelections.update((items) => {
      const current = items[normalized] ?? { checked: false, value: '', important: false };
      return {
        ...items,
        [normalized]: {
          ...current,
          checked,
          value: checked ? current.value : ''
        }
      };
    });
  }

  setConsultationReasonValue(reason: string, value: string): void {
    const normalized = reason.trim();
    if (!normalized) {
      return;
    }

    const nextValue = value;
    this.consultationReasonSelections.update((items) => {
      const current = items[normalized] ?? { checked: false, value: '', important: false };
      return {
        ...items,
        [normalized]: {
          ...current,
          checked: nextValue.trim().length > 0 || current.checked,
          value: nextValue
        }
      };
    });
  }

  setConsultationReasonImportant(reason: string, important: boolean): void {
    const normalized = reason.trim();
    if (!normalized) {
      return;
    }

    this.consultationReasonSelections.update((items) => {
      const current = items[normalized] ?? { checked: false, value: '', important: false };
      return {
        ...items,
        [normalized]: {
          ...current,
          checked: current.checked || important,
          important
        }
      };
    });
  }

  applyConsultationEditorCommand(
    section: ConsultationEditorSection,
    command: 'bold' | 'italic' | 'underline' | 'insertUnorderedList' | 'insertOrderedList'
  ): void {
    const editor = this.getConsultationEditorElement(section);
    if (!editor) {
      return;
    }

    editor.focus();
    document.execCommand(command, false);
  }

  getEvaRangeBackground(value: number): string {
    const normalized = Math.max(0, Math.min(10, Number(value) || 0));
    const progress = normalized * 10;
    let color = '#28a745';

    if (normalized <= 5) {
      const ratio = normalized / 5;
      color = this.interpolateColor('#28a745', '#fd7e14', ratio);
    } else {
      const ratio = (normalized - 5) / 5;
      color = this.interpolateColor('#fd7e14', '#dc3545', ratio);
    }

    return `linear-gradient(90deg, ${color} 0%, ${color} ${progress}%, #d9e2ec ${progress}%, #d9e2ec 100%)`;
  }

  async saveConsultation(options: { closeOnSuccess?: boolean; isAutoSave?: boolean } = {}): Promise<void> {
    const closeOnSuccess = options.closeOnSuccess ?? true;
    const isAutoSave = options.isAutoSave ?? false;

    if (!this.canCreateConsultation()) {
      return;
    }

    if (this.consultationModalMode() === 'create') {
      if (isAutoSave) {
        await this.persistNewConsultationDraft();
      } else {
        await this.createConsultationFromModal(closeOnSuccess);
      }
      return;
    }

    const active = this.activeConsultation();
    if (!active || this.consultationEditForm.invalid || this.isSavingConsultation()) {
      return;
    }

    if (isAutoSave && !this.hasConsultationChanges(active)) {
      return;
    }

    this.isSavingConsultation.set(true);
    if (!isAutoSave) {
      this.consultationSaveError.set('');
    }
    this.consultationAutosaveState.set(isAutoSave ? 'saving' : 'idle');

    try {
      const payload = this.buildConsultationUpdatePayload(active);
      const updated = await this.api.updateConsultation(active.id, payload);

      this.consultations.update((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      this.activeConsultation.set(updated);
      this.consultationLastSavedAt.set(Date.now());
      this.consultationAutosaveState.set('saved');
      if (isAutoSave) {
        this.showAutosaveToast('Consultation sauvegardée automatiquement');
      }

      if (closeOnSuccess) {
        this.closeConsultationModal();
      }
    } catch {
      if (!isAutoSave) {
        this.consultationSaveError.set('Impossible d’enregistrer la consultation.');
      }
      this.consultationAutosaveState.set('error');
    } finally {
      this.isSavingConsultation.set(false);
    }
  }

  async saveConsultationDraftNow(): Promise<void> {
    if (this.consultationModalMode() !== 'create') {
      return;
    }

    await this.persistNewConsultationDraft({ manual: true });
  }

  /** Ouvre (ou télécharge) le compte rendu PDF d'une consultation enregistrée. */
  async generateConsultationSummaryPdf(consultation: ConsultationRecord, sendByEmail = false): Promise<void> {
    const patient = this.patient();
    if (!patient || this.isGeneratingConsultationPdf()) {
      return;
    }

    const preferDownload = this.preferences()?.pdfDisplayMode === 'download';
    const previewWindow = !preferDownload && !sendByEmail
      ? window.open('about:blank', '_blank')
      : null;

    this.consultationPdfError.set('');
    this.isGeneratingConsultationPdf.set(true);

    try {
      const [profile, offices] = await Promise.all([
        this.api.getMyUserProfile(),
        this.api.getOffices().catch(() => [] as Office[])
      ]);
      const officeId = this.consultationOfficeId() ?? this.authService.activeOfficeId();
      const office = offices.find((item) => item.id === Number(officeId)) ?? (offices.length === 1 ? offices[0] : null);

      const pdf = this.pdfBuilder.buildConsultationReportPdf({
        patientName: patient.fullName,
        startedAt: consultation.startedAt,
        practitioner: consultation.practitioner,
        title: consultation.title,
        profile: consultation.profile,
        heightCm: consultation.heightCm,
        weightKg: consultation.weightKg,
        evaBefore: consultation.evaBefore,
        evaAfter: consultation.evaAfter,
        reasons: consultation.reasonItems,
        motifMain: this.htmlToPlainText(consultation.motifMainHtml),
        tests: this.htmlToPlainText(consultation.testsHtml),
        schema: this.schemaToPlainText(consultation.schemaHtml),
        treatments: this.htmlToPlainText(consultation.treatmentsHtml),
        remarks: this.htmlToPlainText(consultation.remarksHtml)
      }, office, profile, this.consultationOfficeName());

      const filename = `${this.toFileSlug(patient.fullName)}_consultation_${this.toFileSlug(this.formatShortDate(consultation.startedAt)) || 'date'}.pdf`;

      if (sendByEmail) {
        await this.email.compose(patient, `le compte rendu de votre consultation du ${this.formatShortDate(consultation.startedAt)}`, filename, pdf.output('blob'));
      } else if (preferDownload) {
        pdf.save(filename);
      } else {
        const blob = pdf.output('blob');
        const url = URL.createObjectURL(blob);
        if (previewWindow) {
          previewWindow.location.href = url;
        } else {
          const fallbackWindow = window.open(url, '_blank');
          if (!fallbackWindow) {
            window.location.assign(url);
          }
        }

        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    } catch {
      if (previewWindow && !previewWindow.closed) {
        previewWindow.close();
      }
      this.consultationPdfError.set('Impossible de générer le PDF du compte rendu.');
    } finally {
      this.isGeneratingConsultationPdf.set(false);
    }
  }

  onConsultationRichTextInput(section: ConsultationEditorSection, event: Event): void {
    const html = (event.target as HTMLDivElement).innerHTML;
    if (section === 'motifMainHtml') this.consultationMotifMainHtml.set(html);
    else if (section === 'testsHtml') this.consultationTestsHtml.set(html);
    else if (section === 'schemaHtml') this.consultationSchemaHtml.set(html);
    else if (section === 'treatmentsHtml') this.consultationTreatmentsHtml.set(html);
    else this.consultationRemarksHtml.set(html);
  }

  async prepareConsultationInvoice(): Promise<void> {
    await this.loadConsultationContext();
    this.consultationBillingChoice.set('bill');
    if (!this.activeConsultationBillingState()) {
      this.populateConsultationBillingForm();
    }
    this.isConsultationBillingModalOpen.set(true);
  }

  isConsultationPaymentPending(): boolean {
    if (this.consultationBillingChoice() === 'free') {
      return false;
    }

    const billing = this.activeConsultationBillingState();
    if (!billing) {
      return true;
    }

    return billing.paymentStatus !== 'paid';
  }

  markConsultationAsFreeAct(): void {
    this.consultationBillingChoice.set('free');
    this.isConsultationBillingModalOpen.set(false);
  }

  closeConsultationBillingModal(): void {
    this.isConsultationBillingModalOpen.set(false);
  }

  async saveConsultationBillingDraft(): Promise<void> {
    if (!this.canInvoiceConsultation()) {
      return;
    }
    const patient = this.patient();
    if (!patient || this.isGeneratingConsultationInvoice()) {
      return;
    }

    // If the consultation has not been saved yet (create mode), save it first so we
    // have a real consultation ID to attach the invoice to.
    if (this.consultationModalMode() === 'create') {
      await this.createConsultationFromModal(false);
      // If the consultation still has no ID after the save attempt, abort billing.
      if (!this.activeConsultation()?.id) {
        return;
      }
    }

    this.consultationBillingChoice.set('bill');
    this.isGeneratingConsultationInvoice.set(true);
    this.documentActionError.set('');

    try {
      const offices = await this.api.getOffices();
      const office = this.resolveConsultationBillingOffice(offices);
      if (!office) {
        this.documentActionError.set('Aucun cabinet actif trouvé pour appliquer le template de facture.');
        return;
      }
      const profile = await this.api.getMyUserProfile();
      const nowIso = new Date().toISOString();

      const raw = this.consultationBillingForm.getRawValue();
      const rawName = String(raw.documentName ?? '').trim() || 'Facture acquittee';
      const fileName = rawName.toLowerCase().endsWith('.pdf') ? rawName : `${rawName}.pdf`;
      const paymentMethod = String(raw.paymentMethod ?? '').trim();
      const currency = String(office.devise ?? 'EUR').trim() || 'EUR';
      const totalAmount = this.consultationBillingTotalTtc();
      const serviceLabel = String(raw.serviceLabel ?? '').trim() || 'Consultation';
      const quantity = Number(raw.quantity ?? 1);
      const amountHt = Number(raw.amountHt ?? 0);
      const tvaRate = Number(raw.tvaRate ?? 0);
      const paymentComment = String(raw.internalComment ?? '').trim() || 'Paiement enregistre lors de la facturation';
      const status: ConsultationPaymentStatus = !paymentMethod || paymentMethod === PAYMENT_PENDING_LABEL
        ? 'pending'
        : 'paid';
      const payments: ConsultationPaymentEntry[] = status === 'paid'
        ? [
          {
            id: this.createTempKey('pay'),
            amount: totalAmount,
            currency,
            method: paymentMethod,
            bankName: '',
            chequeNumber: '',
            comment: paymentComment,
            paidAt: nowIso
          }
        ]
        : [];

      const consultationId = this.activeConsultation()?.id ?? null;

      // La facture est enregistrée d'abord : le serveur attribue le numéro
      // (séquentiel, sans trou). Le PDF est ensuite construit avec CE numéro, de
      // sorte que la pièce et l'enregistrement comptable portent le même numéro.
      const { invoiceId, invoiceNumber } = await this.api.createBillingInvoice({
        patientId: patient.id,
        consultationId,
        officeId: office.id,
        amountCents: Math.round(totalAmount * 100),
        status: status === 'paid' ? 'payee' : 'impayee',
        paymentMethod,
        issuedAt: nowIso,
        currency,
        notes: String(raw.internalComment ?? '').trim(),
        lineItems: [{
          label: serviceLabel,
          quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
          unitAmountHtCents: Math.max(0, Math.round(amountHt * 100)),
          vatRate: Number.isFinite(tvaRate) ? tvaRate : 0,
          displayOrder: 0
        }],
        payments: payments.map((payment) => ({
          paidAt: payment.paidAt,
          amountCents: Math.max(0, Math.round(payment.amount * 100)),
          currency: payment.currency,
          paymentMethod: payment.method,
          bankName: payment.bankName,
          chequeNumber: payment.chequeNumber,
          notes: payment.comment
        }))
      });

      const pdfBlob = this.pdfBuilder.buildConsultationInvoicePdf(
        raw,
        office,
        profile,
        nowIso,
        invoiceNumber,
        this.consultationOfficeName()
      );
      const base64 = await this.blobToBase64(pdfBlob);

      const created = await this.api.createPatientDocument(patient.id, {
        consultationId,
        officeId: office.id,
        fileName,
        mimeType: 'application/pdf',
        sizeBytes: pdfBlob.size,
        title: rawName,
        comment: String(raw.internalComment ?? '').trim(),
        contentBase64: base64,
        documentType: 'invoice'
      });

      this.patientDocuments.update((items) => [created, ...items]);
      if (consultationId) {
        const practitionerName = String(this.consultationEditForm.controls.practitioner.value ?? '').trim() || '-';
        this.upsertConsultationBillingState({
          consultationId,
          billingInvoiceId: invoiceId,
          invoiceNumber,
          totalAmount,
          currency,
          issuedAt: nowIso,
          internalComment: String(raw.internalComment ?? '').trim(),
          practitionerName,
          invoiceDocumentRef: created.documentRef,
          paymentStatus: status,
          payments
        });
      }

      this.isConsultationBillingModalOpen.set(false);
    } catch {
      this.documentActionError.set('Impossible de générer la facture PDF pour cette consultation.');
    } finally {
      this.isGeneratingConsultationInvoice.set(false);
    }
  }

  onConsultationBillingServiceChange(serviceLabel: string): void {
    const selectedLabel = String(serviceLabel ?? '').trim();
    this.consultationBillingForm.controls.serviceLabel.setValue(selectedLabel);

    const selected = this.consultationBillingServiceOptions().find((item) => item.label === selectedLabel);
    if (!selected) {
      return;
    }

    this.consultationBillingForm.patchValue({
      amountHt: selected.amountHt,
      tvaRate: selected.tvaRate
    });
  }

  async downloadFinalizedConsultationInvoice(): Promise<void> {
    const billing = this.activeConsultationBillingState();
    if (!billing) {
      return;
    }

    const document = this.patientDocuments().find((item) => item.documentRef === billing.invoiceDocumentRef);
    if (!document) {
      await this.downloadRegeneratedInvoice(billing.billingInvoiceId, 'Facture introuvable dans les documents de la consultation.');
      return;
    }

    await this.openPatientDocument(document);
  }

  // Facture sans PDF enregistré (reprise de WebOsteo, par exemple) : reconstruite depuis ses données.
  private async downloadRegeneratedInvoice(invoiceId: number | null, notFoundMessage: string): Promise<void> {
    if (invoiceId == null) {
      this.documentActionError.set(notFoundMessage);
      return;
    }
    const patient = this.patient();
    if (!patient) {
      return;
    }
    this.documentActionError.set('');
    try {
      const [invoice, offices, profile] = await Promise.all([
        this.api.getBillingInvoice(invoiceId),
        this.api.getOffices(),
        this.api.getMyUserProfile()
      ]);
      const blob = this.pdfBuilder.buildStoredInvoicePdf(invoice, patient, offices, profile);
      if (!blob) {
        this.documentActionError.set('Cet avoir se télécharge depuis la page Facturation.');
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `facture-${invoice.invoiceNumber || invoiceId}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      this.documentActionError.set('Impossible de générer la facture PDF.');
    }
  }

  isConsultationPdfDownloadPreferred(): boolean {
    return this.preferences()?.pdfDisplayMode === 'download';
  }

  async cancelConsultationInvoice(): Promise<void> {
    if (!this.canCancelInvoice()) {
      return;
    }
    const billing = this.activeConsultationBillingState();
    if (!billing) {
      return;
    }

    this.documentActionError.set('');
    const documentRef = String(billing.invoiceDocumentRef ?? '').trim();
    if (documentRef) {
      try {
        await this.api.deletePatientDocument(documentRef);
        this.patientDocuments.update((items) => items.filter((item) => item.documentRef !== documentRef));
      } catch {
        this.documentActionError.set('Impossible d\'annuler la facture pour le moment.');
        return;
      }
    }

    if (billing.billingInvoiceId != null) {
      try {
        await this.api.deleteBillingInvoice(billing.billingInvoiceId);
      } catch {
        // Best-effort: document already removed, accounting record may need manual cleanup.
      }
    }

    this.consultationBillingStates.update((items) => {
      const next = { ...items };
      delete next[billing.consultationId];
      return next;
    });

    this.persistConsultationBillingStates();
    this.consultationBillingChoice.set(null);
  }

  async openConsultationPaymentEditModal(paymentId: string): Promise<void> {
    const activeConsult = this.activeConsultation();
    if (!activeConsult) {
      return;
    }

    // Ensure both context and billing state are ready
    await this.loadConsultationContext();
    await this.hydrateConsultationBillingState(activeConsult);

    const billing = this.activeConsultationBillingState();
    if (!billing) {
      return;
    }

    const payment = billing.payments.find((entry) => entry.id === paymentId);
    if (!payment) {
      return;
    }

    const availableMethods = this.getConsultationPaymentMethodOptions();
    const resolvedMethod = availableMethods.includes(payment.method)
      ? payment.method
      : (availableMethods[0] ?? '');

    this.editingConsultationPaymentId.set(payment.id);
    this.consultationPaymentEditForm.reset({
      amount: String(payment.amount),
      method: resolvedMethod,
      bankName: String(payment.bankName ?? '').trim(),
      chequeNumber: String(payment.chequeNumber ?? '').trim(),
      comment: String(payment.comment ?? '').trim(),
      paidAtLocal: this.toDateTimeLocalValue(payment.paidAt)
    });
    this.isConsultationPaymentModalOpen.set(true);
  }

  async openConsultationPaymentCreateModal(): Promise<void> {
    const activeConsult = this.activeConsultation();
    if (!activeConsult) {
      return;
    }

    // Ensure both context and billing state are ready
    await this.loadConsultationContext();
    await this.hydrateConsultationBillingState(activeConsult);

    const billing = this.activeConsultationBillingState();
    if (!billing) {
      return;
    }

    const availableMethods = this.getConsultationPaymentMethodOptions();

    const totalPaid = billing.payments.reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0);
    const remaining = Math.max(0, Number((billing.totalAmount - totalPaid).toFixed(2)));

    this.editingConsultationPaymentId.set(null);
    this.consultationPaymentEditForm.reset({
      amount: String(remaining),
      method: availableMethods[0] ?? '',
      bankName: '',
      chequeNumber: '',
      comment: '',
      paidAtLocal: this.toDateTimeLocalValue(new Date().toISOString())
    });
    this.isConsultationPaymentModalOpen.set(true);
  }

  closeConsultationPaymentEditModal(): void {
    this.isConsultationPaymentModalOpen.set(false);
    this.editingConsultationPaymentId.set(null);
    this.consultationPaymentEditForm.reset({
      amount: '0',
      method: '',
      bankName: '',
      chequeNumber: '',
      comment: '',
      paidAtLocal: ''
    });
  }

  async saveConsultationPaymentEdit(): Promise<void> {
    if (!this.canManagePayments()) {
      return;
    }
    const billing = this.activeConsultationBillingState();
    const paymentId = this.editingConsultationPaymentId();
    if (!billing || this.isSavingConsultationPayment()) {
      return;
    }

    const raw = this.consultationPaymentEditForm.getRawValue();
    const amount = this.parsePaymentAmount(raw.amount);
    const method = String(raw.method ?? '').trim();
    const bankName = String(raw.bankName ?? '').trim();
    const chequeNumber = String(raw.chequeNumber ?? '').trim();
    const comment = String(raw.comment ?? '').trim();
    const isCheque = this.isChequePaymentMethod(method);
    const paidAt = this.fromDateTimeLocalValue(raw.paidAtLocal);

    if (!method || amount <= 0 || !paidAt || (isCheque && (!bankName || !chequeNumber))) {
      return;
    }

    const nextPayments = paymentId
      ? billing.payments.map((entry) =>
        entry.id === paymentId
          ? {
            ...entry,
            amount,
            method,
            bankName: isCheque ? bankName : '',
            chequeNumber: isCheque ? chequeNumber : '',
            comment,
            paidAt
          }
          : entry
      )
      : [
        ...billing.payments,
        {
          id: this.createTempKey('pay'),
          amount,
          currency: billing.currency,
          method,
          bankName: isCheque ? bankName : '',
          chequeNumber: isCheque ? chequeNumber : '',
          comment,
          paidAt
        }
      ];

    this.isSavingConsultationPayment.set(true);
    this.documentActionError.set('');

    try {
      const invoiceId = Number(billing.billingInvoiceId);
      if (Number.isInteger(invoiceId) && invoiceId > 0) {
        const invoice = await this.api.updateBillingInvoicePayments(invoiceId, {
          payments: nextPayments.map((entry) => ({
            paidAt: entry.paidAt,
            amountCents: Math.max(0, Math.round(entry.amount * 100)),
            currency: entry.currency,
            paymentMethod: entry.method,
            bankName: entry.bankName,
            chequeNumber: entry.chequeNumber,
            notes: String(entry.comment ?? "").trim()
          }))
        });
        this.upsertConsultationBillingState(
          this.mapInvoiceDetailToConsultationBillingState(
            billing.consultationId,
            billing.practitionerName,
            billing.invoiceDocumentRef,
            invoice
          )
        );
      } else {
        this.upsertConsultationBillingState({
          ...billing,
          payments: nextPayments,
          paymentStatus: this.computeConsultationPaymentStatus(billing.totalAmount, nextPayments)
        });
      }

      this.closeConsultationPaymentEditModal();
    } catch {
      this.documentActionError.set('Impossible de mettre à jour le paiement pour le moment.');
    } finally {
      this.isSavingConsultationPayment.set(false);
    }
  }

  async deleteConsultationPayment(paymentId: string): Promise<void> {
    if (!this.canManagePayments()) {
      return;
    }
    const billing = this.activeConsultationBillingState();
    if (!billing || this.isSavingConsultationPayment()) {
      return;
    }

    const nextPayments = billing.payments.filter((entry) => entry.id !== paymentId);
    this.isSavingConsultationPayment.set(true);
    this.documentActionError.set('');

    try {
      const invoiceId = Number(billing.billingInvoiceId);
      if (Number.isInteger(invoiceId) && invoiceId > 0) {
        const invoice = await this.api.updateBillingInvoicePayments(invoiceId, {
          payments: nextPayments.map((entry) => ({
            paidAt: entry.paidAt,
            amountCents: Math.max(0, Math.round(entry.amount * 100)),
            currency: entry.currency,
            paymentMethod: entry.method,
            bankName: entry.bankName,
            chequeNumber: entry.chequeNumber,
            notes: String(entry.comment ?? "").trim()
          }))
        });
        this.upsertConsultationBillingState(
          this.mapInvoiceDetailToConsultationBillingState(
            billing.consultationId,
            billing.practitionerName,
            billing.invoiceDocumentRef,
            invoice
          )
        );
      } else {
        this.upsertConsultationBillingState({
          ...billing,
          payments: nextPayments,
          paymentStatus: this.computeConsultationPaymentStatus(billing.totalAmount, nextPayments)
        });
      }
    } catch {
      this.documentActionError.set('Impossible de supprimer le paiement pour le moment.');
    } finally {
      this.isSavingConsultationPayment.set(false);
    }
  }

  consultationBmi(consultation: ConsultationRecord): string | null {
    if (!consultation.heightCm || !consultation.weightKg) {
      return null;
    }

    return (consultation.weightKg / ((consultation.heightCm / 100) ** 2)).toFixed(1);
  }

  formatConsultationDate(value: string): string {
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

  formatLongDate(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return value;
    }

    return new Intl.DateTimeFormat('fr-FR', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    }).format(date);
  }

  formatShortDate(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return value;
    }

    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).format(date);
  }

  formatFileSize(sizeBytes: number): string {
    if (sizeBytes < 1024) {
      return `${sizeBytes} o`;
    }
    if (sizeBytes < 1024 * 1024) {
      return `${(sizeBytes / 1024).toFixed(1)} Ko`;
    }
    return `${(sizeBytes / (1024 * 1024)).toFixed(1)} Mo`;
  }

  getConsultationBillingPaidAmount(billing: ConsultationBillingState): number {
    const total = billing.payments.reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0);
    return Number(total.toFixed(2));
  }

  getConsultationPaymentMethodOptions(): string[] {
    const values = this.consultationBillingPaymentMethodOptions()
      .map((value) => String(value ?? '').trim())
      .filter((value) => value.length > 0);

    return [...new Set(values)];
  }

  getConsultationPaymentValidationError(): string {
    const raw = this.consultationPaymentEditForm.getRawValue();
    const amount = this.parsePaymentAmount(raw.amount);
    if (amount <= 0) {
      return 'Saisissez un montant supérieur à 0.';
    }

    const method = String(raw.method ?? '').trim();
    if (!method) {
      return 'Sélectionnez un moyen de paiement.';
    }

    if (this.isChequePaymentMethod(method)) {
      const bankName = String(raw.bankName ?? '').trim();
      if (!bankName) {
        return 'Renseignez la banque du chèque.';
      }

      const chequeNumber = String(raw.chequeNumber ?? '').trim();
      if (!chequeNumber) {
        return 'Renseignez le numero du chèque.';
      }
    }

    const allowedMethods = this.getConsultationPaymentMethodOptions();
    if (allowedMethods.length === 0) {
      return 'Aucun moyen de paiement actif n\'est configuré pour ce cabinet.';
    }

    if (!allowedMethods.includes(method)) {
      return 'Le moyen de paiement doit faire partie des moyens actifs du cabinet.';
    }

    const paidAtRaw = String(raw.paidAtLocal ?? '').trim();
    if (!paidAtRaw) {
      return 'Renseignez la date et heure du paiement.';
    }

    if (!this.fromDateTimeLocalValue(paidAtRaw)) {
      return 'Date et heure de paiement invalides.';
    }

    return '';
  }

  getConsultationBillingRemainingAmount(billing: ConsultationBillingState): number {
    const remaining = Math.max(0, billing.totalAmount - this.getConsultationBillingPaidAmount(billing));
    return Number(remaining.toFixed(2));
  }

  getRelatedPatientIcon(sex: Patient['sex']): string {
    if (sex === 'Femme') return 'fa-solid fa-venus';
    if (sex === 'Homme') return 'fa-solid fa-mars';
    return 'fa-solid fa-circle-question';
  }

  getRelatedPatientMeta(patient: Patient): string {
    const ageText = patient.age === null ? 'Âge inconnu' : `${patient.age}\u00a0ans`;
    const consultationText = `${patient.consultationCount} consultation${patient.consultationCount > 1 ? 's' : ''}`;
    return `${ageText} - ${consultationText}`;
  }

  formatRelatedPatientLabel(patient: Patient): string {
    // Le nom est déjà rangé « NOM Prénom » : on l'affiche tel quel, noms composés compris.
    const namePart = String(patient.fullName ?? '').trim().replace(/\s+/g, ' ') || 'INCONNU';
    const agePart = patient.age === null ? 'Âge inconnu' : `${patient.age}\u00a0ans`;
    return `${namePart} - ${agePart}`;
  }

  private async load(id: number): Promise<void> {
    this.isLoading.set(true);
    this.isLoadingDocuments.set(true);
    this.structuredAntecedents.set(null);

    try {
      const [patient, consultations, documents, preferences, antecedents] = await Promise.all([
        this.api.getPatientDetail(id),
        this.api.getPatientConsultations(id),
        this.api.getPatientDocuments(id),
        this.api.getMyAgendaPreferences(),
        this.api.getPatientAntecedents(id).catch(() => [])
      ]);

      this.patient.set(patient);
      this.hydrateRelatedPatients(patient.relatedPeople, this.viewRelatedPatients);
      this.consultations.set(consultations);
      this.patientDocuments.set(documents);
      this.preferences.set(preferences);
      this.structuredAntecedents.set(
        antecedents.length > 0
          ? this.mapStructuredAntecedentsToTimelineItems(antecedents)
          : null
      );
      this.startEdit();
      this.startPatientAutosave();
      this.primeConsultationBillingStates(consultations);

      queueMicrotask(() => {
        if (this.pendingFocusedConsultationId != null) {
          this.focusConsultationById(this.pendingFocusedConsultationId);
        }
      });
    } catch {
      this.patient.set(null);
      this.consultations.set([]);
      this.patientDocuments.set([]);
      this.structuredAntecedents.set(null);
      this.stopPatientAutosave();
    } finally {
      this.isLoading.set(false);
      this.isLoadingDocuments.set(false);
    }
  }

  private startEdit(): void {
    const patient = this.patient();
    if (!patient) {
      return;
    }

    this.editForm.reset({
      lastName: patient.lastName,
      firstName: patient.firstName,
      sex: patient.sex,
      birthDate: patient.birthDate,
      mobilePhone: patient.mobilePhone,
      landlinePhone: patient.landlinePhone,
      email: patient.email,
      address1: patient.address1,
      address2: patient.address2,
      postalCode: patient.postalCode,
      city: patient.city,
      country: patient.country,
      maritalStatus: patient.maritalStatus,
      childrenCount: patient.childrenCount,
      occupationOrSchool: patient.occupationOrSchool,
      hobbies: patient.hobbies,
      primaryDoctor: patient.primaryDoctor,
      socialSecurityNumber: patient.socialSecurityNumber,
      insuranceNumber: patient.insuranceNumber ?? '',
      referredBy: patient.referredBy,
      manualPreference: patient.manualPreference,
      generalRemarks: patient.generalRemarks,
      relatedPeople: patient.relatedPeople,
      medicalHistory: patient.medicalHistory,
      isDeceased: patient.isDeceased
    });

    this.editSex.set(patient.sex);
    this.saveError.set('');
    this.primaryDoctorSearch.set(patient.primaryDoctor ?? '');
    this.primaryDoctorIsNew.set(false);
    this.hydrateRelatedPatients(patient.relatedPeople, this.selectedRelatedPatients);
    this.updateLocationSuggestions(patient.postalCode, patient.city);
  }

  private hydrateRelatedPatients(relatedPeople: string, target: WritableSignal<RelatedPatient[]>): void {
    const entries = String(relatedPeople ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const names = entries.map(relatedEntryName);

    target.set(
      entries.map((entry, index) => ({
        id: -(index + 1),
        fullName: relatedEntryName(entry),
        relation: relatedEntryRelation(entry),
        phone: '',
        lastVisit: '',
        sex: 'Non renseigne',
        age: null,
        city: '',
        consultationCount: 0
      }))
    );

    void this.enrichRelatedPatientsWithRealData(names, target);
  }

  private async enrichRelatedPatientsWithRealData(names: string[], target: WritableSignal<RelatedPatient[]>): Promise<void> {
    if (names.length === 0) {
      return;
    }

    const normalize = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase();

    await Promise.all(
      names.map(async (name) => {
        try {
          const results = await this.api.getPatients(name);
          const match = results.find((p) => normalize(p.fullName) === normalize(name));
          if (match) {
            target.update((items) =>
              items.map((item) => (normalize(item.fullName) === normalize(name) && item.id < 0 ? { ...match, relation: item.relation } : item))
            );
          }
        } catch (error) {
          console.error(`[enrichRelatedPatients] Failed to look up patient "${name}":`, error);
        }
      })
    );

    this.cdr.markForCheck();
  }

  private async loadLocationPairs(): Promise<void> {
    try {
      const pairs = await this.api.getPatientLocations();
      this.locationPairs.set(pairs);
      this.updateLocationSuggestions(this.editForm.controls.postalCode.value, this.editForm.controls.city.value);
    } catch {
      this.locationPairs.set([]);
      this.postalCodeSuggestions.set([]);
      this.citySuggestions.set([]);
    }
  }

  private updateLocationSuggestions(postalCode: string, city: string): void {
    const postalQuery = String(postalCode ?? '').trim().toLowerCase();
    const cityQuery = String(city ?? '').trim().toLowerCase();

    const matches = this.locationPairs().filter((pair) => {
      const pairPostalCode = pair.postalCode.toLowerCase();
      const pairCity = pair.city.toLowerCase();
      return (!postalQuery || pairPostalCode.includes(postalQuery)) && (!cityQuery || pairCity.includes(cityQuery));
    });

    this.postalCodeSuggestions.set([...new Set(matches.map((pair) => pair.postalCode))].slice(0, 12));
    this.citySuggestions.set([...new Set(matches.map((pair) => pair.city))].slice(0, 12));
  }

  private syncCityFromPostalCode(postalCode: string): void {
    if (this.isSynchronizingLocationFields) {
      return;
    }

    const target = String(postalCode ?? '').trim().toLowerCase();
    if (!target) {
      return;
    }

    const exactMatches = this.locationPairs().filter((pair) => pair.postalCode.toLowerCase() === target);
    if (!exactMatches.length) {
      return;
    }

    const currentCity = this.editForm.controls.city.value.trim().toLowerCase();
    if (exactMatches.some((pair) => pair.city.toLowerCase() === currentCity)) {
      return;
    }

    this.isSynchronizingLocationFields = true;
    this.editForm.controls.city.setValue(exactMatches[0].city);
    this.isSynchronizingLocationFields = false;
    this.updateLocationSuggestions(this.editForm.controls.postalCode.value, this.editForm.controls.city.value);
  }

  private syncPostalCodeFromCity(city: string): void {
    if (this.isSynchronizingLocationFields) {
      return;
    }

    const target = String(city ?? '').trim().toLowerCase();
    if (!target) {
      return;
    }

    const exactMatches = this.locationPairs().filter((pair) => pair.city.toLowerCase() === target);
    if (!exactMatches.length) {
      return;
    }

    const currentPostalCode = this.editForm.controls.postalCode.value.trim().toLowerCase();
    if (exactMatches.some((pair) => pair.postalCode.toLowerCase() === currentPostalCode)) {
      return;
    }

    this.isSynchronizingLocationFields = true;
    this.editForm.controls.postalCode.setValue(exactMatches[0].postalCode);
    this.isSynchronizingLocationFields = false;
    this.updateLocationSuggestions(this.editForm.controls.postalCode.value, this.editForm.controls.city.value);
  }

  private async searchRelatedPatients(term: string): Promise<void> {
    const requestId = ++this.relatedSearchRequestId;

    try {
      const results = await this.api.getPatients(term);
      if (requestId !== this.relatedSearchRequestId) {
        return;
      }

      const existingIds = new Set(this.selectedRelatedPatients().map((patient) => patient.id));
      const currentId = this.patient()?.id;
      this.relatedSearchResults.set(
        results.filter((patient) => !existingIds.has(patient.id) && patient.id !== currentId)
      );
    } catch {
      if (requestId === this.relatedSearchRequestId) {
        this.relatedSearchResults.set([]);
      }
    } finally {
      if (requestId === this.relatedSearchRequestId) {
        this.isSearchingRelated.set(false);
      }
    }

    this.cdr.markForCheck();
  }

  private async searchPrimaryDoctorSuggestions(term: string): Promise<void> {
    const requestId = ++this.primaryDoctorSearchRequestId;
    try {
      const contacts = await this.api.searchPeopleContacts(term, 'directory');
      if (requestId !== this.primaryDoctorSearchRequestId) {
        return;
      }

      this.primaryDoctorSuggestions.set(contacts.slice(0, 8));
      this.primaryDoctorIsNew.set(contacts.length === 0);
    } catch {
      if (requestId !== this.primaryDoctorSearchRequestId) {
        return;
      }
      this.primaryDoctorSuggestions.set([]);
    } finally {
      if (requestId === this.primaryDoctorSearchRequestId) {
        this.isSearchingPrimaryDoctor.set(false);
      }
    }
  }

  private syncRelatedPeopleField(): void {
    this.editForm.controls.relatedPeople.setValue(formatRelatedPeople(this.selectedRelatedPatients()));
  }

  private parseAntecedents(raw: string): AntecedentTimelineItem[] {
    const source = String(raw ?? '').trim();
    if (!source) {
      return [];
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch {
      return [
        {
          id: 'legacy-text',
          category: 'Antécédent',
          description: source,
          dateDisplay: '',
          precision: 'date',
          sortKey: 0,
          important: false
        }
      ];
    }

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map((entry, index) => {
        const record = entry as Record<string, unknown>;
        const description = String(record['description'] ?? record['label'] ?? '').trim();

        const precisionValue = record['datePrecision'];
        const precision = precisionValue === 'year' || precisionValue === 'month' || precisionValue === 'date'
          ? (precisionValue as AntecedentPrecision)
          : 'date';
        const sortKeyValue = Number(record['sortKey']);

        return {
          id: String(record['id'] ?? `${index}`),
          category: String(record['category'] ?? 'Antécédent').trim() || 'Antécédent',
          description: description || 'Détail non renseigné',
          dateDisplay: String(record['dateDisplay'] ?? record['date'] ?? '').trim(),
          precision,
          sortKey: Number.isFinite(sortKeyValue) ? sortKeyValue : 0,
          important: Boolean(record['important'])
        } satisfies AntecedentTimelineItem;
      })
      .sort((left, right) => right.sortKey - left.sortKey);
  }

  private buildAntecedentSortKey(precision: AntecedentPrecision, display: string): number | null {
    if (precision === 'year') {
      const year = Number(display);
      if (!Number.isInteger(year)) {
        return null;
      }
      return year * 10000 + 1231;
    }

    if (precision === 'month') {
      const [monthStr, yearStr] = display.split('/');
      const month = Number(monthStr);
      const year = Number(yearStr);
      if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
        return null;
      }
      return year * 10000 + month * 100 + 31;
    }

    const [dayStr, monthStr, yearStr] = display.split('/');
    const day = Number(dayStr);
    const month = Number(monthStr);
    const year = Number(yearStr);
    if (
      !Number.isInteger(year) ||
      !Number.isInteger(month) ||
      !Number.isInteger(day) ||
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > 31
    ) {
      return null;
    }

    return year * 10000 + month * 100 + day;
  }

  private syncMedicalHistoryFromAntecedents(items: AntecedentTimelineItem[]): void {
    const sortedItems = [...items].sort((left, right) => right.sortKey - left.sortKey);
    const serialized = sortedItems.map((item) => ({
      id: item.id,
      datePrecision: item.precision,
      date: item.dateDisplay,
      category: item.category,
      description: item.description,
      important: item.important,
      sortKey: item.sortKey
    }));

    const value = JSON.stringify(serialized);
    this.structuredAntecedents.set(sortedItems);
    this.editForm.controls.medicalHistory.setValue(value);
    this.editForm.controls.medicalHistory.markAsDirty();

    this.patient.update((current) => {
      if (!current) {
        return current;
      }
      return {
        ...current,
        medicalHistory: value
      };
    });
  }

  private mapStructuredAntecedentsToTimelineItems(records: PatientAntecedentRecord[]): AntecedentTimelineItem[] {
    return records
      .map((record) => ({
        id: `db-${record.id}`,
        category: String(record.category ?? '').trim() || 'Antécédent',
        description: String(record.description ?? '').trim() || 'Détail non renseigné',
        dateDisplay: String(record.date ?? '').trim(),
        precision: record.datePrecision,
        sortKey: Number(record.sortKey) || 0,
        important: Boolean(record.important)
      }))
      .filter((item) => item.dateDisplay.length > 0 && item.category.length > 0)
      .sort((left, right) => right.sortKey - left.sortKey);
  }

  private ensureAntecedentOption(category: string): void {
    const normalized = String(category ?? '').trim();
    if (!normalized) {
      return;
    }

    this.antecedentCategoryOptions.update((items) => {
      if (items.includes(normalized)) {
        return items;
      }
      return [...items, normalized].sort((left, right) => left.localeCompare(right, 'fr'));
    });
  }

  private focusConsultationById(consultationId: number): void {
    const consultation = this.consultationRecords().find((entry) => entry.id === consultationId);
    if (!consultation) {
      return;
    }

    queueMicrotask(() => this.openConsultationModal(consultation));
  }

  private parseNullableNumber(value: string): number | null {
    const normalized = String(value ?? '').trim();
    if (!normalized) {
      return null;
    }

    const parsed = Number(normalized.replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : null;
  }

  private async uploadConsultationDocuments(files: File[]): Promise<void> {
    const patientId = this.patient()?.id ?? null;
    const consultationId = this.activeConsultation()?.id ?? null;

    if (!patientId || !consultationId || this.isUploadingConsultationDocuments()) {
      return;
    }

    this.documentActionError.set('');
    this.isUploadingConsultationDocuments.set(true);

    try {
      for (const file of files) {
        const contentBase64 = await this.fileToBase64(file);
        const created = await this.api.createPatientDocument(patientId, {
          consultationId,
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
          title: file.name,
          comment: '',
          contentBase64
        });

        this.patientDocuments.update((items) => [created, ...items]);
      }
    } catch {
      this.documentActionError.set('Impossible d\'ajouter le document.');
    } finally {
      this.isUploadingConsultationDocuments.set(false);
    }
  }

  private async uploadPatientDocuments(files: File[]): Promise<void> {
    if (this.isUploadingPatientDocuments()) {
      return;
    }

    const patientId = this.patient()?.id;
    if (!patientId) {
      return;
    }

    this.documentActionError.set('');
    this.isUploadingPatientDocuments.set(true);

    try {
      const createdDocuments: PatientDocumentSummary[] = [];

      for (const file of files) {
        const contentBase64 = await this.fileToBase64(file);
        const created = await this.api.createPatientDocument(patientId, {
          consultationId: null,
          officeId: this.consultationOfficeId(),
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
          title: file.name,
          comment: '',
          contentBase64
        });

        createdDocuments.push(created);
      }

      this.patientDocuments.update((items) => [...createdDocuments, ...items]);
    } catch {
      this.documentActionError.set('Impossible d\'ajouter le document patient.');
    } finally {
      this.isUploadingPatientDocuments.set(false);
    }
  }

  private async createConsultationFromModal(closeOnSuccess: boolean): Promise<void> {
    const patientId = this.patient()?.id ?? null;
    if (!patientId || this.consultationEditForm.invalid || this.isSavingConsultation()) {
      return;
    }

    this.isSavingConsultation.set(true);
    this.isCreatingConsultation.set(true);
    this.consultationSaveError.set('');
    this.consultationAutosaveState.set('idle');

    try {
      const created = await this.api.createPatientConsultation(patientId, this.buildCreateConsultationPayload());

      this.consultations.update((items) => [created, ...items]);
      this.activeConsultation.set(created);
      this.consultationModalMode.set('edit');
      this.consultationLastSavedAt.set(Date.now());
      this.consultationAutosaveState.set('saved');
      this.consultationPendingDocuments.set([]);
      const docs = await this.api.getPatientDocuments(patientId);
      this.patientDocuments.set(docs);

      try {
        await this.api.deleteNewConsultationDraft(patientId);
      } catch {
        // The consultation is already created; draft cleanup failure must stay non-blocking.
      }

      if (closeOnSuccess) {
        this.closeConsultationModal();
      }
    } catch {
      this.consultationAutosaveState.set('idle');
      this.consultationSaveError.set('Impossible de créer la consultation.');
    } finally {
      this.isCreatingConsultation.set(false);
      this.isSavingConsultation.set(false);
    }
  }

  private buildCreateConsultationPayload(): CreatePatientConsultationPayload {
    const raw = this.consultationEditForm.getRawValue();

    return {
      startedAt: this.fromDateTimeLocalValue(raw.startedAtLocal) ?? new Date().toISOString(),
      practitioner: raw.practitioner,
      title: raw.title,
      important: raw.important,
      heightCm: this.parseNullableNumber(raw.heightCm),
      weightKg: this.parseNullableNumber(raw.weightKg),
      evaBefore: Number(raw.evaBefore) || 0,
      evaAfter: Number(raw.evaAfter) || 0,
      profile: raw.profile,
      reasonItems: this.consultationSelectedReasonItems(),
      motifMainHtml: this.consultationMotifMainHtml(),
      testsHtml: this.consultationTestsHtml(),
      schemaHtml: this.consultationSchemaHtml(),
      treatmentsHtml: this.consultationTreatmentsHtml(),
      remarksHtml: this.consultationRemarksHtml(),
      officeId: this.consultationOfficeId(),
      consultationDocuments: this.consultationPendingDocuments().map((doc) => ({
        documentRef: doc.documentRef,
        fileName: doc.fileName,
        mimeType: doc.mimeType,
        sizeBytes: doc.sizeBytes,
        title: doc.title,
        comment: doc.comment,
        contentBase64: doc.contentBase64,
        documentType: doc.documentType
      }))
    };
  }

  private hasCreateConsultationDraftChanges(): boolean {
    return this.consultationEditForm.dirty
      || Boolean(this.consultationMotifMainHtml().trim())
      || Boolean(this.consultationTestsHtml().trim())
      || Boolean(this.consultationSchemaHtml().trim())
      || Boolean(this.consultationTreatmentsHtml().trim())
      || Boolean(this.consultationRemarksHtml().trim())
      || this.consultationPendingDocuments().length > 0
      || this.consultationSelectedReasonItems().length > 0;
  }

  private async persistNewConsultationDraft(options?: { manual?: boolean }): Promise<void> {
    const isManual = options?.manual === true;

    if (this.consultationModalMode() !== 'create') {
      return;
    }

    const patientId = this.patient()?.id ?? null;
    if (!patientId || this.consultationEditForm.invalid) {
      return;
    }

    if (!this.hasCreateConsultationDraftChanges()) {
      return;
    }

    if (this.isPersistingConsultationDraft) {
      this.pendingConsultationDraftSave = true;
      return;
    }

    this.isPersistingConsultationDraft = true;
    this.consultationAutosaveState.set('saving');
    try {
      await this.api.saveNewConsultationDraft(patientId, this.buildCreateConsultationPayload());
      this.consultationLastSavedAt.set(Date.now());
      this.consultationAutosaveState.set('saved');
      if (isManual) {
        this.showAutosaveToast('Brouillon de consultation sauvegardé', { force: true });
      } else {
        this.showAutosaveToast('Brouillon de consultation sauvegardé automatiquement');
      }
    } catch {
      this.consultationAutosaveState.set('error');
    } finally {
      this.isPersistingConsultationDraft = false;
      if (this.pendingConsultationDraftSave) {
        this.pendingConsultationDraftSave = false;
        void this.persistNewConsultationDraft();
      }
    }
  }

  private async addPendingConsultationDocuments(files: File[]): Promise<void> {
    if (this.isUploadingConsultationDocuments()) {
      return;
    }

    this.documentActionError.set('');
    this.isUploadingConsultationDocuments.set(true);
    try {
      const created: ConsultationUploadDocument[] = [];
      for (const file of files) {
        const contentBase64 = await this.fileToBase64(file);
        created.push({
          tempKey: this.createTempKey('consultation-doc'),
          documentRef: this.createDocumentRef(),
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
          title: file.name,
          comment: '',
          contentBase64
        });
      }

      this.consultationPendingDocuments.update((items) => [...items, ...created]);
    } catch {
      this.documentActionError.set('Impossible d\'ajouter le document.');
    } finally {
      this.isUploadingConsultationDocuments.set(false);
    }
  }

  private createDocumentRef(): string {
    const random = Math.random().toString(36).slice(2, 10);
    return `doc_${Date.now().toString(36)}_${random}`;
  }

  private createTempKey(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }

  private async loadConsultationContext(): Promise<void> {
    if (this.loadConsultationContextPromise) {
      return this.loadConsultationContextPromise;
    }

    this.isLoadingConsultationContext.set(true);
    this.loadConsultationContextPromise = (async () => {
      try {
        const preferredOfficeId = this.resolvePreferredConsultationOfficeId();
        const context: ConsultationContextPayload = await this.api.getConsultationContext(preferredOfficeId);
        this.consultationOfficeId.set(context.officeId ?? null);
        this.consultationOfficeName.set(context.officeName ?? null);
        this.practitioners.set(Array.isArray(context.practitioners) ? context.practitioners : []);
        this.consultationOfficeProfiles.set(Array.isArray(context.profiles) ? context.profiles : []);
        if (this.consultationModalMode() === 'create') {
          this.applyDefaultConsultationPractitioner();
        }
        if (Array.isArray(context.paymentMethods)) {
          const serviceOptions = (context.serviceTypes ?? [])
            .map((item) => ({
              label: String(item.label ?? '').trim(),
              amountHt: Number(item.amountHt) || 0,
              tvaRate: Number(item.vatRate) || 0
            }))
            .filter((item) => Boolean(item.label));
          this.consultationBillingServiceOptions.set(serviceOptions);
          this.consultationBillingPaymentMethodOptions.set(
            context.paymentMethods.map((m) => String(m ?? '').trim()).filter(Boolean)
          );
          this.applyConsultationBillingDefaults();
        } else {
          await this.loadConsultationBillingCatalog(context.officeId ?? preferredOfficeId ?? null);
        }
        await this.loadConsultationOfficePatientLetterTemplates(context.officeId ?? preferredOfficeId ?? null);
      } catch {
        this.consultationOfficeId.set(null);
        this.consultationOfficeName.set(null);
        this.practitioners.set([]);
        this.consultationOfficeProfiles.set([]);
        this.consultationBillingServiceOptions.set([]);
        this.consultationBillingPaymentMethodOptions.set([]);
        this.consultationOfficePatientLetterTemplates.set([]);
      } finally {
        this.isLoadingConsultationContext.set(false);
        this.loadConsultationContextPromise = null;
      }
    })();

    return this.loadConsultationContextPromise;
  }

  private async loadConsultationBillingCatalog(contextOfficeId: number | null): Promise<void> {
    try {
      const offices = await this.api.getOffices();
      const preferredOfficeId = this.resolvePreferredConsultationOfficeId();
      const requestedOfficeId = Number.isInteger(contextOfficeId) && Number(contextOfficeId) > 0
        ? Number(contextOfficeId)
        : (Number.isInteger(preferredOfficeId) && Number(preferredOfficeId) > 0 ? Number(preferredOfficeId) : null);

      const contextId = Number.isInteger(requestedOfficeId) && Number(requestedOfficeId) > 0
        ? Number(requestedOfficeId)
        : null;

      const office = (contextId !== null
        ? offices.find((item) => item.id === contextId)
        : undefined) ?? null;

      this.applyBillingCatalogFromOffice(office);
    } catch {
      this.consultationBillingServiceOptions.set([]);
      this.consultationBillingPaymentMethodOptions.set([]);
      this.applyConsultationBillingDefaults();
    }
  }

  private resolvePreferredConsultationOfficeId(): number | null {
    const activeOfficeId = this.authService.activeOfficeId();
    if (Number.isInteger(activeOfficeId) && Number(activeOfficeId) > 0) {
      return Number(activeOfficeId);
    }

    const contextOfficeId = this.consultationOfficeId();
    return Number.isInteger(contextOfficeId) && Number(contextOfficeId) > 0
      ? Number(contextOfficeId)
      : null;
  }

  private applyBillingCatalogFromOffice(office: Office | null): void {
    const serviceOptions = (office?.serviceTypes ?? [])
      .map((item) => ({
        label: String(item.label ?? '').trim(),
        amountHt: Number(item.amountHt) || 0,
        tvaRate: Number(item.vatRate) || 0,
        displayOrder: Number(item.displayOrder) || 0
      }))
      .filter((item) => Boolean(item.label))
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .map(({ displayOrder: _displayOrder, ...rest }) => rest);

    const paymentMethods = (office?.paymentMethods ?? [])
      .filter((item) => item.isActive)
      .map((item) => ({
        label: String(item.label ?? '').trim(),
        displayOrder: Number(item.displayOrder) || 0
      }))
      .filter((item) => Boolean(item.label))
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .map((item) => item.label);

    this.consultationBillingServiceOptions.set(serviceOptions);
    this.consultationBillingPaymentMethodOptions.set(paymentMethods);
    this.applyConsultationBillingDefaults();
  }

  private async loadConsultationOfficePatientLetterTemplates(contextOfficeId: number | null): Promise<void> {
    try {
      const offices = await this.api.getOffices();
      const requestedOfficeId = Number.isInteger(contextOfficeId) && Number(contextOfficeId) > 0
        ? Number(contextOfficeId)
        : null;
      const office = requestedOfficeId === null
        ? null
        : (offices.find((item) => item.id === requestedOfficeId) ?? null);

      const patientTemplates = (office?.patientLetterTemplates ?? [])
        .map((item) => ({
          kind: 'patient-template' as const,
          title: String(item?.title ?? '').trim(),
          content: String(item?.content ?? '').trim()
        }))
        .filter((item) => Boolean(item.title) || Boolean(item.content));

      const paymentReminderTemplate: OfficePatientLetterTemplate = {
        kind: 'payment-reminder',
        title: String(office?.paymentReminderLetterTemplate?.title ?? '').trim() || DEFAULT_PAYMENT_REMINDER_LETTER_TITLE,
        content: String(office?.paymentReminderLetterTemplate?.content ?? '').trim() || DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT
      };

      const templates = [paymentReminderTemplate, ...patientTemplates];

      this.consultationOfficePatientLetterTemplates.set(templates);
    } catch {
      this.consultationOfficePatientLetterTemplates.set([]);
    }
  }

  private applyConsultationBillingDefaults(): void {
    const services = this.consultationBillingServiceOptions();
    const paymentMethods = this.consultationBillingPaymentMethodOptions();
    const currentServiceLabel = String(this.consultationBillingForm.controls.serviceLabel.value ?? '').trim();
    const currentPaymentMethod = String(this.consultationBillingForm.controls.paymentMethod.value ?? '').trim();

    const selectedService = services.find((item) => item.label === currentServiceLabel) ?? services[0] ?? null;
    if (selectedService) {
      this.consultationBillingForm.patchValue({
        serviceLabel: selectedService.label,
        amountHt: selectedService.amountHt,
        tvaRate: selectedService.tvaRate
      });
    }

    const resolvedPayment = paymentMethods.includes(currentPaymentMethod)
      ? currentPaymentMethod
      : PAYMENT_PENDING_LABEL;
    this.consultationBillingForm.controls.paymentMethod.setValue(resolvedPayment);
  }

  private async hydrateBillableConsultationsBillingStates(): Promise<void> {
    const billableConsultations = this.consultationRecords().filter((consultation) => {
      const billingInvoiceId = Number(consultation.billingInvoiceId);
      return Number.isInteger(billingInvoiceId) && billingInvoiceId > 0;
    });

    await Promise.all(billableConsultations.map((consultation) => this.hydrateConsultationBillingState(consultation)));
  }

  private resolvePatientLetterTemplate(template: OfficePatientLetterTemplate): { subject: string; content: string } {
    const currentPatient = this.patient();
    if (!currentPatient) {
      return {
        subject: template.title,
        content: template.content
      };
    }

    const activeConsultation = this.activeConsultation();
    const practitionerRaw = String(activeConsultation?.practitioner ?? this.consultationEditForm.controls.practitioner.value ?? '').trim();
    const practitionerParts = practitionerRaw.split(/\s+/).filter(Boolean);
    const practitionerLastName = practitionerParts.length > 0 ? practitionerParts[practitionerParts.length - 1] : '';
    const practitionerFirstName = practitionerParts.length > 1 ? practitionerParts.slice(0, -1).join(' ') : '';

    const unpaidConsultations = this.getUnpaidConsultations();
    const unpaidCount = unpaidConsultations.length;
    const unpaidTotal = unpaidConsultations.reduce((sum, item) => sum + item.remainingAmount, 0);
    const unpaidCurrency = unpaidConsultations[0]?.currency || 'EUR';
    const unpaidDateLabel = unpaidCount === 1
      ? this.formatShortDate(unpaidConsultations[0].startedAt)
      : (unpaidCount > 1 ? `${unpaidCount} consultations impayées` : '-');
    const unpaidDetails = unpaidCount === 0
      ? 'Aucune consultation impayée.'
      : unpaidConsultations
        .map((item) => `${this.formatShortDate(item.startedAt)} - ${this.formatAmountFr(item.remainingAmount)} ${item.currency}${item.title ? ` (${item.title})` : ''}`)
        .join('\n');

    const replacements: Record<string, string> = {
      '{$DATE}': this.formatShortDate(new Date().toISOString()),
      '{$CIVILITE}': this.getPatientCivilite(currentPatient.sex),
      '{$NOM}': String(currentPatient.lastName ?? '').trim(),
      '{$PRENOM}': String(currentPatient.firstName ?? '').trim(),
      '{$AGE}': currentPatient.age === null ? '' : String(currentPatient.age),
      '{$DATE_NAISSANCE}': currentPatient.birthDate ? this.formatShortDate(currentPatient.birthDate) : '',
      '{$DATE_DERNIERE_CONSULTATION}': currentPatient.lastVisit ? this.formatShortDate(currentPatient.lastVisit) : '',
      '{$NOMPRATICIEN}': practitionerLastName,
      '{$PRENOMPRATICIEN}': practitionerFirstName,
      '{$DATECONSULTATION}': unpaidDateLabel,
      '{$MONTANTCONSULTATION}': this.formatAmountFr(unpaidTotal),
      '{$DEVISE}': unpaidCurrency,
      '{$CONSULTATIONS_IMPAYEES}': unpaidDetails,
      '{$NB_CONSULTATIONS_IMPAYEES}': String(unpaidCount),
      '{$MONTANTTOTALIMPAYE}': this.formatAmountFr(unpaidTotal),
      '{$MOTIFSCONSULTATION}': unpaidConsultations.map((item) => item.title).filter(Boolean).join(', '),
      '{$TESTCONSULTATION}': '',
      '{$SCHEMADYSFONCTIONNEL}': '',
      '{$TRAITEMENTCONSULTATION}': '',
      '{$REMARQUECONSULTATION}': ''
    };

    return {
      subject: this.replaceLetterVariables(template.title, replacements),
      content: this.replaceLetterVariables(template.content, replacements)
    };
  }

  private getUnpaidConsultations(): Array<{ consultationId: number; startedAt: string; title: string; remainingAmount: number; currency: string }> {
    const consultationsById = new Map(this.consultationRecords().map((item) => [item.id, item]));
    const states = this.consultationBillingStates();

    return Object.values(states)
      .filter((state) => {
        const remainingAmount = Number((state.totalAmount - this.getConsultationBillingPaidAmount(state)).toFixed(2));
        return state.paymentStatus !== 'paid' && remainingAmount > 0;
      })
      .map((state) => {
        const consultation = consultationsById.get(state.consultationId);
        const remainingAmount = Number((state.totalAmount - this.getConsultationBillingPaidAmount(state)).toFixed(2));
        return {
          consultationId: state.consultationId,
          startedAt: consultation?.startedAt || state.issuedAt,
          title: String(consultation?.title ?? '').trim(),
          remainingAmount,
          currency: state.currency || 'EUR'
        };
      })
      .sort((left, right) => new Date(left.startedAt).getTime() - new Date(right.startedAt).getTime());
  }

  private replaceLetterVariables(templateText: string, replacements: Record<string, string>): string {
    let resolved = String(templateText ?? '');
    for (const [token, value] of Object.entries(replacements)) {
      resolved = resolved.split(token).join(value);
    }
    return resolved;
  }

  private getPatientCivilite(sex: PatientDetail['sex']): string {
    if (sex === 'Femme') {
      return 'Madame';
    }
    if (sex === 'Homme') {
      return 'Monsieur';
    }
    return 'Madame, Monsieur';
  }

  private formatAmountFr(amount: number): string {
    const normalized = Number.isFinite(amount) ? amount : 0;
    return this.amountFormatter.format(normalized);
  }

  private hydrateConsultationReasonsFromRecord(reasonItems: ConsultationReasonItem[]): void {
    const next: Record<string, ConsultationReasonSelection> = {};
    for (const item of reasonItems ?? []) {
      const label = String(item?.label ?? '').trim();
      if (!label) {
        continue;
      }

      next[label] = {
        checked: true,
        value: String(item?.value ?? ''),
        important: Boolean(item?.important)
      };
    }

    this.consultationReasonSelections.set(next);
  }

  private fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const marker = 'base64,';
        const markerIndex = result.indexOf(marker);
        resolve(markerIndex >= 0 ? result.slice(markerIndex + marker.length) : result);
      };
      reader.onerror = () => reject(new Error('File read failed'));
      reader.readAsDataURL(file);
    });
  }

  private hasConsultationChanges(active: ConsultationRecord): boolean {
    const current = this.buildConsultationUpdatePayload(active);
    const baseline: ConsultationUpdatePayload = {
      startedAt: active.startedAt,
      practitioner: active.practitioner,
      title: active.title,
      important: active.important,
      heightCm: active.heightCm,
      weightKg: active.weightKg,
      evaBefore: active.evaBefore,
      evaAfter: active.evaAfter,
      profile: active.profile,
      reasonItems: active.reasonItems,
      motifMainHtml: active.motifMainHtml,
      testsHtml: active.testsHtml,
      schemaHtml: active.schemaHtml,
      treatmentsHtml: active.treatmentsHtml,
      remarksHtml: active.remarksHtml
    };

    return JSON.stringify(current) !== JSON.stringify(baseline);
  }

  private buildConsultationUpdatePayload(active: ConsultationRecord): ConsultationUpdatePayload {
    const raw = this.consultationEditForm.getRawValue();
    return {
      startedAt: this.fromDateTimeLocalValue(raw.startedAtLocal) ?? active.startedAt,
      practitioner: raw.practitioner,
      title: raw.title,
      important: raw.important,
      heightCm: this.parseNullableNumber(raw.heightCm),
      weightKg: this.parseNullableNumber(raw.weightKg),
      evaBefore: Number(raw.evaBefore) || 0,
      evaAfter: Number(raw.evaAfter) || 0,
      profile: raw.profile,
      reasonItems: this.consultationSelectedReasonItems(),
      motifMainHtml: this.consultationMotifMainHtml(),
      testsHtml: this.consultationTestsHtml(),
      schemaHtml: this.consultationSchemaHtml(),
      treatmentsHtml: this.consultationTreatmentsHtml(),
      remarksHtml: this.consultationRemarksHtml()
    };
  }

  private startConsultationAutosave(): void {
    this.stopConsultationAutosave();
    this.consultationAutosaveNowTick.set(Date.now());

    const intervalMs = this.getConsultationAutosaveIntervalMs();
    if (intervalMs === null) {
      this.consultationAutosaveState.set('disabled');
      return;
    }

    this.consultationAutosaveState.set('idle');
    this.consultationAutosaveStatusTimer = setInterval(() => {
      this.consultationAutosaveNowTick.set(Date.now());
    }, 1000);

    this.consultationAutosaveTimer = setInterval(() => {
      if (this.consultationModalMode() === 'edit' && !this.activeConsultation()) {
        return;
      }
      void this.saveConsultation({ closeOnSuccess: false, isAutoSave: true });
    }, intervalMs);
  }

  private startPatientAutosave(): void {
    this.stopPatientAutosave();
    if (!this.canEditPatient()) {
      return;
    }
    const intervalMs = this.getAutoSaveIntervalMs();
    if (intervalMs === null) {
      return;
    }

    this.patientAutosaveTimer = setInterval(() => {
      void this.saveEdit({ isAutoSave: true });
    }, intervalMs);
  }

  private stopPatientAutosave(): void {
    if (this.patientAutosaveTimer !== null) {
      clearInterval(this.patientAutosaveTimer);
      this.patientAutosaveTimer = null;
    }
  }

  private stopConsultationAutosave(): void {
    if (this.consultationAutosaveTimer !== null) {
      clearInterval(this.consultationAutosaveTimer);
      this.consultationAutosaveTimer = null;
    }

    if (this.consultationAutosaveStatusTimer !== null) {
      clearInterval(this.consultationAutosaveStatusTimer);
      this.consultationAutosaveStatusTimer = null;
    }
  }

  private getConsultationAutosaveIntervalMs(): number | null {
    return this.getAutoSaveIntervalMs();
  }

  private getAutoSaveIntervalMs(): number | null {
    const frequency = this.preferences()?.patientAutoSaveFrequency ?? 'Jamais';
    if (frequency === 'Toutes les 2 minutes') {
      return 2 * 60 * 1000;
    }
    if (frequency === 'Toutes les 5 minutes') {
      return 5 * 60 * 1000;
    }
    if (frequency === 'Toutes les 10 minutes') {
      return 10 * 60 * 1000;
    }
    return null;
  }

  private buildPatientUpdatePayload(): ReturnType<typeof this.editForm.getRawValue> {
    const { relatedPeople, ...rest } = this.editForm.getRawValue();
    return {
      ...rest,
      relatedPeople: this.editForm.controls.relatedPeople.value
    };
  }

  private applyPatientSnapshot(payload: ReturnType<typeof this.editForm.getRawValue>): void {
    this.patient.update((current) => {
      if (!current) {
        return current;
      }

      const fullName = [payload.firstName, payload.lastName].map((item) => item.trim()).filter(Boolean).join(' ');
      const phone = String(payload.mobilePhone ?? '').trim() || String(payload.landlinePhone ?? '').trim();

      return {
        ...current,
        ...payload,
        fullName: fullName || current.fullName,
        phone
      };
    });
  }

  private showAutosaveToast(message: string, options?: { force?: boolean }): void {
    const now = Date.now();
    const force = options?.force === true;
    if (!force && now - this.autosaveToastLastShownAt < 15000) {
      return;
    }

    this.autosaveToastLastShownAt = now;
    this.autosaveToastMessage.set(message);
    this.autosaveToastVisible.set(true);

    this.clearAutosaveToastTimer();
    this.autosaveToastHideTimer = setTimeout(() => {
      this.autosaveToastVisible.set(false);
      this.autosaveToastHideTimer = null;
    }, 2600);
  }

  private clearAutosaveToastTimer(): void {
    if (this.autosaveToastHideTimer !== null) {
      clearTimeout(this.autosaveToastHideTimer);
      this.autosaveToastHideTimer = null;
    }
  }

  private interpolateColor(startHex: string, endHex: string, ratio: number): string {
    const clampedRatio = Math.max(0, Math.min(1, ratio));
    const start = this.hexToRgb(startHex);
    const end = this.hexToRgb(endHex);

    const red = Math.round(start.red + (end.red - start.red) * clampedRatio);
    const green = Math.round(start.green + (end.green - start.green) * clampedRatio);
    const blue = Math.round(start.blue + (end.blue - start.blue) * clampedRatio);

    return `rgb(${red}, ${green}, ${blue})`;
  }

  private hexToRgb(hex: string): { red: number; green: number; blue: number } {
    const normalized = hex.replace('#', '');
    const chunkSize = normalized.length === 3 ? 1 : 2;
    const parts = normalized.length === 3
      ? normalized.split('').map((part) => part + part)
      : normalized.match(/.{1,2}/g) ?? ['00', '00', '00'];

    const [redHex, greenHex, blueHex] = parts;
    return {
      red: parseInt(redHex.slice(0, chunkSize === 1 ? 2 : redHex.length), 16) || 0,
      green: parseInt(greenHex.slice(0, chunkSize === 1 ? 2 : greenHex.length), 16) || 0,
      blue: parseInt(blueHex.slice(0, chunkSize === 1 ? 2 : blueHex.length), 16) || 0
    };
  }

  private toDateTimeLocalValue(iso: string): string {
    const date = new Date(iso);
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

  private toDateInputValue(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
      return '';
    }

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private fromDateInputValue(value: string): string | null {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) {
      return null;
    }

    const parsed = new Date(`${trimmed}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  private buildPatientLetterPdfBlob(office: Office | null, profile: MyUserProfile | null): Blob {
    const raw = this.patientLetterComposeForm.getRawValue();
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
    const margin = 14;
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const contentWidth = pageWidth - (margin * 2);

    const dateIso = this.fromDateInputValue(String(raw.date ?? '').trim()) ?? new Date().toISOString();
    const subject = this.normalizeMultilineText(String(raw.subject ?? '').trim() || 'Courrier patient');
    const recipient = this.normalizeMultilineText(String(raw.recipient ?? '').trim());
    const content = this.normalizeMultilineText(String(raw.content ?? '').trim());

    const patientLine = this.patient()
      ? this.normalizeMultilineText(`Concernant le patient : ${String(this.patient()?.fullName ?? '').trim()}`)
      : recipient.split('\n')[0] || '';

    let y = this.pdfBuilder.writeUnifiedHeader(pdf, {
      office,
      profile,
      officeFallbackName: this.consultationOfficeName()
    });

    y += 20;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(11);
    pdf.text(`Date : ${this.formatShortDate(dateIso)}`, margin + 2, y);
    y += 8;
    if (patientLine) {
      pdf.text(patientLine, margin + 2, y);
      y += 10;
    }

    pdf.setFont('helvetica', 'bold');
    pdf.text(subject, margin + 2, y);
    y += 8;

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(10.8);
    const wrappedContent = pdf.splitTextToSize(content, contentWidth - 4) as string[];
    pdf.text(wrappedContent, margin + 2, y);

    const contentEndY = y + (wrappedContent.length * 5);
    const signatureWidth = 58;
    const signatureHeight = 24;
    const signatureX = pageWidth - margin - signatureWidth;
    const minSignatureY = contentEndY + 10;
    let signatureY = Math.max(minSignatureY, pageHeight - 62);

    if (signatureY + signatureHeight + 14 > pageHeight) {
      pdf.addPage();
      signatureY = pageHeight - 62;
    }

    const signatureRaw = String(profile?.signatureText ?? '').trim();
    const isSignatureImage = /^data:image\//i.test(signatureRaw);
    if (isSignatureImage) {
      try {
        const format = signatureRaw.startsWith('data:image/png') ? 'PNG' : 'JPEG';
        pdf.addImage(signatureRaw, format, signatureX, signatureY, signatureWidth, signatureHeight);
      } catch {
        pdf.setFont('helvetica', 'italic');
        pdf.setFontSize(10);
        pdf.text('Signature', signatureX + signatureWidth, signatureY + 8, { align: 'right' });
      }
    } else if (signatureRaw) {
      pdf.setFont('helvetica', 'italic');
      pdf.setFontSize(10);
      const signatureLines = pdf.splitTextToSize(signatureRaw, signatureWidth) as string[];
      pdf.text(signatureLines, signatureX + signatureWidth, signatureY + 8, { align: 'right' });
    }

    const footerRaw = this.normalizeMultilineText(String(profile?.letterFooter ?? '').trim());
    if (footerRaw) {
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(8);
      const footerLines = pdf.splitTextToSize(footerRaw, signatureWidth) as string[];
      pdf.text(footerLines, signatureX + signatureWidth, signatureY + signatureHeight + 5, { align: 'right' });
    }

    this.pdfBuilder.writeUnifiedFooter(pdf, { margin, pageWidth, pageHeight, profile, office });

    return pdf.output('blob');
  }

  private buildPatientLetterRecipient(patient: PatientDetail): string {
    const lastName = String(patient.lastName ?? '').trim().toUpperCase();
    const firstName = String(patient.firstName ?? '').trim();
    const nameLine = `${lastName} ${firstName}`.trim() || String(patient.fullName ?? '').trim();
    const address1 = String(patient.address1 ?? '').trim();
    const address2 = String(patient.address2 ?? '').trim();
    const postalCode = String(patient.postalCode ?? '').trim();
    const city = String(patient.city ?? '').trim();
    const cityLine = [postalCode, city].filter(Boolean).join(' ').trim();
    const country = String(patient.country ?? '').trim();

    return [nameLine, address1, address2, cityLine, country].filter(Boolean).join('\n');
  }

  private fromDateTimeLocalValue(value: string): string | null {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) {
      return null;
    }

    const date = new Date(trimmed);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  private getConsultationEditorElement(section: ConsultationEditorSection): HTMLDivElement | null {
    if (section === 'motifMainHtml') return this.consultationMotifMainEditorRef()?.nativeElement ?? null;
    if (section === 'testsHtml') return this.consultationTestsEditorRef()?.nativeElement ?? null;
    if (section === 'schemaHtml') return null;
    if (section === 'treatmentsHtml') return this.consultationTreatmentsEditorRef()?.nativeElement ?? null;
    return this.consultationRemarksEditorRef()?.nativeElement ?? null;
  }

  private hydrateConsultationEditorsFromState(): void {
    this.setConsultationEditorContent('motifMainHtml', this.consultationMotifMainHtml());
    this.setConsultationEditorContent('testsHtml', this.consultationTestsHtml());
    this.setConsultationEditorContent('schemaHtml', this.consultationSchemaHtml());
    this.setConsultationEditorContent('treatmentsHtml', this.consultationTreatmentsHtml());
    this.setConsultationEditorContent('remarksHtml', this.consultationRemarksHtml());
  }

  private setConsultationEditorContent(section: ConsultationEditorSection, html: string): void {
    const element = this.getConsultationEditorElement(section);
    if (element) {
      element.innerHTML = this.htmlSanitizer.sanitize(html || '');
    }
  }

  private canOpenInBrowser(mimeType: string): boolean {
    const normalized = String(mimeType ?? '').toLowerCase();
    return normalized.startsWith('image/') || normalized === 'application/pdf' || normalized.startsWith('text/');
  }

  private base64ToBlob(contentBase64: string, mimeType: string): Blob {
    const binary = atob(contentBase64);
    const bytes = new Uint8Array(binary.length);

    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }

    return new Blob([bytes], { type: mimeType });
  }

  private resolveConsultationBillingOffice(offices: Office[]): Office | null {
    const contextOfficeId = this.consultationOfficeId();
    if (Number.isInteger(contextOfficeId) && Number(contextOfficeId) > 0) {
      const contextOffice = offices.find((item) => item.id === Number(contextOfficeId));
      if (contextOffice) {
        return contextOffice;
      }
    }

    return null;
  }

  private primeConsultationBillingStates(consultations: ConsultationRecord[]): void {
    const billableConsultations = consultations.filter((consultation) => {
      if (consultation.type === 'appointment') {
        return false;
      }

      const billingInvoiceId = Number(consultation.billingInvoiceId);
      return Number.isInteger(billingInvoiceId) && billingInvoiceId > 0;
    });

    for (const consultation of billableConsultations) {
      void this.hydrateConsultationBillingState(consultation);
    }
  }

  private async hydrateConsultationBillingState(consultation: ConsultationRecord): Promise<void> {
    const consultationId = Number(consultation.id);
    if (!Number.isInteger(consultationId) || consultationId <= 0) {
      return;
    }

    // If already hydrating, return the existing promise
    const existingPromise = this.hydrateConsultationBillingStatePromises.get(consultationId);
    if (existingPromise) {
      return existingPromise;
    }

    // Create and store the hydration promise
    const hydrationPromise = (async () => {
      const states = this.consultationBillingStates();
      const billingInvoiceId = Number(consultation.billingInvoiceId);
      const hasValidInvoiceId = Number.isInteger(billingInvoiceId) && billingInvoiceId > 0;

      if (states[consultationId]) {
        // Only skip re-fetch if the cached state already reflects the current invoice,
        // or if this consultation has no invoice at all.
        if (!hasValidInvoiceId || states[consultationId].billingInvoiceId === billingInvoiceId) {
          return;
        }
      }
      if (hasValidInvoiceId) {
        try {
          const invoice = await this.api.getBillingInvoice(billingInvoiceId);
          const invoiceDocumentRef = this.resolveConsultationInvoiceDocumentRef(consultationId, invoice.issuedAt);

          this.consultationBillingStates.update((items) => ({
            ...items,
            [consultationId]: this.mapInvoiceDetailToConsultationBillingState(
              consultationId,
              consultation.practitioner || '-',
              invoiceDocumentRef,
              invoice
            )
          }));
          this.persistConsultationBillingStates();
          this.consultationBillingChoice.set('bill');
          return;
        } catch {
          // Fall back to locally persisted billing state.
        }
      }

      const persisted = this.readPersistedConsultationBillingStates();
      const state = persisted[consultationId];
      if (!state) {
        return;
      }

      this.consultationBillingStates.update((items) => ({
        ...items,
        [consultationId]: state
      }));
      this.consultationBillingChoice.set('bill');
    })();

    this.hydrateConsultationBillingStatePromises.set(consultationId, hydrationPromise);
    try {
      await hydrationPromise;
    } finally {
      this.hydrateConsultationBillingStatePromises.delete(consultationId);
    }
  }

  private mapInvoiceDetailToConsultationBillingState(
    consultationId: number,
    practitionerName: string,
    invoiceDocumentRef: string,
    invoice: Awaited<ReturnType<ApiService['getBillingInvoice']>>
  ): ConsultationBillingState {
    return {
      consultationId,
      billingInvoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      totalAmount: Number((invoice.amountCents / 100).toFixed(2)),
      currency: invoice.payments[0]?.currency || 'EUR',
      issuedAt: invoice.issuedAt,
      internalComment: invoice.notes,
      practitionerName,
      invoiceDocumentRef,
      paymentStatus: this.computeConsultationPaymentStatus(
        Number((invoice.amountCents / 100).toFixed(2)),
        invoice.payments.map((entry) => ({
          id: `db-pay-${entry.id}`,
          amount: Number((entry.amountCents / 100).toFixed(2)),
          currency: entry.currency,
          method: entry.paymentMethod,
          bankName: String(entry.bankName ?? '').trim(),
          chequeNumber: String(entry.chequeNumber ?? '').trim(),
          comment: String(entry.notes ?? '').trim(),
          paidAt: entry.paidAt
        }))
      ),
      payments: invoice.payments.map((entry) => ({
        id: `db-pay-${entry.id}`,
        amount: Number((entry.amountCents / 100).toFixed(2)),
        currency: entry.currency,
        method: entry.paymentMethod,
        bankName: String(entry.bankName ?? '').trim(),
        chequeNumber: String(entry.chequeNumber ?? '').trim(),
        comment: String(entry.notes ?? '').trim(),
        paidAt: entry.paidAt
      }))
    };
  }

  private computeConsultationPaymentStatus(totalAmount: number, payments: ConsultationPaymentEntry[]): ConsultationPaymentStatus {
    const paidAmount = payments.reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0);
    const effectiveTotal = Math.max(0, Number(totalAmount) || 0);
    if (paidAmount <= 0) {
      return 'pending';
    }
    if (paidAmount >= effectiveTotal) {
      return 'paid';
    }
    return 'partial';
  }

  private parsePaymentAmount(rawAmount: unknown): number {
    const normalized = String(rawAmount ?? '')
      .replace(/\s+/g, '')
      .replace(',', '.');
    const parsed = Number(normalized);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return 0;
    }
    return Number(parsed.toFixed(2));
  }

  isConsultationPaymentMethodChequeSelected(): boolean {
    const method = String(this.consultationPaymentEditForm.controls.method.value ?? '').trim();
    return this.isChequePaymentMethod(method);
  }

  isConsultationChequePaymentMethod(method: string): boolean {
    return this.isChequePaymentMethod(method);
  }

  private isChequePaymentMethod(method: string): boolean {
    const normalized = String(method ?? '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    return normalized.includes('cheque') || normalized.includes('chq') || normalized.includes('check');
  }

  private resolveConsultationInvoiceDocumentRef(consultationId: number, issuedAtIso: string): string {
    const docs = this.patientDocuments()
      .filter((item) => Number(item.consultationId) === consultationId && String(item.mimeType ?? '').toLowerCase() === 'application/pdf');

    if (docs.length === 0) {
      return '';
    }

    // Prefer documents explicitly typed as invoices.
    const typedInvoiceDocs = docs.filter((item) => item.documentType === 'invoice');

    // Fall back to heuristic title/filename matching for older documents without a documentType.
    const invoiceDocs = typedInvoiceDocs.length > 0
      ? typedInvoiceDocs
      : docs.filter((item) => {
          const title = String(item.title ?? '').toLowerCase();
          const fileName = String(item.fileName ?? '').toLowerCase();
          return title.includes('facture') || fileName.includes('facture');
        });

    const candidates = invoiceDocs.length > 0 ? invoiceDocs : docs;
    const issuedAtMs = new Date(issuedAtIso).getTime();
    const safeIssuedAtMs = Number.isFinite(issuedAtMs) ? issuedAtMs : null;

    if (safeIssuedAtMs == null) {
      return String(candidates[0]?.documentRef ?? '').trim();
    }

    const best = [...candidates].sort((left, right) => {
      const leftMs = new Date(left.createdAt).getTime();
      const rightMs = new Date(right.createdAt).getTime();
      const leftDelta = Math.abs((Number.isFinite(leftMs) ? leftMs : safeIssuedAtMs) - safeIssuedAtMs);
      const rightDelta = Math.abs((Number.isFinite(rightMs) ? rightMs : safeIssuedAtMs) - safeIssuedAtMs);
      return leftDelta - rightDelta;
    })[0];

    return String(best?.documentRef ?? '').trim();
  }

  private upsertConsultationBillingState(state: ConsultationBillingState): void {
    this.consultationBillingStates.update((items) => ({
      ...items,
      [state.consultationId]: state
    }));
    this.persistConsultationBillingStates();
    this.consultationBillingChoice.set('bill');
  }

  private readPersistedConsultationBillingStates(): Record<number, ConsultationBillingState> {
    const patientId = this.patient()?.id;
    if (!patientId || typeof window === 'undefined') {
      return {};
    }

    try {
      const raw = window.localStorage.getItem(`${CONSULTATION_BILLING_STORAGE_KEY}:${patientId}`);
      if (!raw) {
        return {};
      }

      const parsed = JSON.parse(raw) as Record<string, ConsultationBillingState>;
      const normalized: Record<number, ConsultationBillingState> = {};
      for (const [key, value] of Object.entries(parsed ?? {})) {
        const consultationId = Number(key);
        if (!Number.isInteger(consultationId) || consultationId <= 0 || !value) {
          continue;
        }

        normalized[consultationId] = value;
      }

      return normalized;
    } catch {
      return {};
    }
  }

  private persistConsultationBillingStates(): void {
    const patientId = this.patient()?.id;
    if (!patientId || typeof window === 'undefined') {
      return;
    }

    try {
      const states = this.consultationBillingStates();
      window.localStorage.setItem(`${CONSULTATION_BILLING_STORAGE_KEY}:${patientId}`, JSON.stringify(states));
    } catch {
      // Ignore localStorage failures.
    }
  }

  private blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const marker = 'base64,';
        const markerIndex = result.indexOf(marker);
        resolve(markerIndex >= 0 ? result.slice(markerIndex + marker.length) : result);
      };
      reader.onerror = () => reject(new Error('Blob read failed'));
      reader.readAsDataURL(blob);
    });
  }

  private populateConsultationBillingForm(): void {
    const patient = this.patient();
    const activeSex = this.editSexValue();
    this.consultationBillingForm.patchValue({
      sex: activeSex,
      lastName: this.editForm.controls.lastName.value,
      firstName: this.editForm.controls.firstName.value,
      mobilePhone: this.editForm.controls.mobilePhone.value,
      email: this.editForm.controls.email.value,
      birthDate: this.editForm.controls.birthDate.value,
      address1: this.editForm.controls.address1.value,
      address2: this.editForm.controls.address2.value,
      postalCode: this.editForm.controls.postalCode.value,
      city: this.editForm.controls.city.value,
      country: this.editForm.controls.country.value || 'France',
      socialSecurityNumber: this.editForm.controls.socialSecurityNumber.value,
      insurance: this.editForm.controls.insuranceNumber.value,
      documentName: 'Facture acquittee',
      internalComment: '',
      paymentMethod: PAYMENT_PENDING_LABEL,
      amountHt: this.consultationBillingForm.controls.amountHt.value || 55,
      quantity: this.consultationBillingForm.controls.quantity.value || 1,
      tvaRate: this.consultationBillingForm.controls.tvaRate.value || 0
    });

    if (patient?.firstName || patient?.lastName) {
      this.consultationBillingForm.controls.lastName.setValue(patient?.lastName ?? this.consultationBillingForm.controls.lastName.value);
      this.consultationBillingForm.controls.firstName.setValue(patient?.firstName ?? this.consultationBillingForm.controls.firstName.value);
    }

    this.applyConsultationBillingDefaults();
  }

  private schemaToPlainText(value: string): string {
    if (!value || !value.trim()) return '';
    if (value.startsWith('{')) return '[Schéma dessiné]';
    return this.htmlToPlainText(value);
  }

  private htmlToPlainText(html: string): string {
    const withBreaks = String(html ?? '')
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\s*\/p\s*>/gi, '\n\n')
      .replace(/<\s*li\s*>/gi, '- ')
      .replace(/<\s*\/li\s*>/gi, '\n');

    const container = globalThis.document.createElement('div');
    container.innerHTML = this.htmlSanitizer.sanitize(withBreaks);
    return this.normalizeMultilineText(container.textContent ?? '');
  }

  private normalizeMultilineText(value: string): string {
    return String(value ?? '')
      .replace(/\r\n/g, '\n')
      .replace(/[\t\f\v ]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  private toFileSlug(value: string): string {
    return String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

}