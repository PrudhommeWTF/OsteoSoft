import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  HostListener,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { DateBound } from '../../shared/date-picker/date-picker.component';

import { AntecedentPrecision, NewAntecedent } from '../../core/antecedents';
import { AntecedentGroupsService } from '../../core/antecedent-groups.service';
import { ApiService } from '../../core/api.service';
import {
  ConsultationContextPayload,
  ConsultationRecord,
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
  UpdatePatientPayload,
  UserAgendaPreferences
} from '../../core/api.types';
import { AuthService } from '../../core/auth.service';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { HtmlSanitizerService } from '../../core/html-sanitizer.service';
import { apiErrorMessage } from '../../core/system-update.service';
import { TopbarService } from '../../core/topbar.service';
import { BsTooltipDirective } from '../../core/bs-tooltip.directive';
import { PdfBuilderService, PAYMENT_PENDING_LABEL } from '../../core/pdf-builder.service';
import { bodyChartReport } from '../body-chart/body-chart';
import { AntecedentChecklistComponent } from '../../shared/antecedent-checklist/antecedent-checklist.component';
import { DatePickerComponent } from '../../shared/date-picker/date-picker.component';
import { PatientEmailService } from '../../core/patient-email.service';
import { patientInitials } from '../../core/patient-name';
import { canOpenInBrowser } from '../../core/document-open';
import { RelatedPatient, RelatedPatientLink, relatedPatientLinks, relatedPatientsOf, unlinkedRelatedText } from '../../core/related-people';

declare const bootstrap: any;

type ConsultationModalMode = 'edit' | 'create';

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

type PatientTab = 'consultations' | 'antecedents' | 'corps' | 'facturation';

// Valeurs du paramètre d'URL ?onglet= (l'onglet Consultations est celui par défaut, sans paramètre).
const PATIENT_TAB_TO_PARAM: Record<PatientTab, string> = {
  consultations: 'consultations',
  antecedents: 'antecedents',
  corps: 'suivi',
  facturation: 'facturation'
};
const PATIENT_TAB_FROM_PARAM: Record<string, PatientTab | undefined> = {
  consultations: 'consultations',
  antecedents: 'antecedents',
  suivi: 'corps',
  facturation: 'facturation'
};

/** Informations modifiables sur place, une à la fois : libellés du crayon et du bouton d'ajout, champs envoyés. */
const INLINE_GROUPS = {
  identity: { edit: 'Modifier l’identité', add: 'Identité', keys: ['sex', 'lastName', 'firstName', 'birthDate'] },
  mobilePhone: { edit: 'Modifier le téléphone portable', add: 'Portable', keys: ['mobilePhone'] },
  landlinePhone: { edit: 'Modifier le téléphone fixe', add: 'Fixe', keys: ['landlinePhone'] },
  email: { edit: 'Modifier l’adresse e-mail', add: 'E-mail', keys: ['email'] },
  address: { edit: 'Modifier l’adresse', add: 'Adresse', keys: ['address1', 'address2', 'postalCode', 'city', 'country'] },
  related: { edit: 'Modifier les liens de parenté', add: 'Proche', keys: ['relatedPeople', 'relatedPatientLinks'] },
  generalRemarks: { edit: 'Modifier les remarques générales', add: 'Remarques', keys: ['generalRemarks'] },
  occupationOrSchool: { edit: 'Modifier la profession ou la scolarité', add: 'Travail', keys: ['occupationOrSchool'] },
  hobbies: { edit: 'Modifier les loisirs et l’activité physique', add: 'Sport', keys: ['hobbies'] },
  primaryDoctor: { edit: 'Modifier le médecin traitant', add: 'Médecin traitant', keys: ['primaryDoctor'] },
  antecedentRemarks: { edit: 'Modifier les remarques sur les antécédents', add: 'Remarques sur les antécédents', keys: ['antecedentRemarks'] }
} as const;
type InlineGroup = keyof typeof INLINE_GROUPS;

@Component({
  selector: 'app-patient-detail-page',
  imports: [NgTemplateOutlet, RouterLink, ReactiveFormsModule, BsTooltipDirective, DatePickerComponent, DialogFocusDirective, AntecedentChecklistComponent],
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
  readonly showAuditModal = signal(false);
  readonly showDoctorModal = signal(false);
  readonly isLoadingAuditLogs = signal(false);
  readonly auditLoadError = signal('');
  readonly auditLogs = signal<PatientAuditLog[]>([]);
  readonly consultationModalMode = signal<ConsultationModalMode>('edit');
  readonly isGeneratingConsultationPdf = signal(false);
  readonly consultationPdfError = signal('');
  readonly consultationOfficeId = signal<number | null>(null);
  readonly consultationOfficeName = signal<string | null>(null);
  readonly practitioners = signal<Practitioner[]>([]);
  readonly consultationOfficeProfiles = signal<OfficeConsultationProfile[]>([]);
  readonly isLoadingConsultationContext = signal(false);
  private loadConsultationContextPromise: Promise<void> | null = null;
  private hydrateConsultationBillingStatePromises: Map<number, Promise<void>> = new Map();
  readonly consultationBillingChoice = signal<'bill' | 'free' | null>(null);
  readonly consultationBillingServiceOptions = signal<Array<{ label: string; amountHt: number; tvaRate: number }>>([]);
  readonly consultationBillingPaymentMethodOptions = signal<string[]>([]);
  readonly consultationBillingStates = signal<Record<number, ConsultationBillingState>>({});
  readonly autosaveToastVisible = signal(false);
  readonly autosaveToastMessage = signal('');

  readonly activePatientTab = signal<PatientTab>('consultations');
  readonly isEditPanelOpen = signal(false);
  /** Information en cours de modification sur place. */
  readonly inlineEdit = signal<InlineGroup | null>(null);
  readonly inlineError = signal('');
  readonly isSavingInline = signal(false);
  private patientAutosave: Promise<void> | null = null;
  readonly expandedGroups = signal<Record<string, boolean>>({});
  readonly expandedConsultationIds = signal<Set<number>>(new Set());

  readonly showRelatedPicker = signal(false);
  readonly relatedSearch = signal('');
  readonly relatedSearchResults = signal<Patient[]>([]);
  readonly selectedRelatedPatients = signal<RelatedPatient[]>([]);
  /** Proches affichés sur la fiche (hors modification). */
  readonly viewRelatedPatients = computed(() => {
    const patient = this.patient();
    return patient ? relatedPatientsOf(patient) : [];
  });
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
  /** Fenêtre d'ajout : antécédents à cocher par groupe. */
  readonly isAntecedentChecklistOpen = signal(false);
  readonly antecedentGroups = inject(AntecedentGroupsService);
  /** Fenêtre de modification d'un antécédent. */
  readonly isAntecedentModalOpen = signal(false);
  readonly antecedentError = signal('');
  readonly isSavingAntecedents = signal(false);
  /** Échec d'une suppression, affiché au-dessus de la liste (la fenêtre d'ajout a son propre message). */
  readonly antecedentListError = signal('');
  private antecedentSave: Promise<string> | null = null;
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
    antecedentRemarks: ['', Validators.maxLength(5000)],
    relatedPeople: ['', Validators.maxLength(1000)],
    relatedPatientLinks: [[] as RelatedPatientLink[]],
    medicalHistory: ['', Validators.maxLength(200_000)],
    isDeceased: [false]
  });

  /** ISO date (yyyy-mm-dd) derived from the edit form birth date control */
  private readonly birthDateIso = toSignal(
    this.editForm.controls.birthDate.valueChanges,
    { initialValue: this.editForm.controls.birthDate.value ?? '' }
  );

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

  /** Un courrier s'écrit depuis une consultation : la plus récente, dont il reprend les textes. */
  readonly letterConsultationId = computed(() => this.consultations()
    .filter((item) => item.type === 'consultation')
    .reduce<ConsultationRecord | null>((latest, item) => (!latest || Date.parse(item.startedAt) > Date.parse(latest.startedAt) ? item : latest), null)?.id ?? null);
  readonly canReadDirectory = computed(() => this.authService.hasPermission('read-directory'));
  readonly canEditPatient = computed(() => this.authService.hasPermission('create-patient-record'));
  readonly canEditInline = computed(() => this.canEditPatient() && !this.isEditPanelOpen());
  readonly inlineLabel = computed(() => {
    const group = this.inlineEdit();
    return group ? INLINE_GROUPS[group].edit : null;
  });
  /** Coordonnées absentes de la fiche, proposées à l'ajout. */
  readonly missingContactGroups = computed((): InlineGroup[] => {
    const patient = this.patient();
    if (!patient) return [];
    const missing: Array<[InlineGroup, boolean]> = [
      ['mobilePhone', !patient.mobilePhone],
      ['landlinePhone', !patient.landlinePhone],
      ['email', !patient.email],
      ['address', !this.fullAddress()],
      ['related', this.viewRelatedPatients().length === 0],
      ['generalRemarks', !patient.generalRemarks]
    ];
    return missing.filter(([group, isMissing]) => isMissing && group !== this.inlineEdit()).map(([group]) => group);
  });
  readonly missingHabitusGroups = computed(() => (['occupationOrSchool', 'hobbies'] as const)
    .filter((group) => !this.patient()?.[group] && group !== this.inlineEdit()));
  /** Numéro principal ; « Non renseigne » est la valeur enregistrée quand il n'y en a pas. */
  readonly mainPhone = computed(() => {
    const phone = this.patient()?.phone ?? '';
    return phone === 'Non renseigne' ? '' : phone;
  });
  readonly canCreateConsultation = computed(() => this.authService.hasPermission('create-consultation'));
  readonly canCreateAppointment = computed(() => this.authService.hasPermission('create-appointment') && this.authService.hasPermission('read-agenda'));
  /** Vrai quand on arrive juste après la création de la fiche (bandeau « et maintenant ? »). */
  readonly isJustCreated = signal(false);

  readonly sexIcon = computed(() => {
    const sex = this.patient()?.sex;
    if (sex === 'Femme') return 'fa-solid fa-venus';
    if (sex === 'Homme') return 'fa-solid fa-mars';
    return 'fa-solid fa-genderless';
  });

  readonly sexColorClass = computed(() => this.sexColor(this.patient()?.sex));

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

  readonly importantAntecedents = computed(() => this.antecedents().filter((item) => item.important));

  /** Frise des antécédents : une étape par année, de la plus récente à la plus ancienne, puis ceux sans date (année vide). */
  readonly antecedentYears = computed(() => {
    const byYear = new Map<string, AntecedentTimelineItem[]>();
    for (const item of this.antecedents()) {
      const year = /\b\d{4}\b/.exec(item.dateDisplay)?.[0] ?? '';
      byYear.set(year, [...(byYear.get(year) ?? []), item]);
    }
    return [...byYear]
      .map(([year, items]) => ({ year, items }))
      .sort((left, right) => Number(right.year) - Number(left.year));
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
    const threshold = Math.max(0, preferences?.groupConsultationsByYearFrom ?? 3);
    const currentYear = new Date().getFullYear();

    const sorted = [...this.consultationRecords()].sort((left, right) => {
      // Même heure : l'identifiant départage, pour un ordre stable dans les deux sens.
      const difference = new Date(left.startedAt).getTime() - new Date(right.startedAt).getTime() || left.id - right.id;
      return order === 'Chronologique' ? difference : -difference;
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

  readonly patientInitials = computed(() => patientInitials(this.patient()?.fullName ?? ''));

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

  /** Absences, retards et annulations : une ligne par sorte, rien pour celles qui sont à zéro. */
  readonly attendanceRows = computed(() => {
    const attendance = this.patient()?.attendance;
    if (!attendance) return [];
    return [
      { label: 'Absences sans excuse notée', icon: 'fa-solid fa-circle-xmark', dates: attendance.absent },
      { label: 'Absences excusées', icon: 'fa-solid fa-comment-dots', dates: attendance.excused },
      { label: 'Retards', icon: 'fa-solid fa-clock', dates: attendance.late }
    ].filter((row) => row.dates.length > 0)
      .map((row) => ({ ...row, count: row.dates.length, dates: row.dates.map((date) => this.formatShortDate(date)).join(', ') }));
  });

  readonly cancelledRows = computed(() => (this.patient()?.attendance.cancelled ?? []).map(({ startsAt, source, author }) => ({
    date: this.formatShortDate(startsAt),
    origin: source === 'doctolib' ? 'dans Doctolib'
      : source === 'osteosoft' ? `dans OsteoSoft${author ? `, par ${author}` : ''}`
        : 'provenance non enregistrée'
  })));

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
    void this.antecedentGroups.load();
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
    const order: PatientTab[] = ['consultations', 'antecedents', 'corps', 'facturation'];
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

  /** « Modifier la fiche » : ouvre le panneau, ou le referme en demandant avant de perdre une saisie. */
  toggleEditPanel(): void {
    if (this.isEditPanelOpen()) {
      if (this.confirmLeave()) this.closeEditPanel();
      return;
    }
    if (this.isInlineEditBusy()) return;
    this.inlineEdit.set(null);
    this.startEdit();
    this.isEditPanelOpen.set(true);
  }

  /** Referme le panneau sur les valeurs enregistrées : une saisie annulée ne doit pas partir plus tard. */
  closeEditPanel(): void {
    this.isEditPanelOpen.set(false);
    this.startEdit();
  }

  inlineText(group: InlineGroup): { edit: string; add: string } {
    return INLINE_GROUPS[group];
  }

  openInlineEdit(group: InlineGroup): void {
    if (!this.canEditInline() || this.isInlineEditBusy()) return;
    this.startEdit();
    this.inlineError.set('');
    this.showRelatedPicker.set(group === 'related' && this.selectedRelatedPatients().length === 0);
    this.inlineEdit.set(group);
    this.focusInlineForm();
  }

  closeInlineEdit(): void {
    const group = this.inlineEdit();
    this.inlineEdit.set(null);
    this.inlineError.set('');
    this.startEdit();
    setTimeout(() => document.getElementById(`pd-pen-${group}`)?.focus(), 0);
  }

  /** Enregistre seulement l'information ouverte : le reste de la fiche n'est pas renvoyé. */
  async saveInlineEdit(): Promise<void> {
    const group = this.inlineEdit();
    const patient = this.patient();
    if (!group || !patient || !this.canEditPatient() || this.isSavingInline()) return;

    const controls = this.editForm.controls;
    if (group === 'identity' && (!controls.lastName.value.trim() || !controls.firstName.value.trim())) {
      this.inlineError.set('Le nom et le prénom sont obligatoires.');
      return;
    }
    if (INLINE_GROUPS[group].keys.some((key) => controls[key].invalid)) {
      this.inlineError.set('Ce texte est trop long. Raccourcissez-le avant d’enregistrer.');
      return;
    }
    if (!this.hasUnsavedEdits()) {
      this.closeInlineEdit();
      return;
    }

    const all: Record<string, unknown> = this.editForm.getRawValue();
    const payload = Object.fromEntries(
      INLINE_GROUPS[group].keys.map((key) => [key === 'relatedPatientLinks' ? 'relatedPatients' : key, all[key]])
    ) as UpdatePatientPayload;

    this.isSavingInline.set(true);
    this.inlineError.set('');
    try {
      await this.patientAutosave;
      await this.antecedentSave;
      await this.api.updatePatient(patient.id, payload);
    } catch (error) {
      this.inlineError.set(`La modification n’a pas été enregistrée. ${apiErrorMessage(error, 'Réessayez dans un instant.')}`);
      this.isSavingInline.set(false);
      return;
    }

    // Fiche relue : coordonnées du médecin, âge, liens… Si la relecture échoue, la saisie enregistrée suffit.
    const fresh = await this.api.getPatientDetail(patient.id).catch(() => null);
    this.isSavingInline.set(false);
    if (this.patient()?.id !== patient.id) return;
    if (fresh) {
      this.patient.update((current) => ({ ...fresh, medicalHistory: current?.medicalHistory ?? fresh.medicalHistory }));
    } else {
      this.applyPatientSnapshot(this.buildPatientUpdatePayload());
    }
    this.closeInlineEdit();
    this.showAutosaveToast('Modification enregistrée', { force: true });
  }

  /** Une saisie sur place est à finir d'abord : on y ramène au lieu de la perdre. */
  private isInlineEditBusy(): boolean {
    const group = this.inlineEdit();
    if (!group || (!this.isSavingInline() && !this.hasUnsavedEdits())) return false;
    this.inlineError.set('Enregistrez ou annulez d’abord cette modification.');
    if (group === 'antecedentRemarks' && this.activePatientTab() !== 'antecedents') {
      this.selectPatientTab('antecedents');
    }
    this.focusInlineForm();
    return true;
  }

  private focusInlineForm(): void {
    setTimeout(() => {
      const form = document.getElementById('pd-inline-form');
      (form?.querySelector<HTMLElement>('input:not([type=hidden]), textarea') ?? form?.querySelector<HTMLElement>('button'))?.focus();
    }, 0);
  }

  /** Saisie ouverte (sur place ou dans le panneau) qui diffère de la fiche enregistrée. */
  hasUnsavedEdits(): boolean {
    const patient = this.patient();
    const group = this.inlineEdit();
    if (!patient || (!group && !this.isEditPanelOpen())) return false;
    const saved: Record<string, unknown> = this.patientFormValue(patient);
    const typed: Record<string, unknown> = this.editForm.getRawValue();
    const keys: readonly string[] = group ? INLINE_GROUPS[group].keys : Object.keys(saved);
    return keys.some((key) => JSON.stringify(typed[key] ?? '') !== JSON.stringify(saved[key] ?? ''));
  }

  confirmLeave(): boolean {
    if (!this.hasUnsavedEdits()) return true;
    return window.confirm('Vos dernières modifications de la fiche ne sont pas enregistrées.\n\nLes abandonner ?');
  }

  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.hasUnsavedEdits()) event.preventDefault();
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

  getConsultationDateParts(startedAt: string): { day: string; mon: string; year: string; time: string } {
    const d = new Date(startedAt);
    if (Number.isNaN(d.getTime())) return { day: '?', mon: '?', year: '', time: '' };
    return {
      day: String(d.getDate()),
      mon: this.MONTH_SHORT[d.getMonth()],
      year: String(d.getFullYear()),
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

  async openAntecedentChecklist(): Promise<void> {
    this.antecedentError.set('');
    await this.antecedentGroups.load();
    this.isAntecedentChecklistOpen.set(true);
  }

  async addAntecedents(added: NewAntecedent[]): Promise<void> {
    if (!this.canEditPatient() || this.isSavingAntecedents()) {
      return;
    }
    const items = added.map((item): AntecedentTimelineItem => ({
      ...item,
      id: this.createTempKey('antecedent'),
      description: item.description || 'Détail non renseigné'
    }));
    // Enregistré tout de suite ; en cas d'échec, la fenêtre reste ouverte avec la saisie.
    const error = await this.saveAntecedents([...this.antecedents(), ...items]);
    this.antecedentError.set(error);
    if (!error) {
      items.forEach((item) => this.ensureAntecedentOption(item.category));
      this.isAntecedentChecklistOpen.set(false);
    }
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

  async saveEditedAntecedent(): Promise<void> {
    if (!this.canEditPatient() || this.isSavingAntecedents()) {
      return;
    }
    const dateDisplay = this.antecedentDateDisplay().trim();
    const category = this.antecedentCategory().trim();
    const description = this.antecedentDescription().trim();

    const editingId = this.editingAntecedentId();
    if (!editingId) {
      return;
    }
    // Un antécédent repris sans date peut être corrigé sans en inventer une.
    const keepsNoDate = !dateDisplay && this.antecedents().find((item) => item.id === editingId)?.dateDisplay === '';
    if ((!dateDisplay && !keepsNoDate) || !category) {
      this.antecedentError.set('La date et le type d\'antécédent sont obligatoires.');
      const fieldId = dateDisplay ? 'antecedentCategory' : 'antecedentDateInput';
      setTimeout(() => {
        const host = document.getElementById(fieldId);
        (host?.matches('input') ? host : host?.querySelector<HTMLElement>('button, input'))?.focus();
      }, 0);
      return;
    }

    const precision = this.antecedentDatePrecision();
    const sortKey = keepsNoDate
      ? this.antecedents().find((item) => item.id === editingId)?.sortKey ?? 0
      : this.buildAntecedentSortKey(precision, dateDisplay);
    if (sortKey === null) {
      this.antecedentError.set('Le format de date est invalide pour la précision choisie.');
      return;
    }

    const normalizedDescription = description || 'Détail non renseigné';
    const nextItem: AntecedentTimelineItem = {
      id: editingId,
      category,
      description: normalizedDescription,
      dateDisplay,
      precision,
      sortKey,
      important: this.antecedentImportant()
    };

    const items = this.antecedents()
      .map((item) => (item.id === editingId ? nextItem : item))
      .sort((left, right) => right.sortKey - left.sortKey);

    // Enregistré tout de suite ; en cas d'échec, la fenêtre reste ouverte avec la saisie.
    const error = await this.saveAntecedents(items);
    if (error) {
      this.antecedentError.set(error);
      return;
    }
    this.ensureAntecedentOption(category);
    this.closeAntecedentModal(true);
  }

  async removeAntecedent(id: string): Promise<void> {
    if (!this.canEditPatient() || this.isSavingAntecedents()) {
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
    this.antecedentListError.set(await this.saveAntecedents(next));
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
      // Un enregistrement d'antécédents est en route : la fiche partira au prochain passage, avec la nouvelle liste.
      // Une modification sur place ne part que par son bouton « Enregistrer ».
      if (!this.editForm.dirty || this.inlineEdit() || this.isSaving() || this.isSavingAntecedents()) {
        return;
      }
      this.isAutoSavingPatient.set(true);
    } else {
      this.isSaving.set(true);
      this.saveError.set('');
      await this.antecedentSave;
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
    // Le type d'abord : faute de facture, la référence gardée peut désigner un autre PDF de la séance.
    const invoice = patientDocument.documentType === 'invoice'
      ? Object.values(this.consultationBillingStates()).find((billing) => billing.invoiceDocumentRef === patientDocument.documentRef) ?? {}
      : undefined;
    try {
      const detail = await this.api.getPatientDocument(patientDocument.documentRef);
      await this.email.compose(patient, `le document « ${patientDocument.title || patientDocument.fileName} »`, detail.fileName, detail.contentBase64, detail.mimeType, invoice);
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
      const shouldOpenInBrowser = !preferDownload && canOpenInBrowser(detail.mimeType);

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
        occupationOrSchool: patient.occupationOrSchool,
        hobbies: patient.hobbies,
        reasons: consultation.reasonItems,
        motifMain: this.htmlToPlainText(consultation.motifMainHtml),
        tests: this.htmlToPlainText(consultation.testsHtml),
        dysfunction: this.htmlToPlainText(consultation.dysfunctionHtml),
        ...bodyChartReport(consultation.schemaHtml, (html) => this.htmlToPlainText(html)),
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

  getRelatedPatientIcon(sex: Patient['sex']): string {
    if (sex === 'Femme') return 'fa-solid fa-venus';
    if (sex === 'Homme') return 'fa-solid fa-mars';
    return 'fa-solid fa-circle-question';
  }

  sexColor(sex: Patient['sex'] | undefined): string {
    if (sex === 'Femme') return 'text-danger';
    if (sex === 'Homme') return 'text-primary';
    return 'text-secondary';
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

    this.editForm.reset(this.patientFormValue(patient));

    this.editSex.set(patient.sex);
    this.saveError.set('');
    this.primaryDoctorSearch.set(patient.primaryDoctor ?? '');
    this.primaryDoctorIsNew.set(false);
    this.primaryDoctorSuggestions.set([]);
    this.showRelatedPicker.set(false);
    this.relatedSearch.set('');
    this.relatedSearchResults.set([]);
    this.selectedRelatedPatients.set(relatedPatientsOf(patient));
    this.syncRelatedPeopleField();
    this.updateLocationSuggestions(patient.postalCode, patient.city);
  }

  /** Valeurs de la fiche enregistrée, telles que le formulaire les porte. */
  private patientFormValue(patient: PatientDetail) {
    const related = relatedPatientsOf(patient);
    return {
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
      antecedentRemarks: patient.antecedentRemarks,
      relatedPeople: unlinkedRelatedText(related),
      relatedPatientLinks: relatedPatientLinks(related),
      medicalHistory: patient.medicalHistory,
      isDeceased: patient.isDeceased
    };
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
    this.editForm.controls.relatedPeople.setValue(unlinkedRelatedText(this.selectedRelatedPatients()));
    this.editForm.controls.relatedPatientLinks.setValue(relatedPatientLinks(this.selectedRelatedPatients()));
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

  /**
   * Enregistre la liste des antécédents sans attendre la sauvegarde de la fiche : quitter la page
   * juste après un ajout, une modification ou une suppression ne perd rien.
   * @returns le message d'erreur, vide si la liste est enregistrée
   */
  private async saveAntecedents(items: AntecedentTimelineItem[]): Promise<string> {
    this.isSavingAntecedents.set(true);
    this.antecedentListError.set('');
    this.antecedentSave = this.sendAntecedents(items);
    try {
      return await this.antecedentSave;
    } finally {
      this.antecedentSave = null;
      this.isSavingAntecedents.set(false);
    }
  }

  private async sendAntecedents(items: AntecedentTimelineItem[]): Promise<string> {
    const patient = this.patient();
    if (!patient) {
      return 'La fiche du patient n’est plus ouverte.';
    }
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
    try {
      await this.api.updatePatient(patient.id, { medicalHistory: value });
    } catch (error) {
      return `Les antécédents n’ont pas été enregistrés. ${apiErrorMessage(error, 'Réessayez dans un instant.')}`;
    }
    if (this.patient()?.id !== patient.id) {
      return '';
    }
    this.structuredAntecedents.set(sortedItems);
    this.editForm.controls.medicalHistory.setValue(value);

    this.patient.update((current) => {
      if (!current) {
        return current;
      }
      return {
        ...current,
        medicalHistory: value
      };
    });
    return '';
  }

  private mapStructuredAntecedentsToTimelineItems(records: PatientAntecedentRecord[]): AntecedentTimelineItem[] {
    return records
      .map((record) => ({
        id: `db-${record.id}`,
        category: String(record.category ?? '').trim() || 'Antécédent',
        description: String(record.description ?? '').trim() || 'Détail non renseigné',
        // Une ancienne reprise WebOsteo notait AAAA-MM-JJ : affichée et modifiée en JJ/MM/AAAA.
        dateDisplay: String(record.date ?? '').trim().replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1'),
        precision: record.datePrecision,
        sortKey: Number(record.sortKey) || 0,
        important: Boolean(record.important)
      }))
      // Un antécédent sans date (reprise WebOsteo) reste affiché : l'écarter le ferait disparaître au prochain enregistrement.
      .filter((item) => item.category.length > 0)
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
    this.pendingFocusedConsultationId = null;
    const group = this.consultationTimelineGroups().find((entry) => entry.consultations.some((item) => item.id === consultationId));
    if (!group) {
      return;
    }

    // Lien venu de l'agenda, de l'accueil ou de la facturation : montrer la consultation, sans rien ouvrir en modification.
    this.expandedGroups.update((groups) => ({ ...groups, [group.key]: true }));
    this.expandedConsultationIds.update((ids) => new Set(ids).add(consultationId));
    setTimeout(() => globalThis.document.getElementById(`pd-consult-body-${consultationId}`)?.parentElement?.scrollIntoView({ block: 'start' }));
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
      } catch {
        this.consultationOfficeId.set(null);
        this.consultationOfficeName.set(null);
        this.practitioners.set([]);
        this.consultationOfficeProfiles.set([]);
        this.consultationBillingServiceOptions.set([]);
        this.consultationBillingPaymentMethodOptions.set([]);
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

  private formatAmountFr(amount: number): string {
    const normalized = Number.isFinite(amount) ? amount : 0;
    return this.amountFormatter.format(normalized);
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
      this.patientAutosave = this.saveEdit({ isAutoSave: true });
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

  private buildPatientUpdatePayload() {
    const { relatedPatientLinks: links, ...rest } = this.editForm.getRawValue();
    return { ...rest, relatedPatients: links };
  }

  private applyPatientSnapshot({ relatedPatients: links, ...payload }: ReturnType<typeof this.buildPatientUpdatePayload>): void {
    this.patient.update((current) => {
      if (!current) {
        return current;
      }

      const fullName = [payload.firstName, payload.lastName].map((item) => item.trim()).filter(Boolean).join(' ');
      const phone = String(payload.mobilePhone ?? '').trim() || String(payload.landlinePhone ?? '').trim();

      return {
        ...current,
        ...payload,
        relatedPatients: this.selectedRelatedPatients()
          .filter((person) => links.some((link) => link.id === person.id))
          .map(({ id, fullName: name, sex, age, relation }) => ({ id, fullName: name, sex, age, relation: relation ?? '' })),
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
      // Sans facture en cours côté serveur, un état gardé ici avec une facture date d'avant son annulation.
      if (!state || (!hasValidInvoiceId && state.billingInvoiceId != null)) {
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