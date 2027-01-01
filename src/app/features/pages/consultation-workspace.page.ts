import { apiErrorMessage } from '../../core/system-update.service';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  HostListener,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { Location, NgTemplateOutlet } from '@angular/common';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { jsPDF } from 'jspdf';

import { ApiService } from '../../core/api.service';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import {
  ConsultationContextPayload,
  CreatePatientConsultationPayload,
  FreeConsultationReason,
  ConsultationDocumentUploadPayload,
  ConsultationRecord,
  ConsultationReasonItem,
  ConsultationUpdatePayload,
  OfficeConsultationProfile,
  PatientDetail,
  PatientDocumentSummary,
  MyUserProfile,
  Office,
  InvoiceRetrocession,
  Practitioner,
  UserAgendaPreferences
} from '../../core/api.types';
import { AuthService } from '../../core/auth.service';
import { HtmlSanitizerService } from '../../core/html-sanitizer.service';
import { TopbarService } from '../../core/topbar.service';
import { BsTooltipDirective } from '../../core/bs-tooltip.directive';
import { PdfBuilderService, PAYMENT_PENDING_LABEL } from '../../core/pdf-builder.service';
import { bodyChartReport, parseBodyChart } from '../body-chart/body-chart';
import { BodyChartComponent } from '../body-chart/body-chart.component';
import { DatePickerComponent } from '../../shared/date-picker/date-picker.component';
import { PatientEmailService } from '../../core/patient-email.service';
import { patientInitials } from '../../core/patient-name';
import { completeBlockOrder } from './consultation-blocks';
import {
  DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT, DEFAULT_PAYMENT_REMINDER_LETTER_TITLE, fillLetterCodes, letterCodeValues, patientPostalAddress, remainingLetterCodes
} from '../../core/letter-codes';
import { canOpenInBrowser } from '../../core/document-open';

type ConsultationEditorSection = 'motifMainHtml' | 'testsHtml' | 'dysfunctionHtml' | 'schemaHtml' | 'treatmentsHtml' | 'remarksHtml';
type WorkspaceTab = 'consultation' | 'documents' | 'courriers' | 'paiement';

const WORKSPACE_TABS: readonly WorkspaceTab[] = ['consultation', 'documents', 'courriers', 'paiement'];
type AutoSaveState = 'idle' | 'saving' | 'saved' | 'error' | 'disabled';

type ConsultationReasonSelection = {
  checked: boolean;
  value: string;
  important: boolean;
};

type ConsultationUploadDocument = Omit<ConsultationDocumentUploadPayload, 'documentRef'> & {
  documentRef: string;
  tempKey: string;
};

/** Écrit sur un règlement sans commentaire ; le serveur l'ignore dans les remises en banque. */
const DEFAULT_PAYMENT_COMMENT = 'Paiement enregistré lors de la facturation';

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
  /** Absente d'un état gardé dans le navigateur : la carte n'est alors pas montrée. */
  retrocession?: InvoiceRetrocession;
};

type OfficePatientLetterTemplate = {
  kind: 'payment-reminder' | 'patient-template';
  title: string;
  content: string;
};

const CONSULTATION_BILLING_STORAGE_KEY = 'osteosoft:consultation-billing:v1';

@Component({
  selector: 'app-consultation-workspace-page',
  imports: [NgTemplateOutlet, RouterLink, ReactiveFormsModule, BsTooltipDirective, BodyChartComponent, DatePickerComponent, DialogFocusDirective],
  templateUrl: './consultation-workspace.page.html',
  styleUrl: './consultation-workspace.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConsultationWorkspacePage implements OnInit, OnDestroy {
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
  private readonly location = inject(Location);
  private readonly destroyRef = inject(DestroyRef);
  readonly Math = Math;

  private readonly amountFormatter = new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  private readonly motifMainEditorRef = viewChild<ElementRef<HTMLDivElement>>('motifMainEditor');
  private readonly testsEditorRef = viewChild<ElementRef<HTMLDivElement>>('testsEditor');
  private readonly dysfunctionEditorRef = viewChild<ElementRef<HTMLDivElement>>('dysfunctionEditor');
  private readonly treatmentsEditorRef = viewChild<ElementRef<HTMLDivElement>>('treatmentsEditor');
  private readonly remarksEditorRef = viewChild<ElementRef<HTMLDivElement>>('remarksEditor');

  private autosaveTimer: ReturnType<typeof setInterval> | null = null;
  private autosaveStatusTimer: ReturnType<typeof setInterval> | null = null;
  private autosaveToastHideTimer: ReturnType<typeof setTimeout> | null = null;
  private autosaveToastLastShownAt = 0;
  private isPersistingDraft = false;
  private pendingDraftSave = false;
  /** Filet de sécurité : enregistre le brouillon quelques secondes après la dernière frappe. */
  private safetySaveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Faux pendant le chargement, pour ne pas prendre le remplissage initial pour une saisie. */
  private safetySaveArmed = false;
  /** État de la consultation au dernier chargement ou enregistrement, pour repérer une modification non enregistrée. */
  private savedSnapshot: string | null = null;
  private loadContextPromise: Promise<void> | null = null;

  // Route params
  readonly patientId = signal<number | null>(null);
  readonly consultationId = signal<number | null>(null);
  readonly mode = computed<'create' | 'edit'>(() => this.consultationId() !== null ? 'edit' : 'create');

  // Loaded data
  readonly patient = signal<PatientDetail | null>(null);
  readonly consultation = signal<ConsultationRecord | null>(null);
  readonly patientDocuments = signal<PatientDocumentSummary[]>([]);
  readonly preferences = signal<UserAgendaPreferences | null>(null);
  readonly blockOrder = computed(() => completeBlockOrder(this.preferences()?.consultationBlockOrder));
  readonly isLoading = signal(true);
  readonly loadError = signal('');

  // Context
  readonly practitioners = signal<Practitioner[]>([]);
  readonly officeProfiles = signal<OfficeConsultationProfile[]>([]);
  /** Prestation par défaut du praticien connecté (réglée dans son profil). */
  private readonly userDefaultService = signal('');
  readonly officeId = signal<number | null>(null);
  readonly officeName = signal<string | null>(null);
  readonly billingServiceOptions = signal<Array<{ label: string; amountHt: number; tvaRate: number; isChild: boolean }>>([]);
  readonly billingPaymentMethodOptions = signal<string[]>([]);
  readonly letterTemplates = signal<OfficePatientLetterTemplate[]>([]);
  private readonly connectedProfile = signal<MyUserProfile | null>(null);
  /** Consultations du patient au chargement : date de la dernière, texte de la précédente. */
  private readonly patientVisits = signal<readonly ConsultationRecord[]>([]);
  readonly isLoadingContext = signal(false);

  // UI state
  readonly activeTab = signal<WorkspaceTab>('consultation');
  readonly isSchemaExpanded = signal(false);
  readonly autosaveState = signal<AutoSaveState>('idle');
  readonly lastSavedAt = signal<number | null>(null);
  readonly autosaveNowTick = signal(Date.now());
  readonly autosaveToastVisible = signal(false);
  readonly autosaveToastMessage = signal('');
  readonly isSaving = signal(false);
  readonly isCreating = signal(false);
  readonly saveError = signal('');
  readonly isGeneratingPdf = signal(false);
  readonly pdfError = signal('');
  readonly documentActionError = signal('');
  readonly isUploadingDocuments = signal(false);
  readonly isDocumentDragOver = signal(false);
  readonly isSavingDocumentMeta = signal<Record<string, boolean>>({});

  // Rich text content signals
  readonly motifMainHtml = signal('');
  readonly testsHtml = signal('');
  readonly dysfunctionHtml = signal('');
  readonly schemaHtml = signal('');
  readonly schemaStatus = computed(() => {
    const { zones, strokes } = parseBodyChart(this.schemaHtml());
    const count = Object.keys(zones).length;
    const parts = [count && `${count} zone${count > 1 ? 's' : ''}`, strokes.length && 'tracé'].filter(Boolean);
    if (parts.length) return ` · ${parts.join(' · ')}`;
    return this.schemaHtml().trim() ? ' · renseigné' : '';
  });
  readonly treatmentsHtml = signal('');
  readonly remarksHtml = signal('');

  // Pending documents (create mode)
  readonly pendingDocuments = signal<ConsultationUploadDocument[]>([]);

  // Reason selections
  readonly reasonSelections = signal<Record<string, ConsultationReasonSelection>>({});

  // Billing state for the active consultation
  readonly billingState = signal<ConsultationBillingState | null>(null);
  readonly isInvoiceMenuOpen = signal(false);
  readonly billingChoice = signal<'bill' | 'free' | null>(null);
  readonly freeReasonOptions: ReadonlyArray<{ value: FreeConsultationReason; label: string }> = [
    { value: 'sav', label: 'SAV' },
    { value: 'medecin', label: 'Envoyé chez le médecin' },
    { value: 'urgences', label: 'Envoyé aux urgences' },
    { value: 'autre', label: 'Autre' }
  ];
  readonly freeReason = signal<FreeConsultationReason | ''>('');
  readonly freeComment = signal('');
  readonly billingChoiceState = signal<'idle' | 'saving' | 'saved' | 'error'>('idle');
  readonly paymentSplits = signal<Array<{ id: string; method: string; amount: string; bankName: string; chequeNumber: string; comment: string }>>([]);
  readonly isGeneratingInvoice = signal(false);
  readonly isSavingPayment = signal(false);
  readonly editingPaymentId = signal<string | null>(null);
  readonly isPaymentModalOpen = signal(false);
  readonly isLetterComposeOpen = signal(false);
  readonly isSavingLetterPdf = signal(false);
  readonly letterComposeError = signal('');
  /** Codes du modèle choisi pour lesquels le dossier n'a rien. */
  readonly letterEmptyCodes = signal<string[]>([]);

  // Edit form
  readonly editForm = this.fb.nonNullable.group({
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

  // Billing form
  readonly billingForm = this.fb.nonNullable.group({
    serviceLabel: ['Consultation d\'ostéopathie'],
    quantity: [1, [Validators.required, Validators.min(0.01)]],
    amountHt: [55],
    tvaRate: [0],
    lastName: ['', [Validators.required]],
    firstName: [''],
    birthDate: [''],
    address1: [''],
    address2: [''],
    postalCode: [''],
    city: [''],
    country: ['France'],
    socialSecurityNumber: [''],
    insurance: [''],
    documentName: ['Facture acquittée'],
    additionalMentions: ['', [Validators.maxLength(2000)]],
    includeSignature: [true],
    internalComment: ['']
  });

  // Payment edit form
  readonly paymentForm = this.fb.nonNullable.group({
    amount: ['0'],
    method: [''],
    bankName: [''],
    chequeNumber: [''],
    comment: [''],
    paidAtLocal: ['']
  });

  // Letter compose form
  readonly letterForm = this.fb.nonNullable.group({
    date: [''],
    templateIndex: [''],
    subject: ['', [Validators.maxLength(200)]],
    recipient: ['', [Validators.maxLength(1000)]],
    content: ['', [Validators.maxLength(20000)]]
  });

  private readonly letterValue = toSignal(this.letterForm.valueChanges, { initialValue: this.letterForm.value });
  /** Codes encore dans le courrier : il ne peut pas être enregistré, donc ni envoyé, avec eux. */
  readonly letterRemainingCodes = computed(() => remainingLetterCodes(`${this.letterValue().subject ?? ''}\n${this.letterValue().content ?? ''}`));

  // Signals derived from form changes
  private readonly profileValue = toSignal(
    this.editForm.controls.profile.valueChanges,
    { initialValue: this.editForm.controls.profile.value }
  );
  private readonly heightValue = toSignal(
    this.editForm.controls.heightCm.valueChanges,
    { initialValue: this.editForm.controls.heightCm.value }
  );
  private readonly weightValue = toSignal(
    this.editForm.controls.weightKg.valueChanges,
    { initialValue: this.editForm.controls.weightKg.value }
  );
  private readonly startedAtValue = toSignal(
    this.editForm.controls.startedAtLocal.valueChanges,
    { initialValue: this.editForm.controls.startedAtLocal.value }
  );
  private readonly billingValue = toSignal(
    this.billingForm.valueChanges,
    { initialValue: this.billingForm.value }
  );

  // Computed
  readonly canCreateConsultation = computed(() => this.authService.hasPermission('create-consultation'));
  readonly canInvoiceConsultation = computed(() => this.authService.hasPermission('invoice-consultation'));
  readonly canCancelInvoice = computed(() => this.authService.hasPermission('cancel-invoice'));
  readonly canManagePayments = computed(() => this.authService.hasPermission('mark-payment'));

  /** Âge, métier puis sport, sans séparateur orphelin quand l'un d'eux manque. */
  readonly patientSummary = computed(() => {
    const patient = this.patient();
    return [patient?.age ? `${patient.age}\u00a0ans` : '', patient?.occupationOrSchool, patient?.hobbies]
      .map((part) => part?.trim()).filter(Boolean).join(' · ');
  });

  readonly patientInitials = computed(() => patientInitials(this.patient()?.fullName ?? ''));

  readonly sexIcon = computed(() => {
    const sex = this.patient()?.sex;
    if (sex === 'Femme') return 'fa-solid fa-venus';
    if (sex === 'Homme') return 'fa-solid fa-mars';
    return '';
  });

  readonly sexColorClass = computed(() => {
    const sex = this.patient()?.sex;
    if (sex === 'Femme') return 'text-danger';
    if (sex === 'Homme') return 'text-primary';
    return 'text-secondary';
  });

  /** Date du brouillon retrouvé à l'ouverture (null si l'on part d'une consultation vide). */
  readonly restoredDraftAt = signal<number | null>(null);
  /** Ce brouillon a déjà donné une séance (réponse perdue) : l'enregistrer la complète, sans doublon. */
  readonly draftAlreadySaved = signal(false);
  readonly restoredDraftLabel = computed(() => {
    const at = this.restoredDraftAt();
    if (!at) return '';
    return new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(at));
  });
  readonly isDiscardingDraft = signal(false);

  /** Toute modification du contenu (texte, schéma, motifs, pièces jointes) relance le filet de sécurité. */
  private readonly safetySaveEffect = effect(() => {
    this.motifMainHtml();
    this.testsHtml();
    this.dysfunctionHtml();
    this.schemaHtml();
    this.treatmentsHtml();
    this.remarksHtml();
    this.reasonSelections();
    this.pendingDocuments();
    this.scheduleSafetySave();
  });

  /** Changer de cabinet pendant une nouvelle consultation : la liste des praticiens doit suivre. */
  private readonly officeChangeEffect = effect(() => {
    const officeId = this.authService.activeOfficeId();
    untracked(() => {
      if (!this.safetySaveArmed || this.mode() !== 'create' || officeId === null || officeId === this.officeId()) return;
      void this.followOfficeChange();
    });
  });

  /** Séance facturée : la facture est au nom du praticien, qui ne change plus tant qu'elle n'est pas annulée. */
  readonly isPractitionerLocked = computed(() =>
    this.billingState()?.billingInvoiceId != null && Boolean(this.consultation()?.practitioner.trim())
  );
  private readonly practitionerLockEffect = effect(() => {
    const control = this.editForm.controls.practitioner;
    if (this.isPractitionerLocked()) control.disable({ emitEvent: false });
    else control.enable({ emitEvent: false });
  });

  /** Vrai quand on arrive ici juste après la création de la fiche patient. */
  readonly isFirstConsultation = signal(false);

  readonly pageTitle = computed(() =>
    this.mode() === 'create' ? 'Nouvelle consultation' : 'Modifier la consultation'
  );

  readonly profileOptions = computed(() => this.officeProfiles().map((p) => p.name));

  readonly profileReasons = computed(() => {
    const selectedProfile = String(this.profileValue() ?? '').trim();
    if (!selectedProfile) return [];
    const profile = this.officeProfiles().find((item) => item.name === selectedProfile);
    if (!profile) return [];
    return profile.reasons
      .map((r) => String(r ?? '').trim())
      .filter((r, i, all) => Boolean(r) && all.indexOf(r) === i);
  });

  /** Motifs du profil, puis ceux de la consultation qui n'y sont pas (renommés, retirés des réglages, autre profil) : les taire les effacerait à l'enregistrement. */
  readonly reasonItems = computed(() => {
    const selections = this.reasonSelections();
    return [...new Set([...this.profileReasons(), ...Object.keys(selections)])].map((reason) => {
      const sel = selections[reason] ?? { checked: false, value: '', important: false };
      return { reason, checked: sel.checked, value: sel.value, important: sel.important };
    });
  });

  readonly selectedReasonItems = computed((): ConsultationReasonItem[] =>
    this.reasonItems()
      .filter((item) => item.checked)
      .map((item) => ({ label: item.reason, value: item.value.trim(), important: item.important }))
  );

  /** Séance juste avant celle qui est ouverte, d'après la date affichée : pas forcément la plus récente du dossier. */
  readonly previousVisit = computed(() => {
    const openId = this.consultationId();
    const openedAt = Date.parse(this.startedAtValue());
    return this.patientVisits()
      .filter((visit) => visit.id !== openId && Date.parse(visit.startedAt) < openedAt)
      .reduce<ConsultationRecord | null>((last, visit) => !last || Date.parse(visit.startedAt) > Date.parse(last.startedAt) ? visit : last, null);
  });
  readonly previousVisitDate = computed(() => this.formatShortDate(this.previousVisit()?.startedAt ?? ''));

  readonly formBmi = computed(() => {
    const height = this.parseNullableNumber(this.heightValue() ?? '');
    const weight = this.parseNullableNumber(this.weightValue() ?? '');
    if (!height || !weight || height <= 0 || weight <= 0) return null;
    const value = weight / ((height / 100) ** 2);
    return Number.isFinite(value) ? value.toFixed(1) : null;
  });

  readonly billingTotalTtc = computed(() => {
    const billing = this.billingValue();
    const quantity = Math.max(0, Number(billing.quantity) || 0);
    const amountHt = Math.max(0, Number(billing.amountHt) || 0);
    const tvaRate = Math.max(0, Number(billing.tvaRate) || 0);
    const total = quantity * amountHt * (1 + tvaRate / 100);
    return Number.isFinite(total) ? Number(total.toFixed(2)) : 0;
  });

  readonly paymentSplitsTotal = computed(() =>
    this.paymentSplits().reduce((sum, s) => sum + (parseFloat(String(s.amount).replace(',', '.')) || 0), 0)
  );

  readonly paymentSplitsRemaining = computed(() =>
    Math.max(0, Math.round((this.billingTotalTtc() - this.paymentSplitsTotal()) * 100) / 100)
  );

  private readonly draftPractitioner = signal('');

  // ── Rétrocession habituelle, montrée avant de facturer ─────────────────────

  private readonly practitionerName = toSignal(this.editForm.controls.practitioner.valueChanges);
  readonly usualRetrocession = signal<InvoiceRetrocession | null>(null);
  /** « Pas de rétrocession » choisi avant que la facture existe : envoyé avec elle. */
  readonly waiveRetrocession = signal(false);

  private readonly billedPractitionerId = computed(() => {
    this.practitionerName();
    this.practitioners();
    return this.canInvoiceConsultation() && this.billingChoice() === 'bill' && !this.billingState()
      ? this.selectedPractitioner()?.id ?? null : null;
  });
  private readonly usualRetrocessionEffect = effect((onCleanup) => {
    const practitionerId = this.billedPractitionerId();
    let isStale = false;
    onCleanup(() => { isStale = true; });
    // Autre praticien, autre accord : le choix fait pour le précédent ne le suit pas.
    this.waiveRetrocession.set(false);
    this.usualRetrocession.set(null);
    if (practitionerId === null) return;
    this.api.getUsualRetrocession(practitionerId).then(
      (retrocession) => { if (!isStale) this.usualRetrocession.set(retrocession); },
      // Sans réponse, la facture garde la rétrocession habituelle : elle se retire ensuite dans le même onglet.
      () => undefined
    );
  });

  /** Praticiens du cabinet, plus le nom déjà enregistré s'il n'y est plus (praticien parti, reprise de WebOsteo). */
  readonly practitionerOptions = computed(() => {
    const names = this.practitioners().map((p) => this.practitionerLabel(p));
    const saved = [this.consultation()?.practitioner, this.draftPractitioner()].map((name) => String(name ?? '').trim());
    return [...new Set([...names, ...saved])].filter(Boolean);
  });

  private practitionerLabel(practitioner: Practitioner): string {
    return String(practitioner.displayName ?? '').trim() || practitioner.username;
  }

  private selectedPractitioner(): Practitioner | undefined {
    // « Prénom Nom » ou « Nom Prénom » : le serveur reconnaît les deux.
    const key = (name: string) => name.trim().toLowerCase().split(/\s+/).sort().join(' ');
    const wanted = key(String(this.editForm.controls.practitioner.value ?? ''));
    return this.practitioners().find((p) => key(this.practitionerLabel(p)) === wanted || key(p.username) === wanted);
  }

  /** Mentions habituelles du praticien de la consultation (réglées dans Mon profil), sauf si on en a saisi d'autres. */
  private applyInvoiceMentions(): void {
    const mentions = this.billingForm.controls.additionalMentions;
    if (mentions.pristine) mentions.setValue(this.selectedPractitioner()?.invoiceMentions ?? '');
  }

  readonly activeConsultationDocuments = computed(() => {
    const consultationId = this.consultation()?.id;
    if (!consultationId) return [];
    return this.patientDocuments().filter((d) => d.consultationId === consultationId);
  });

  readonly activeConsultationLetters = computed(() => {
    const consultationId = this.consultation()?.id;
    if (!consultationId) return [];
    return this.patientDocuments().filter((d) => d.consultationId === consultationId && d.documentType === 'letter');
  });
  readonly pendingNonLetterDocuments = computed(() => this.pendingDocuments().filter((d) => d.documentType !== 'letter'));

  readonly autosaveStatusText = computed(() => {
    const frequency = this.preferences()?.patientAutoSaveFrequency ?? 'Jamais';
    if (this.mode() === 'create') {
      // Nouvelle consultation : le brouillon est toujours enregistré, quel que soit le réglage.
      this.autosaveNowTick();
      const state = this.autosaveState();
      if (state === 'saving') return 'Enregistrement du brouillon…';
      if (state === 'error') return 'Le brouillon n\'a pas pu être enregistré';
      const savedAt = this.lastSavedAt();
      if (!savedAt) return 'Enregistrement automatique actif';
      const elapsed = Math.max(0, Math.floor((Date.now() - savedAt) / 1000));
      if (elapsed < 5) return 'Brouillon enregistré';
      if (elapsed < 60) return `Brouillon enregistré il y a ${elapsed}\u00a0s`;
      return `Brouillon enregistré il y a ${Math.floor(elapsed / 60)}\u00a0min`;
    }

    this.autosaveNowTick();
    const state = this.autosaveState();
    if (frequency === 'Jamais') return 'Autosave désactivé';
    if (state === 'saving') return 'Enregistrement…';
    if (state === 'error') return 'L\'enregistrement a échoué';
    const savedAt = this.lastSavedAt();
    if (!savedAt) return 'Enregistrement automatique actif';
    const elapsed = Math.max(0, Math.floor((Date.now() - savedAt) / 1000));
    if (elapsed < 5) return 'Enregistré';
    if (elapsed < 60) return `Enregistré il y a ${elapsed}\u00a0s`;
    return `Enregistré il y a ${Math.floor(elapsed / 60)}\u00a0min`;
  });

  ngOnInit(): void {
    this.editForm.controls.practitioner.valueChanges.subscribe(() => this.applyInvoiceMentions());
    const patientIdRaw = Number(this.route.snapshot.paramMap.get('patientId'));
    const consultationIdRaw = this.route.snapshot.paramMap.get('consultationId');
    const consultationId = consultationIdRaw ? Number(consultationIdRaw) : null;

    this.patientId.set(patientIdRaw > 0 ? patientIdRaw : null);
    this.consultationId.set(consultationId && consultationId > 0 ? consultationId : null);
    this.isFirstConsultation.set(this.route.snapshot.queryParamMap.get('premiere') === '1');
    // Onglet porté par l'URL (?onglet=paiement) : rechargement et bouton Précédent y reviennent.
    const tabFromUrl = this.route.snapshot.queryParamMap.get('onglet') as WorkspaceTab | null;
    if (tabFromUrl && tabFromUrl !== 'consultation' && WORKSPACE_TABS.includes(tabFromUrl)) {
      this.activeTab.set(tabFromUrl);
    }

    this.topbar.set([]);
    this.editForm.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.scheduleSafetySave());
    void this.load();
  }

  ngOnDestroy(): void {
    this.stopAutosave();
    this.clearToastTimer();
    this.flushBillingChoice();
    // On quitte l'écran avec une saisie pas encore mise au brouillon : on l'enregistre avant de partir.
    this.flushSafetySave();
  }

  /** Fermeture de l'onglet ou rechargement : on enregistre le brouillon et le navigateur demande confirmation. */
  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(event: BeforeUnloadEvent): void {
    const pendingComment = this.billingChoiceTimer !== null;
    this.flushBillingChoice();
    const pendingDraft = this.safetySaveTimer !== null || pendingComment;
    this.flushSafetySave();
    if (pendingDraft || this.hasUnsavedEdits() || this.billingChoiceState() === 'error') {
      event.preventDefault();
    }
  }

  /** Modifications d'une consultation existante pas encore enregistrées. */
  hasUnsavedEdits(): boolean {
    if (this.mode() !== 'edit' || this.isLoading() || this.loadError()) return false;
    const active = this.consultation();
    if (!active || this.savedSnapshot === null) return false;
    return JSON.stringify(this.buildUpdatePayload(active)) !== this.savedSnapshot;
  }

  /** Mémorise l'état courant comme « enregistré ». */
  private markSaved(): void {
    const active = this.consultation();
    this.savedSnapshot = active ? JSON.stringify(this.buildUpdatePayload(active)) : null;
  }

  /**
   * Appelé par le routeur avant de quitter l'écran.
   * Nouvelle consultation : rien à confirmer, la saisie reste dans le brouillon.
   * Consultation existante modifiée : on demande avant de perdre les changements.
   */
  confirmLeave(): boolean {
    if (!this.hasUnsavedEdits() && this.billingChoiceState() !== 'error') return true;
    return window.confirm('Vos dernières modifications ne sont pas enregistrées.\n\nQuitter quand même cet écran ?');
  }

  /** Efface le brouillon retrouvé et repart d'une consultation vide. */
  async discardDraft(): Promise<void> {
    const patientId = this.patientId();
    if (!patientId || this.mode() !== 'create' || this.isDiscardingDraft()) return;
    if (!window.confirm('Effacer ce brouillon et repartir d\'une consultation vide ?')) return;

    this.isDiscardingDraft.set(true);
    this.cancelSafetySave();
    this.safetySaveArmed = false;
    try {
      await this.api.deleteNewConsultationDraft(patientId);
      this.restoredDraftAt.set(null);
      this.lastSavedAt.set(null);
      this.autosaveState.set('idle');
      this.reasonSelections.set({});
      this.pendingDocuments.set([]);
      this.motifMainHtml.set('');
      this.testsHtml.set('');
      this.dysfunctionHtml.set('');
      this.schemaHtml.set('');
      this.treatmentsHtml.set('');
      this.remarksHtml.set('');
      this.cancelBillingChoiceTimer();
      this.billingChoice.set(null);
      this.freeReason.set('');
      this.freeComment.set('');
      await this.hydrateCreateMode();
      this.hydrateEditors();
    } catch {
      this.saveError.set('Le brouillon n\'a pas pu être effacé. Réessayez.');
    } finally {
      this.isDiscardingDraft.set(false);
      queueMicrotask(() => { this.safetySaveArmed = true; });
    }
  }

  private scheduleSafetySave(): void {
    if (!this.safetySaveArmed || this.mode() !== 'create') return;
    this.cancelSafetySave();
    this.safetySaveTimer = setTimeout(() => {
      this.safetySaveTimer = null;
      void this.persistDraft({ silent: true });
    }, 3000);
  }

  private cancelSafetySave(): void {
    if (this.safetySaveTimer !== null) {
      clearTimeout(this.safetySaveTimer);
      this.safetySaveTimer = null;
    }
  }

  private flushSafetySave(): void {
    if (this.safetySaveTimer === null) return;
    this.cancelSafetySave();
    void this.persistDraft({ silent: true });
  }

  // ── Navigation ─────────────────────────────────────────────────────────────

  goBack(): void {
    const id = this.patientId();
    void this.router.navigate(id ? ['/patients', id] : ['/patients']);
  }

  // ── Tabs ───────────────────────────────────────────────────────────────────

  setTab(tab: WorkspaceTab): void {
    this.activeTab.set(tab);
    this.syncTabToUrl();
    if (tab === 'consultation') {
      this.cdr.detectChanges();
      queueMicrotask(() => this.hydrateEditors());
    }
  }

  /** Paramètre d'URL de l'onglet affiché (vide pour l'onglet Consultation, celui par défaut). */
  private tabQuery(): string {
    const tab = this.activeTab();
    return tab === 'consultation' ? '' : `onglet=${tab}`;
  }

  /**
   * Inscrit l'onglet dans l'URL sans relancer de navigation : même mécanisme (Location.replaceState)
   * que le passage de « nouvelle » à l'identifiant après le premier enregistrement, pour que les deux
   * restent cohérents.
   */
  private syncTabToUrl(): void {
    const [path, query = ''] = this.location.path().split('?');
    const params = new URLSearchParams(query);
    params.delete('onglet');
    const tab = this.activeTab();
    if (tab !== 'consultation') params.set('onglet', tab);
    this.location.replaceState(path, params.toString());
  }

  /** Flèches gauche/droite, Début, Fin : navigation clavier dans la barre d'onglets. */
  onTabKeydown(event: KeyboardEvent): void {
    const index = WORKSPACE_TABS.indexOf(this.activeTab());
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % WORKSPACE_TABS.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + WORKSPACE_TABS.length) % WORKSPACE_TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = WORKSPACE_TABS.length - 1;
    else return;

    event.preventDefault();
    const tablist = event.currentTarget as HTMLElement;
    this.setTab(WORKSPACE_TABS[next]);
    setTimeout(() => tablist.querySelector<HTMLElement>(`#cw-tab-${WORKSPACE_TABS[next]}`)?.focus(), 0);
  }

  /**
   * Clic sur « Enregistrer… » : si un champ obligatoire manque, on le dit et on y place le curseur
   * au lieu de laisser un bouton grisé sans explication.
   */
  async submitSave(close: boolean): Promise<void> {
    if (this.editForm.invalid) {
      const controls = this.editForm.controls;
      const missingStart = controls.startedAtLocal.invalid;
      this.saveError.set(missingStart
        ? 'Indiquez la date et l\'heure de début de la consultation.'
        : 'Un champ est trop long ou mal rempli. Vérifiez votre saisie.');
      const fieldId = missingStart ? 'cw-started-at'
        : controls.practitioner.invalid ? 'cw-practitioner'
        : controls.title.invalid ? 'cw-title'
        : controls.profile.invalid ? 'cw-profile'
        : 'cw-eva-before';
      if (this.activeTab() !== 'consultation') this.setTab('consultation');
      setTimeout(() => {
        const host = document.getElementById(fieldId);
        const target = host?.matches('input, select, textarea, button')
          ? host
          : host?.querySelector<HTMLElement>('button, input');
        target?.focus();
      }, 0);
      return;
    }
    await this.save({ close });
  }

  /** Date d'un paiement en clair (« 08/12/2026 »). */
  formatPaymentDate(iso: string): string {
    return this.formatShortDate(iso) || String(iso ?? '').slice(0, 10);
  }

  // ── Profile & reasons ──────────────────────────────────────────────────────

  setProfile(value: string): void {
    const selected = value.trim();
    this.editForm.controls.profile.setValue(selected);
    const available = new Set(this.profileReasons());
    this.reasonSelections.update((items) => {
      // Un motif coché reste coché, même absent du nouveau profil : c'est au praticien de le retirer.
      const next = Object.fromEntries(Object.entries(items).filter(([reason, item]) => item.checked || available.has(reason)));
      for (const reason of available) next[reason] ??= { checked: false, value: '', important: false };
      return next;
    });
    // Le profil peut être lié à une prestation : la proposition par défaut suit le profil.
    this.applyBillingDefaults();
  }

  setReasonChecked(reason: string, checked: boolean): void {
    const key = reason.trim();
    if (!key) return;
    this.reasonSelections.update((items) => ({
      ...items,
      [key]: { ...items[key] ?? { checked: false, value: '', important: false }, checked, value: checked ? (items[key]?.value ?? '') : '' }
    }));
  }

  setReasonValue(reason: string, value: string): void {
    const key = reason.trim();
    if (!key) return;
    this.reasonSelections.update((items) => ({
      ...items,
      [key]: { ...items[key] ?? { checked: false, value: '', important: false }, checked: value.trim().length > 0 || (items[key]?.checked ?? false), value }
    }));
  }

  setReasonImportant(reason: string, important: boolean): void {
    const key = reason.trim();
    if (!key) return;
    this.reasonSelections.update((items) => ({
      ...items,
      [key]: { ...items[key] ?? { checked: false, value: '', important: false }, checked: (items[key]?.checked ?? false) || important, important }
    }));
  }

  // ── Rich text editors ──────────────────────────────────────────────────────

  applyEditorCommand(
    section: ConsultationEditorSection,
    command: 'bold' | 'italic' | 'underline' | 'insertUnorderedList' | 'insertOrderedList'
  ): void {
    const el = this.getEditorElement(section);
    if (!el) return;
    el.focus();
    document.execCommand(command, false);
  }

  hasPreviousText(section: ConsultationEditorSection): boolean {
    return this.htmlToPlain(this.previousVisit()?.[section] ?? '').trim() !== '';
  }

  /** Ajoute le texte de la séance précédente à la suite de la saisie, sans rien effacer. */
  insertPreviousText(section: ConsultationEditorSection): void {
    const el = this.getEditorElement(section);
    if (!el || !this.hasPreviousText(section)) return;
    const previous = this.htmlSanitizer.sanitize(this.previousVisit()?.[section] ?? '');
    const current = el.textContent?.trim() ? el.innerHTML : '';
    if (current.includes(previous)) return; // double-clic : le texte est déjà là
    el.focus();
    const selection = window.getSelection();
    selection?.selectAllChildren(el);
    // insertHTML, contrairement à innerHTML, laisse Ctrl+Z (Cmd+Z) défaire l'ajout et déclenche onRichTextInput.
    document.execCommand('insertHTML', false, current ? `<div>${current}</div><div>${previous}</div>` : previous);
    selection?.selectAllChildren(el);
    selection?.collapseToEnd();
  }

  onRichTextInput(section: ConsultationEditorSection, event: Event): void {
    const html = (event.target as HTMLDivElement).innerHTML;
    if (section === 'motifMainHtml') this.motifMainHtml.set(html);
    else if (section === 'testsHtml') this.testsHtml.set(html);
    else if (section === 'dysfunctionHtml') this.dysfunctionHtml.set(html);
    else if (section === 'schemaHtml') this.schemaHtml.set(html);
    else if (section === 'treatmentsHtml') this.treatmentsHtml.set(html);
    else this.remarksHtml.set(html);
  }

  // ── EVA ───────────────────────────────────────────────────────────────────

  getEvaBackground(value: number): string {
    const n = Math.max(0, Math.min(10, Number(value) || 0));
    const progress = n * 10;
    let color = '#28a745';
    if (n <= 5) {
      color = this.interpolateColor('#28a745', '#fd7e14', n / 5);
    } else {
      color = this.interpolateColor('#fd7e14', '#dc3545', (n - 5) / 5);
    }
    return `linear-gradient(to right, ${color} 0%, ${color} ${progress}%, var(--border) ${progress}%, var(--border) 100%)`;
  }

  // ── Save ───────────────────────────────────────────────────────────────────

  async save(options: { close?: boolean; isAutoSave?: boolean } = {}): Promise<void> {
    const close = options.close ?? true;
    const isAutoSave = options.isAutoSave ?? false;

    if (!this.canCreateConsultation()) return;

    if (this.mode() === 'create') {
      if (isAutoSave) {
        await this.persistDraft();
      } else {
        await this.createConsultation(close);
      }
      return;
    }

    const active = this.consultation();
    if (!active || this.editForm.invalid || this.isSaving()) return;

    if (isAutoSave && !this.hasChanges(active)) return;

    this.isSaving.set(true);
    if (!isAutoSave) this.saveError.set('');
    this.autosaveState.set(isAutoSave ? 'saving' : 'idle');

    try {
      const payload = this.buildUpdatePayload(active);
      const updated = await this.api.updateConsultation(active.id, payload);
      this.consultation.set(updated);
      // Seul ce qui vient d'être envoyé est « enregistré » : une frappe pendant l'envoi reste à enregistrer.
      this.savedSnapshot = JSON.stringify(payload);
      this.lastSavedAt.set(Date.now());
      this.autosaveState.set('saved');
      if (isAutoSave) this.showToast('Consultation enregistrée automatiquement');
      else if (!close) this.showToast('Consultation enregistrée');
      if (close) this.goBack();
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.error?.code === 'PRACTITIONER_INVOICED') {
        // Facturée entre-temps, sur un autre écran : on remet son praticien, le reste de la saisie est gardé.
        this.editForm.controls.practitioner.setValue(active.practitioner);
        this.saveError.set(`${error.error.message} Le praticien d'origine est rétabli : enregistrez à nouveau vos autres modifications.`);
      } else if (!isAutoSave) {
        this.saveError.set('La consultation n\'a pas pu être enregistrée. Vérifiez votre connexion, puis réessayez.');
      }
      this.autosaveState.set('error');
    } finally {
      this.isSaving.set(false);
    }
  }

  // ── PDF ───────────────────────────────────────────────────────────────────

  async generatePdf(sendByEmail = false): Promise<void> {
    const patient = this.patient();
    if (!patient || this.isGeneratingPdf()) return;

    const preferDownload = this.preferences()?.pdfDisplayMode === 'download';
    const previewWindow = !preferDownload && !sendByEmail ? window.open('about:blank', '_blank') : null;

    this.pdfError.set('');
    this.isGeneratingPdf.set(true);

    try {
      const [profile, offices] = await Promise.all([
        this.api.getMyUserProfile(),
        this.api.getOffices().catch(() => [] as Office[])
      ]);
      const office = this.resolveOffice(offices);
      const raw = this.editForm.getRawValue();
      const startedAtIso = this.fromDateTimeLocal(raw.startedAtLocal) ?? new Date().toISOString();
      const consultationDate = this.formatConsultationDate(startedAtIso);

      const pdf = this.pdfBuilder.buildConsultationReportPdf({
        patientName: patient.fullName,
        startedAt: startedAtIso,
        practitioner: raw.practitioner,
        title: raw.title,
        profile: raw.profile,
        heightCm: raw.heightCm,
        weightKg: raw.weightKg,
        evaBefore: Number(raw.evaBefore),
        evaAfter: Number(raw.evaAfter),
        occupationOrSchool: patient.occupationOrSchool,
        hobbies: patient.hobbies,
        reasons: this.selectedReasonItems(),
        motifMain: this.htmlToPlain(this.motifMainHtml()),
        tests: this.htmlToPlain(this.testsHtml()),
        dysfunction: this.htmlToPlain(this.dysfunctionHtml()),
        ...bodyChartReport(this.schemaHtml(), (html) => this.htmlToPlain(html)),
        treatments: this.htmlToPlain(this.treatmentsHtml()),
        remarks: this.htmlToPlain(this.remarksHtml())
      }, office, profile, this.officeName());

      const filename = `${this.toSlug(patient.fullName)}_consultation_${this.toSlug(consultationDate) || 'date'}.pdf`;

      if (sendByEmail) {
        await this.email.compose(patient, `le compte rendu de votre consultation du ${consultationDate}`, filename, pdf.output('blob'));
      } else if (preferDownload) {
        pdf.save(filename);
      } else {
        const blob = pdf.output('blob');
        const url = URL.createObjectURL(blob);
        if (previewWindow) {
          previewWindow.location.href = url;
        } else {
          window.open(url, '_blank');
        }
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    } catch {
      if (previewWindow && !previewWindow.closed) previewWindow.close();
      this.pdfError.set('Impossible de générer le PDF.');
    } finally {
      this.isGeneratingPdf.set(false);
    }
  }

  // ── Documents ─────────────────────────────────────────────────────────────

  async onDocumentFilesSelected(event: Event): Promise<void> {
    const files = Array.from((event.target as HTMLInputElement).files ?? []);
    (event.target as HTMLInputElement).value = '';
    if (!files.length) return;
    await this.addDocuments(files);
  }

  async onDocumentDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.isDocumentDragOver.set(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) return;
    await this.addDocuments(files);
  }

  onDocumentDragOver(event: DragEvent): void {
    event.preventDefault();
    this.isDocumentDragOver.set(true);
  }

  onDocumentDragLeave(): void {
    this.isDocumentDragOver.set(false);
  }

  removePendingDocument(tempKey: string): void {
    const pending = this.pendingDocuments().find((d) => d.tempKey === tempKey);
    if (pending && !window.confirm(
      `Retirer la pièce jointe « ${pending.fileName} » ?\n\n`
      + 'Elle n\'a pas encore été enregistrée avec la consultation. Le fichier reste sur votre ordinateur : vous pourrez le rajouter.'
    )) return;

    this.pendingDocuments.update((items) => items.filter((d) => d.tempKey !== tempKey));
  }

  async saveDocumentMeta(documentRef: string, title: string, comment: string): Promise<void> {
    this.isSavingDocumentMeta.update((s) => ({ ...s, [documentRef]: true }));
    try {
      const updated = await this.api.updatePatientDocument(documentRef, { title, comment });
      this.patientDocuments.update((items) => items.map((d) => d.documentRef === documentRef ? updated : d));
    } catch {
      this.documentActionError.set('Les informations du document n\'ont pas pu être enregistrées.');
    } finally {
      this.isSavingDocumentMeta.update((s) => { const next = { ...s }; delete next[documentRef]; return next; });
    }
  }

  async sendDocument(doc: PatientDocumentSummary, label = `le document « ${doc.title || doc.fileName} »`): Promise<void> {
    const patient = this.patient();
    if (!patient) return;
    this.documentActionError.set('');
    const billing = this.billingState();
    const invoice = billing?.invoiceDocumentRef === doc.documentRef ? billing : doc.documentType === 'invoice' ? {} : undefined;
    try {
      const detail = await this.api.getPatientDocument(doc.documentRef);
      await this.email.compose(patient, label, detail.fileName, detail.contentBase64, detail.mimeType, invoice);
    } catch {
      this.documentActionError.set('Impossible de préparer ce document pour l’envoi.');
    }
  }

  async openDocument(doc: PatientDocumentSummary, tab: Window | null = null): Promise<void> {
    if (!canOpenInBrowser(doc.mimeType)) return this.downloadDocument(doc);
    try {
      const detail = await this.api.getPatientDocument(doc.documentRef);
      const byteChars = atob(detail.contentBase64);
      const bytes = new Uint8Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
      const blob = new Blob([bytes], { type: detail.mimeType });
      const url = URL.createObjectURL(blob);
      if (tab) tab.location.href = url;
      else window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      this.documentActionError.set('Impossible d\'ouvrir le document.');
    }
  }

  async downloadDocument(doc: PatientDocumentSummary): Promise<void> {
    try {
      const detail = await this.api.getPatientDocument(doc.documentRef);
      const byteChars = atob(detail.contentBase64);
      const bytes = new Uint8Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
      const blob = new Blob([bytes], { type: detail.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      this.documentActionError.set('Impossible de télécharger le document.');
    }
  }

  async deleteDocument(documentRef: string): Promise<void> {
    const target = this.patientDocuments().find((d) => d.documentRef === documentRef);
    const targetName = String(target?.title || target?.fileName || '').trim();
    const targetKind = target?.documentType === 'letter' ? 'le courrier' : 'le document';
    if (!window.confirm(
      `Supprimer ${targetKind}${targetName ? ` « ${targetName} »` : ''} ?\n\n`
      + 'Il sera retiré du dossier du patient. Cette action est définitive.'
    )) return;

    try {
      await this.api.deletePatientDocument(documentRef);
      this.patientDocuments.update((items) => items.filter((d) => d.documentRef !== documentRef));
    } catch {
      this.documentActionError.set('Impossible de supprimer le document.');
    }
  }

  formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} o`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} Ko`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
  }

  // ── Letters ───────────────────────────────────────────────────────────────

  openLetterCompose(): void {
    const todayIso = new Date().toISOString().slice(0, 10);
    this.letterForm.reset({ date: todayIso, templateIndex: '', subject: '', recipient: patientPostalAddress(this.patient()), content: '' });
    this.letterComposeError.set('');
    this.letterEmptyCodes.set([]);
    this.isLetterComposeOpen.set(true);
  }

  closeLetterCompose(): void {
    // Un courrier déjà commencé n'est gardé nulle part : on demande avant de le jeter.
    const draft = this.letterForm.getRawValue();
    const hasTypedText = this.letterForm.dirty
      && [draft.subject, draft.recipient, draft.content].some((value) => String(value ?? '').trim() !== '');
    if (hasTypedText && !window.confirm(
      'Abandonner ce courrier ?\n\nLe texte que vous avez saisi sera effacé. Cette action est définitive.'
    )) return;

    this.isLetterComposeOpen.set(false);
  }

  onLetterTemplateChange(index: string): void {
    const idx = Number(index);
    if (!Number.isFinite(idx)) return;
    const template = this.letterTemplates()[idx];
    if (!template) return;
    const values = letterCodeValues({
      today: new Date(),
      patient: this.patient(),
      practitioner: this.connectedProfile(),
      lastConsultationAt: this.lastConsultationAt(),
      consultation: {
        startedAt: this.editForm.controls.startedAtLocal.value,
        reasons: this.selectedReasonItems(),
        motif: this.htmlToPlain(this.motifMainHtml()),
        tests: this.htmlToPlain(this.testsHtml()),
        dysfunction: this.htmlToPlain(this.dysfunctionHtml()),
        treatments: this.htmlToPlain(this.treatmentsHtml()),
        remarks: this.htmlToPlain(this.remarksHtml())
      },
      invoice: this.billingState()
    });
    const subject = fillLetterCodes(template.title, values);
    const content = fillLetterCodes(template.content, values);
    this.letterForm.patchValue({ subject: subject.text.replace(/\s+/g, ' ').trim(), content: content.text });
    this.letterEmptyCodes.set([...new Set([...subject.empty, ...content.empty])]);
    this.letterComposeError.set('');
  }

  /** La consultation ouverte compte dès qu'elle est enregistrée, à la date affichée. */
  private lastConsultationAt(): string | null {
    const openId = this.mode() === 'edit' ? this.consultation()?.id ?? null : null;
    const dates = this.patientVisits().filter((visit) => visit.id !== openId).map((visit) => visit.startedAt);
    if (openId !== null) dates.push(this.editForm.controls.startedAtLocal.value);
    return dates.filter((date) => !Number.isNaN(Date.parse(date))).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  }

  private async renderLetterPdf(): Promise<Blob> {
    const [profile, offices] = await Promise.all([
      this.api.getMyUserProfile(),
      this.api.getOffices().catch(() => [] as Office[])
    ]);
    return this.buildLetterPdf(this.resolveOffice(offices), profile);
  }

  /** Montre le PDF dans un onglet ; rien n'est ajouté au dossier du patient. */
  async previewLetter(): Promise<void> {
    if (this.isSavingLetterPdf()) return;
    this.letterComposeError.set('');
    // Ouvert dès le clic : après un appel au serveur, le navigateur bloquerait l'onglet.
    const tab = window.open('about:blank', '_blank');
    if (!tab) {
      this.letterComposeError.set('Votre navigateur a bloqué l\'aperçu. Autorisez les fenêtres pour ce site, puis réessayez.');
      return;
    }
    this.isSavingLetterPdf.set(true);
    try {
      const url = URL.createObjectURL(await this.renderLetterPdf());
      tab.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      tab.close();
      this.letterComposeError.set('Impossible de préparer l\'aperçu du courrier.');
    } finally {
      this.isSavingLetterPdf.set(false);
    }
  }

  async saveLetterAsPdf(): Promise<void> {
    const patientId = this.patientId();
    if (!patientId || this.isSavingLetterPdf()) return;
    if (this.letterRemainingCodes().length > 0) {
      this.letterComposeError.set('Courrier non enregistré : remplacez d\'abord les codes signalés par votre texte, ou effacez-les.');
      return;
    }

    this.isSavingLetterPdf.set(true);
    this.letterComposeError.set('');

    try {
      const pdfBlob = await this.renderLetterPdf();
      const base64 = await this.blobToBase64(pdfBlob);
      const raw = this.letterForm.getRawValue();
      const subject = String(raw.subject ?? '').trim() || 'Courrier';
      const fileName = `${this.toSlug(this.patient()?.fullName ?? '')}_courrier_${this.toSlug(subject) || 'patient'}.pdf`;

      const consultationId = this.mode() === 'edit' ? (this.consultation()?.id ?? null) : null;
      const created = await this.api.createPatientDocument(patientId, {
        consultationId,
        officeId: this.officeId(),
        fileName,
        mimeType: 'application/pdf',
        sizeBytes: pdfBlob.size,
        title: subject,
        comment: `Courrier patient du ${this.formatShortDate(new Date().toISOString())}`,
        contentBase64: base64,
        documentType: 'letter'
      });

      this.patientDocuments.update((items) => [created, ...items]);
      this.isLetterComposeOpen.set(false);
    } catch {
      this.letterComposeError.set('Impossible de générer le PDF du courrier.');
    } finally {
      this.isSavingLetterPdf.set(false);
    }
  }

  private billingChoiceTimer: ReturnType<typeof setTimeout> | null = null;
  private billingChoiceQueue: Promise<void> = Promise.resolve();

  /** « Gratuite », motif et commentaire, tels qu'ils sont à l'écran. */
  private freeChoice(): { notBillable: boolean; freeReason?: FreeConsultationReason | ''; freeComment?: string } {
    return this.billingChoice() === 'free'
      ? { notBillable: true, freeReason: this.freeReason(), freeComment: this.freeComment().trim() }
      : { notBillable: false };
  }

  // Enregistre « gratuite » / « à facturer » sur la consultation. Sans consultation
  // enregistrée, le choix va au brouillon, puis part avec la création.
  // Un envoi à la fois : deux clics rapprochés ne peuvent pas arriver dans le désordre.
  private persistBillingChoice(): Promise<void> {
    this.cancelBillingChoiceTimer();
    if (!this.consultationId()) {
      this.scheduleSafetySave();
      return Promise.resolve();
    }
    this.billingChoiceState.set('saving');
    this.billingChoiceQueue = this.billingChoiceQueue.then(async () => {
      const id = this.consultationId();
      if (!id) return;
      try {
        await this.api.setConsultationNotBillable(id, this.freeChoice());
        this.billingChoiceState.set('saved');
      } catch (error) {
        this.billingChoiceState.set('error');
        this.saveError.set(apiErrorMessage(error, 'Le choix de facturation n\'a pas pu être enregistré. Réessayez.'));
      }
    });
    return this.billingChoiceQueue;
  }

  private cancelBillingChoiceTimer(): void {
    if (this.billingChoiceTimer !== null) clearTimeout(this.billingChoiceTimer);
    this.billingChoiceTimer = null;
  }

  /** Commentaire tapé il y a moins d'une seconde : envoyé sans attendre (champ quitté, écran fermé). */
  flushBillingChoice(): void {
    if (this.billingChoiceTimer !== null) void this.persistBillingChoice();
  }

  /** Un second clic sur le motif choisi le retire. */
  toggleFreeReason(reason: FreeConsultationReason): void {
    this.freeReason.update((current) => (current === reason ? '' : reason));
    void this.persistBillingChoice();
  }

  updateFreeComment(comment: string): void {
    this.freeComment.set(comment);
    this.billingChoiceState.set('idle');
    this.cancelBillingChoiceTimer();
    this.billingChoiceTimer = setTimeout(() => void this.persistBillingChoice(), 1000);
  }

  selectBillingChoice(choice: 'bill' | 'free'): void {
    this.billingChoice.set(choice);
    void this.persistBillingChoice();
    if (choice === 'bill') {
      if (this.paymentSplits().length === 0) this.addPaymentSplit();
    } else {
      this.paymentSplits.set([]);
    }
  }

  addPaymentSplit(): void {
    this.paymentSplits.update(splits => [
      ...splits,
      { id: this.createTempKey('split'), method: '', amount: '', bankName: '', chequeNumber: '', comment: '' }
    ]);
  }

  removePaymentSplit(id: string): void {
    // Une ligne encore vide se retire sans question ; une ligne remplie demande confirmation.
    const split = this.paymentSplits().find((s) => s.id === id);
    const amount = Number(String(split?.amount ?? '').replace(',', '.'));
    if (split && Number.isFinite(amount) && amount > 0 && !window.confirm(
      `Retirer ce règlement de ${this.formatAmount(amount)} €${split.method ? ` par ${split.method}` : ''} ?\n\n`
      + 'Rien n\'est encore enregistré : vous pourrez le saisir à nouveau.'
    )) return;

    this.paymentSplits.update(splits => splits.filter(s => s.id !== id));
  }

  updatePaymentSplitMethod(id: string, method: string): void {
    this.paymentSplits.update(splits => splits.map(s => s.id === id ? { ...s, method } : s));
  }

  updatePaymentSplitAmount(id: string, amount: string): void {
    this.paymentSplits.update(splits => splits.map(s => s.id === id ? { ...s, amount } : s));
  }

  updatePaymentSplitCheque(id: string, field: 'bankName' | 'chequeNumber' | 'comment', value: string): void {
    this.paymentSplits.update(splits => splits.map(s => s.id === id ? { ...s, [field]: value } : s));
  }

  onBillingServiceChange(serviceLabel: string): void {
    this.billingForm.controls.serviceLabel.setValue(serviceLabel.trim());
    const selected = this.billingServiceOptions().find((item) => item.label === serviceLabel.trim());
    if (selected) {
      this.billingForm.patchValue({ amountHt: selected.amountHt, tvaRate: selected.tvaRate });
    }
  }

  async generateInvoice(): Promise<void> {
    if (!this.canInvoiceConsultation()) return;
    // Lu avant d'enregistrer la consultation, qui recharge l'écran.
    const waiveRetrocession = this.waiveRetrocession();

    const patientId = this.patientId();
    if (!patientId || this.isGeneratingInvoice()) return;

    // Une facture émise ne se modifie plus : on refuse avant d'enregistrer quoi que ce soit.
    this.documentActionError.set('');
    if (this.billingForm.invalid) {
      const { lastName, quantity } = this.billingForm.controls;
      this.documentActionError.set(
        lastName.invalid ? 'Indiquez le nom du patient à écrire sur la facture.'
          : quantity.invalid ? 'Indiquez une quantité supérieure à 0.' : 'Les mentions supplémentaires sont trop longues.');
      // Le curseur va sur le champ à corriger, souvent plus haut que le bouton.
      document.getElementById(lastName.invalid ? 'cw-billing-last-name' : quantity.invalid ? 'cw-billing-quantity' : 'cw-billing-mentions')?.focus();
      return;
    }

    if (!String(this.editForm.controls.practitioner.value ?? '').trim() && this.practitioners().length > 0) {
      this.documentActionError.set('Choisissez le praticien de la consultation : la facture est établie à son nom.');
      return;
    }

    // Le serveur refuse un chèque sans banque ni numéro : on les demande avant d'enregistrer quoi que ce soit.
    const incomplete = this.paymentSplits().find((s) =>
      this.isChequeMethod(s.method) && this.parsePaymentAmount(s.amount) > 0 && (!s.bankName.trim() || !s.chequeNumber.trim()));
    if (incomplete) {
      const missingBank = !incomplete.bankName.trim();
      this.documentActionError.set(missingBank ? 'Indiquez la banque du chèque.' : 'Indiquez le numéro du chèque.');
      document.getElementById(`cw-split-${missingBank ? 'bank' : 'cheque'}-${incomplete.id}`)?.focus();
      return;
    }

    // In create mode, save the consultation first to get an ID
    if (this.mode() === 'create') {
      await this.createConsultation(false);
      if (!this.consultation()?.id) return;
    } else if (this.hasUnsavedEdits()) {
      // Le serveur établit la facture au nom du praticien enregistré : un changement en cours doit partir avant.
      await this.save({ close: false });
      if (this.hasUnsavedEdits()) {
        this.documentActionError.set('La consultation n\'a pas pu être enregistrée : la facture n\'a pas été créée. Réessayez.');
        return;
      }
    }

    this.isGeneratingInvoice.set(true);
    let createdInvoiceNumber = '';

    try {
      const offices = await this.api.getOffices();
      const office = this.resolveOffice(offices);
      if (!office) {
        this.documentActionError.set('Aucun cabinet actif trouvé pour appliquer le template de facture.');
        return;
      }
      const profile = await this.api.getMyUserProfile();
      const nowIso = new Date().toISOString();

      const raw = this.billingForm.getRawValue();
      const rawName = String(raw.documentName ?? '').trim() || 'Facture acquittée';
      const fileName = rawName.toLowerCase().endsWith('.pdf') ? rawName : `${rawName}.pdf`;
      const currency = String(office.devise ?? 'EUR').trim() || 'EUR';
      const totalAmount = this.billingTotalTtc();
      const serviceLabel = String(raw.serviceLabel ?? '').trim() || 'Consultation';
      const quantity = Number(raw.quantity ?? 1);
      const amountHt = Number(raw.amountHt ?? 0);
      const tvaRate = Number(raw.tvaRate ?? 0);
      const paymentComment = String(raw.internalComment ?? '').trim() || DEFAULT_PAYMENT_COMMENT;
      const payments: ConsultationPaymentEntry[] = this.paymentSplits()
        .filter(s => s.method && (parseFloat(String(s.amount).replace(',', '.')) || 0) > 0)
        .map(s => ({
          id: this.createTempKey('pay'),
          amount: parseFloat(String(s.amount).replace(',', '.')) || 0,
          currency,
          method: s.method,
          bankName: this.isChequeMethod(s.method) ? s.bankName.trim() : '',
          chequeNumber: this.isChequeMethod(s.method) ? s.chequeNumber.trim() : '',
          // Chèque : son propre commentaire (qui l'a signé). Le commentaire interne reste sur la facture.
          comment: this.isChequeMethod(s.method) ? s.comment.trim() : paymentComment,
          paidAt: nowIso
        }));
      const status = this.computePaymentStatus(totalAmount, payments);
      const primaryMethod = payments[0]?.method ?? PAYMENT_PENDING_LABEL;
      const consultationId = this.consultation()?.id ?? null;

      // Facture enregistrée d'abord : le serveur attribue le numéro (séquentiel,
      // sans trou), puis le PDF est construit avec ce même numéro.
      const { invoiceId, invoiceNumber, retrocession, issuer } = await this.api.createBillingInvoice({
        patientId,
        consultationId,
        officeId: office.id,
        amountCents: Math.round(totalAmount * 100),
        status: status === 'paid' ? 'payee' : 'impayee',
        paymentMethod: primaryMethod,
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
        payments: payments.map((p) => ({
          paidAt: p.paidAt, amountCents: Math.max(0, Math.round(p.amount * 100)), currency: p.currency,
          paymentMethod: p.method, bankName: p.bankName, chequeNumber: p.chequeNumber, notes: p.comment
        })),
        waiveRetrocession
      });

      // La facture existe : l'écran la montre tout de suite. Si le PDF échoue, un nouveau clic ne refacture pas.
      const showInvoice = (invoiceDocumentRef: string): void => {
        if (!consultationId) return;
        const newState: ConsultationBillingState = {
          consultationId,
          billingInvoiceId: invoiceId,
          invoiceNumber,
          totalAmount,
          currency,
          issuedAt: nowIso,
          internalComment: String(raw.internalComment ?? '').trim(),
          practitionerName: String(this.editForm.controls.practitioner.value ?? '').trim() || '-',
          invoiceDocumentRef,
          paymentStatus: status,
          payments,
          retrocession
        };
        this.billingState.set(newState);
        this.persistBillingState(newState);
      };
      showInvoice('');
      createdInvoiceNumber = invoiceNumber;

      const pdfBlob = this.pdfBuilder.buildConsultationInvoicePdf(
        { ...raw, paymentMethod: status === 'paid' ? primaryMethod : PAYMENT_PENDING_LABEL, payments },
        office,
        issuer ?? profile,
        nowIso,
        invoiceNumber,
        this.officeName()
      );
      const base64 = await this.blobToBase64(pdfBlob);

      const created = await this.api.createPatientDocument(patientId, {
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
      showInvoice(created.documentRef);
    } catch (error) {
      const invoiced = this.consultation();
      if (createdInvoiceNumber) {
        this.documentActionError.set(`La facture n° ${createdInvoiceNumber} est enregistrée, mais son PDF n'a pas pu être ajouté au dossier. Ne refacturez pas : « Visualiser la facture » le reconstruit.`);
      } else if (invoiced && error instanceof HttpErrorResponse && error.error?.code === 'CONSULTATION_ALREADY_INVOICED') {
        // Déjà facturée (autre écran, ou réponse perdue au premier envoi) : on affiche cette facture.
        const updated = { ...invoiced, billingInvoiceId: error.error.invoiceId };
        this.consultation.set(updated);
        await this.hydrateFromBillingState(updated);
        this.documentActionError.set(error.error.message);
      } else {
        this.documentActionError.set(apiErrorMessage(error, 'Impossible de générer la facture PDF.'));
      }
    } finally {
      this.isGeneratingInvoice.set(false);
    }
  }

  // ── Rétrocession de cette facture (exception au taux habituel) ─────────────

  readonly isEditingRetrocession = signal(false);
  readonly isSavingRetrocession = signal(false);
  readonly retrocessionError = signal('');
  readonly retrocessionForm = this.fb.nonNullable.group({
    percent: [0, [Validators.required, Validators.min(0), Validators.max(100)]],
    userId: [null as number | null]
  });

  /** Tous les praticiens du cabinet, sauf celui de la consultation. */
  readonly retrocessionCandidates = computed(() => {
    const own = String(this.billingState()?.practitionerName ?? '').trim();
    return this.practitioners().filter((p) => p.displayName !== own && p.username !== own);
  });

  editRetrocession(): void {
    const current = this.billingState()?.retrocession;
    this.retrocessionError.set('');
    this.retrocessionForm.reset({ percent: current?.percent ?? 0, userId: current?.userId ?? null });
    this.isEditingRetrocession.set(true);
  }

  async saveRetrocession(): Promise<void> {
    const { percent, userId } = this.retrocessionForm.getRawValue();
    await this.sendRetrocession({ percent: Number(percent), userId });
  }

  /** Retire la rétrocession de cette facture, ou la remet comme elle était. */
  async setRetrocessionWaived(waived: boolean): Promise<void> {
    await this.sendRetrocession({ waived });
  }

  private async sendRetrocession(change: Parameters<ApiService['setInvoiceRetrocession']>[1]): Promise<void> {
    const billing = this.billingState();
    if (!billing?.billingInvoiceId || this.isSavingRetrocession()) return;
    this.isSavingRetrocession.set(true);
    this.retrocessionError.set('');
    try {
      const retrocession = await this.api.setInvoiceRetrocession(billing.billingInvoiceId, change);
      this.billingState.set({ ...billing, retrocession });
      this.isEditingRetrocession.set(false);
    } catch (error) {
      this.retrocessionError.set(apiErrorMessage(error, 'La rétrocession n\'a pas pu être enregistrée. Réessayez.'));
    } finally {
      this.isSavingRetrocession.set(false);
    }
  }

  async cancelInvoice(): Promise<void> {
    if (!this.canCancelInvoice()) return;
    const billing = this.billingState();
    if (!billing) return;

    const invoiceLabel = String(billing.invoiceNumber ?? '').trim();
    if (!window.confirm(
      `Annuler la facture${invoiceLabel ? ` n° ${invoiceLabel}` : ''} de ${this.formatAmount(billing.totalAmount)} € ?\n\n`
      + 'Son PDF sera retiré du dossier du patient et les paiements enregistrés dessus seront effacés. '
      + 'La facture restera dans la comptabilité avec la mention « annulée ». Cette action est définitive.'
    )) return;

    this.documentActionError.set('');
    // Le serveur d'abord : s'il refuse (règlement remis en banque…), la facture et son PDF restent intacts.
    if (billing.billingInvoiceId != null) {
      try {
        await this.api.deleteBillingInvoice(billing.billingInvoiceId);
      } catch (error) {
        this.documentActionError.set(apiErrorMessage(error, 'Impossible d\'annuler la facture.'));
        return;
      }
    }

    const documentRef = String(billing.invoiceDocumentRef ?? '').trim();
    if (documentRef) {
      try {
        await this.api.deletePatientDocument(documentRef);
        this.patientDocuments.update((items) => items.filter((d) => d.documentRef !== documentRef));
      } catch {
        this.documentActionError.set('La facture est annulée, mais son PDF n\'a pas pu être retiré du dossier.');
      }
    }

    this.billingState.set(null);
    this.billingChoice.set(null);
    this.paymentSplits.set([]);
    this.clearPersistedBillingState();
  }

  /** Un clic ailleurs, ou sur une action du menu, le referme. */
  @HostListener('document:click')
  onDocumentClick(): void {
    this.isInvoiceMenuOpen.set(false);
  }

  closeInvoiceMenu(event: Event, toggle: HTMLElement): void {
    if (!this.isInvoiceMenuOpen()) return;
    event.stopPropagation();
    this.isInvoiceMenuOpen.set(false);
    toggle.focus();
  }

  /** Affiche la facture dans le lecteur PDF du navigateur, dans un nouvel onglet. */
  async viewInvoice(): Promise<void> {
    const billing = this.billingState();
    if (!billing) return;
    this.documentActionError.set('');
    // Ouvert dès le clic : après un appel au serveur, le navigateur bloquerait l'onglet.
    const tab = window.open('about:blank', '_blank');
    if (!tab) {
      this.documentActionError.set('Votre navigateur a bloqué l’ouverture de la facture. Autorisez les fenêtres pour ce site, ou choisissez « Télécharger la facture ».');
      return;
    }
    const doc = this.patientDocuments().find((d) => d.documentRef === billing.invoiceDocumentRef);
    if (doc) await this.openDocument(doc, tab);
    else await this.useRegeneratedInvoice(billing.billingInvoiceId, tab);
    if (this.documentActionError()) tab.close();
  }

  async downloadInvoice(): Promise<void> {
    const billing = this.billingState();
    if (!billing) return;
    this.documentActionError.set('');
    const doc = this.patientDocuments().find((d) => d.documentRef === billing.invoiceDocumentRef);
    if (doc) await this.downloadDocument(doc);
    else await this.useRegeneratedInvoice(billing.billingInvoiceId, 'download');
  }

  async sendInvoice(): Promise<void> {
    const billing = this.billingState();
    if (!billing) return;
    const doc = this.patientDocuments().find((d) => d.documentRef === billing.invoiceDocumentRef);
    if (doc) {
      await this.sendDocument(doc, 'votre facture');
    } else {
      await this.useRegeneratedInvoice(billing.billingInvoiceId, 'email');
    }
  }

  // Facture sans PDF enregistré (reprise de WebOsteo, par exemple) : reconstruite depuis ses données.
  // Avec un onglet, elle s'y affiche.
  private async useRegeneratedInvoice(invoiceId: number | null, target: 'download' | 'email' | Window): Promise<void> {
    if (invoiceId == null) {
      this.documentActionError.set('Facture introuvable dans les documents.');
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
      if (target === 'email') {
        await this.email.compose(patient, `votre facture ${invoice.invoiceNumber || ''}`.trim(), `facture-${invoice.invoiceNumber || invoiceId}.pdf`, blob, 'application/pdf', invoice);
        return;
      }
      const url = URL.createObjectURL(blob);
      if (target === 'download') {
        const link = document.createElement('a');
        link.href = url;
        link.download = `facture-${invoice.invoiceNumber || invoiceId}.pdf`;
        link.click();
      } else {
        target.location.href = url;
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      this.documentActionError.set(apiErrorMessage(error, 'Impossible de générer la facture PDF.'));
    }
  }

  formatAmount(amount: number): string {
    return this.formatAmountFr(amount);
  }

  /** Banque, numéro et commentaire d'un chèque, sous son montant. */
  chequeDetails(payment: ConsultationPaymentEntry): string {
    const comment = payment.comment === DEFAULT_PAYMENT_COMMENT ? '' : payment.comment;
    return [payment.bankName, payment.chequeNumber && `n°\u00a0${payment.chequeNumber}`, comment].filter(Boolean).join(' · ');
  }

  // ── Payment ───────────────────────────────────────────────────────────────

  async openPaymentModal(paymentId: string | null = null): Promise<void> {
    const billing = this.billingState();
    if (!billing) return;
    this.editingPaymentId.set(paymentId);
    if (paymentId) {
      const payment = billing.payments.find((p) => p.id === paymentId);
      if (payment) {
        this.paymentForm.reset({
          amount: String(payment.amount),
          method: payment.method,
          bankName: payment.bankName,
          chequeNumber: payment.chequeNumber,
          comment: payment.comment,
          paidAtLocal: this.toDateTimeLocal(payment.paidAt)
        });
      }
    } else {
      this.paymentForm.reset({ amount: '', method: '', bankName: '', chequeNumber: '', comment: '', paidAtLocal: this.toDateTimeLocal(new Date().toISOString()) });
    }
    this.documentActionError.set('');
    this.isPaymentModalOpen.set(true);
  }

  closePaymentModal(forceClose = false): void {
    if (!forceClose && this.paymentForm.dirty && !window.confirm('Fermer sans enregistrer ?\n\nCe que vous avez saisi sera perdu.')) return;
    this.isPaymentModalOpen.set(false);
  }

  async savePayment(): Promise<void> {
    if (!this.canManagePayments()) return;
    const billing = this.billingState();
    const paymentId = this.editingPaymentId();
    if (!billing || this.isSavingPayment()) return;

    const raw = this.paymentForm.getRawValue();
    const amount = this.parsePaymentAmount(raw.amount);
    const method = String(raw.method ?? '').trim();
    const bankName = String(raw.bankName ?? '').trim();
    const chequeNumber = String(raw.chequeNumber ?? '').trim();
    const comment = String(raw.comment ?? '').trim();
    const isCheque = this.isChequeMethod(method);
    const paidAt = this.fromDateTimeLocal(raw.paidAtLocal);

    if (!method || amount <= 0 || !paidAt || (isCheque && (!bankName || !chequeNumber))) {
      // Rien n'est envoyé (comme avant), mais on dit pourquoi et on place le curseur sur le champ à compléter.
      const [fieldId, message] = !method ? ['cw-payment-method', 'Choisissez un moyen de paiement.']
        : isCheque && !bankName ? ['cw-payment-bank', 'Indiquez la banque du chèque.']
        : isCheque && !chequeNumber ? ['cw-payment-cheque', 'Indiquez le numéro du chèque.']
        : amount <= 0 ? ['cw-payment-amount', 'Indiquez un montant supérieur à 0\u00a0€.']
        : ['cw-payment-date', 'Indiquez la date du paiement.'];
      this.documentActionError.set(message);
      const host = document.getElementById(fieldId);
      const target = host?.matches('input, select') ? host : host?.querySelector<HTMLElement>('button, input');
      target?.focus();
      return;
    }

    const nextPayments = paymentId
      ? billing.payments.map((e) => e.id === paymentId
          ? { ...e, amount, method, bankName: isCheque ? bankName : '', chequeNumber: isCheque ? chequeNumber : '', comment, paidAt }
          : e)
      : [...billing.payments, { id: this.createTempKey('pay'), amount, currency: billing.currency, method, bankName: isCheque ? bankName : '', chequeNumber: isCheque ? chequeNumber : '', comment, paidAt }];

    this.isSavingPayment.set(true);
    this.documentActionError.set('');

    try {
      const invoiceId = Number(billing.billingInvoiceId);
      if (Number.isInteger(invoiceId) && invoiceId > 0) {
        const invoice = await this.api.updateBillingInvoicePayments(invoiceId, {
          payments: nextPayments.map((e) => ({
            paidAt: e.paidAt, amountCents: Math.max(0, Math.round(e.amount * 100)),
            currency: e.currency, paymentMethod: e.method, bankName: e.bankName, chequeNumber: e.chequeNumber, notes: String(e.comment ?? '').trim()
          }))
        });
        const updatedState = this.mapInvoiceToState(billing.consultationId, billing.practitionerName, billing.invoiceDocumentRef, invoice);
        this.billingState.set(updatedState);
        this.persistBillingState(updatedState);
      } else {
        const updatedState = { ...billing, payments: nextPayments, paymentStatus: this.computePaymentStatus(billing.totalAmount, nextPayments) };
        this.billingState.set(updatedState);
        this.persistBillingState(updatedState);
      }
      this.closePaymentModal(true);
    } catch (error) {
      this.documentActionError.set(apiErrorMessage(error, 'Impossible de mettre à jour le paiement.'));
    } finally {
      this.isSavingPayment.set(false);
    }
  }

  async deletePayment(paymentId: string): Promise<void> {
    if (!this.canManagePayments()) return;
    const billing = this.billingState();
    if (!billing || this.isSavingPayment()) return;

    const payment = billing.payments.find((p) => p.id === paymentId);
    if (!window.confirm(
      (payment
        ? `Supprimer le paiement de ${this.formatAmount(payment.amount)} €${payment.method ? ` par ${payment.method}` : ''} ?`
        : 'Supprimer ce paiement ?')
      + '\n\nLa facture ne sera plus comptée comme réglée pour ce montant. Cette action est définitive.'
    )) return;

    const nextPayments = billing.payments.filter((p) => p.id !== paymentId);
    this.isSavingPayment.set(true);
    try {
      const invoiceId = Number(billing.billingInvoiceId);
      if (Number.isInteger(invoiceId) && invoiceId > 0) {
        const invoice = await this.api.updateBillingInvoicePayments(invoiceId, {
          payments: nextPayments.map((e) => ({
            paidAt: e.paidAt, amountCents: Math.max(0, Math.round(e.amount * 100)),
            currency: e.currency, paymentMethod: e.method, bankName: e.bankName, chequeNumber: e.chequeNumber, notes: String(e.comment ?? '').trim()
          }))
        });
        const updated = this.mapInvoiceToState(billing.consultationId, billing.practitionerName, billing.invoiceDocumentRef, invoice);
        this.billingState.set(updated);
        this.persistBillingState(updated);
      } else {
        const updated = { ...billing, payments: nextPayments, paymentStatus: this.computePaymentStatus(billing.totalAmount, nextPayments) };
        this.billingState.set(updated);
        this.persistBillingState(updated);
      }
    } catch (error) {
      this.documentActionError.set(apiErrorMessage(error, 'Impossible de supprimer le paiement.'));
    } finally {
      this.isSavingPayment.set(false);
    }
  }

  isChequeSelected(): boolean {
    return this.isChequeMethod(String(this.paymentForm.controls.method.value ?? '').trim());
  }

  // ── Private: Load ─────────────────────────────────────────────────────────

  private async load(): Promise<void> {
    const patientId = this.patientId();
    if (!patientId) {
      this.loadError.set('Patient introuvable.');
      this.isLoading.set(false);
      return;
    }

    this.isLoading.set(true);
    this.loadError.set('');

    try {
      const [patient, consultations, documents, preferences] = await Promise.all([
        this.api.getPatientDetail(patientId),
        this.api.getPatientConsultations(patientId),
        this.api.getPatientDocuments(patientId),
        this.api.getMyAgendaPreferences()
      ]);

      this.patient.set(patient);
      // « Courrier » de la fiche patient : le nouveau courrier est déjà ouvert, à l'adresse du patient.
      if (this.activeTab() === 'courriers' && this.route.snapshot.queryParamMap.get('nouveau') === '1') this.openLetterCompose();
      this.patientVisits.set(consultations.filter((item) => item.type === 'consultation'));
      this.populateBillingForm();
      this.patientDocuments.set(documents);
      this.preferences.set(preferences);

      await this.loadContext();

      if (this.mode() === 'edit') {
        const consultationId = this.consultationId();
        const consultation = consultations.find((c) => c.id === consultationId) ?? null;
        if (!consultation) throw new Error('Consultation introuvable.');
        this.hydrateFromRecord(consultation);
        void this.hydrateFromBillingState(consultation);
      } else {
        await this.hydrateCreateMode();
      }
    } catch {
      this.loadError.set('Impossible de charger les données de la consultation.');
    } finally {
      this.isLoading.set(false);
      this.cdr.detectChanges();
      if (!this.loadError()) {
        queueMicrotask(() => {
          this.hydrateEditors();
          this.startAutosave();
          // Armé après le remplissage initial : seules les saisies de l'utilisateur déclenchent le brouillon.
          queueMicrotask(() => { this.safetySaveArmed = true; this.markSaved(); });
        });
      }
    }
  }

  private async followOfficeChange(): Promise<void> {
    let requested: number | null;
    do {
      requested = this.authService.activeOfficeId();
      await this.loadContext();
    } while (requested !== this.authService.activeOfficeId());
    if (this.officeId() !== requested) return; // chargement échoué : on reste sur le cabinet précédent

    // Le praticien choisi est gardé s'il travaille aussi dans ce cabinet ; sinon, retour à la personne connectée.
    this.draftPractitioner.set('');
    if (!this.selectedPractitioner()) this.applyDefaultPractitioner(true);
    const profile = String(this.editForm.controls.profile.value ?? '').trim();
    this.setProfile(this.profileOptions().includes(profile) ? profile : this.profileOptions()[0] ?? '');
    this.scheduleSafetySave();
  }

  private async loadContext(officeId?: number): Promise<void> {
    if (this.loadContextPromise) return this.loadContextPromise;

    this.isLoadingContext.set(true);
    this.loadContextPromise = (async () => {
      try {
        const preferredOfficeId = officeId ?? this.resolvePreferredOfficeId();
        const context: ConsultationContextPayload = await this.api.getConsultationContext(preferredOfficeId);
        this.officeId.set(context.officeId ?? null);
        this.officeName.set(context.officeName ?? null);
        this.practitioners.set(Array.isArray(context.practitioners) ? context.practitioners : []);
        this.officeProfiles.set(Array.isArray(context.profiles) ? context.profiles : []);
        this.userDefaultService.set(String(context.defaultService ?? '').trim());
        if (this.mode() === 'create') this.applyDefaultPractitioner();
        if (Array.isArray(context.paymentMethods)) {
          const serviceOptions = (context.serviceTypes ?? [])
            .map((item) => ({ label: String(item.label ?? '').trim(), amountHt: Number(item.amountHt) || 0, tvaRate: Number(item.vatRate) || 0, isChild: item.isChild === true }))
            .filter((item) => Boolean(item.label));
          this.billingServiceOptions.set(serviceOptions);
          this.billingPaymentMethodOptions.set(context.paymentMethods.map((m) => String(m ?? '').trim()).filter(Boolean));
          this.applyBillingDefaults();
        } else {
          await this.loadBillingCatalog(context.officeId ?? preferredOfficeId ?? null);
        }
        await this.loadLetterTemplates(context.officeId ?? preferredOfficeId ?? null);
      } catch {
        // Non-fatal: workspace still functional without full context.
      } finally {
        this.isLoadingContext.set(false);
        this.loadContextPromise = null;
      }
    })();
    return this.loadContextPromise;
  }

  private async loadBillingCatalog(contextOfficeId: number | null): Promise<void> {
    try {
      const offices = await this.api.getOffices();
      const office = offices.find((o) => o.id === contextOfficeId) ?? offices[0] ?? null;
      if (!office) return;
      const serviceOptions = (office.serviceTypes ?? [])
        .map((item) => ({ label: String(item.label ?? '').trim(), amountHt: Number(item.amountHt) || 0, tvaRate: Number(item.vatRate) || 0, isChild: item.isChild === true }))
        .filter((item) => Boolean(item.label));
      const paymentMethods = (office.paymentMethods ?? [])
        .filter((m) => m.isActive)
        .map((m) => String(m.label ?? '').trim())
        .filter(Boolean);
      this.billingServiceOptions.set(serviceOptions);
      this.billingPaymentMethodOptions.set(paymentMethods);
      this.applyBillingDefaults();
    } catch {
      // Ignore — billing catalog not critical.
    }
  }

  private async loadLetterTemplates(contextOfficeId: number | null): Promise<void> {
    try {
      const [offices, profile] = await Promise.all([this.api.getOffices(), this.api.getMyUserProfile().catch(() => null)]);
      this.connectedProfile.set(profile);
      const office = offices.find((o) => o.id === contextOfficeId) ?? null;
      const patientTemplates = (office?.patientLetterTemplates ?? [])
        .filter((t) => Boolean(String(t?.title ?? '').trim()))
        .map((t): OfficePatientLetterTemplate => ({ kind: 'patient-template', title: String(t.title ?? '').trim(), content: String(t.content ?? '').trim() }));
      const reminder = office?.paymentReminderLetterTemplate;
      this.letterTemplates.set([...patientTemplates, {
        kind: 'payment-reminder',
        title: String(reminder?.title ?? '').trim() || DEFAULT_PAYMENT_REMINDER_LETTER_TITLE,
        content: String(reminder?.content ?? '').trim() || DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT
      }]);
    } catch { /* non-fatal */ }
  }

  private hydrateFromRecord(consultation: ConsultationRecord): void {
    this.consultation.set(consultation);
    this.autosaveState.set('idle');
    this.lastSavedAt.set(null);
    this.reasonSelections.set({});
    this.pendingDocuments.set([]);
    this.motifMainHtml.set(consultation.motifMainHtml);
    this.testsHtml.set(consultation.testsHtml);
    this.dysfunctionHtml.set(consultation.dysfunctionHtml);
    this.schemaHtml.set(consultation.schemaHtml);
    this.treatmentsHtml.set(consultation.treatmentsHtml);
    this.remarksHtml.set(consultation.remarksHtml);
    this.editForm.reset({
      startedAtLocal: this.toDateTimeLocal(consultation.startedAt),
      practitioner: consultation.practitioner,
      title: consultation.title,
      important: consultation.important,
      heightCm: consultation.heightCm != null ? String(consultation.heightCm) : '',
      weightKg: consultation.weightKg != null ? String(consultation.weightKg) : '',
      evaBefore: consultation.evaBefore,
      evaAfter: consultation.evaAfter,
      profile: consultation.profile || 'Adulte'
    });
    this.hydrateReasonsFromRecord(consultation.reasonItems);
    if (this.schemaHtml().trim()) this.isSchemaExpanded.set(true);
  }

  private async hydrateCreateMode(): Promise<void> {
    const patientId = this.patientId();
    if (!patientId) return;

    this.creationKey = this.createTempKey('seance');
    this.draftAlreadySaved.set(false);
    const defaultProfile = this.profileOptions()[0] ?? '';
    const nowIso = new Date().toISOString();
    this.editForm.reset({
      startedAtLocal: this.toDateTimeLocal(nowIso),
      practitioner: this.getDefaultPractitioner(),
      title: '',
      important: false,
      heightCm: '',
      weightKg: '',
      evaBefore: 0,
      evaAfter: 0,
      profile: defaultProfile
    });
    this.setProfile(defaultProfile);

    try {
      const draft = await this.api.getNewConsultationDraft(patientId);
      if (draft?.payload) {
        const payload = draft.payload;
        if (payload.creationKey) this.creationKey = payload.creationKey;
        this.draftAlreadySaved.set(draft.savedConsultationId != null);
        this.draftPractitioner.set(payload.practitioner);
        const draftStartedAt = this.fromDateTimeLocal(this.toDateTimeLocal(payload.startedAt)) ?? payload.startedAt;
        this.editForm.reset({
          startedAtLocal: this.toDateTimeLocal(draftStartedAt),
          practitioner: payload.practitioner,
          title: payload.title,
          important: payload.important,
          heightCm: payload.heightCm != null ? String(payload.heightCm) : '',
          weightKg: payload.weightKg != null ? String(payload.weightKg) : '',
          evaBefore: payload.evaBefore,
          evaAfter: payload.evaAfter,
          profile: payload.profile || defaultProfile
        });
        // Brouillon commencé dans un autre cabinet : la liste des praticiens est celle de ce cabinet.
        if (payload.officeId && payload.officeId !== this.officeId()) await this.loadContext(payload.officeId);
        this.setProfile(payload.profile || defaultProfile);
        this.hydrateReasonsFromRecord(payload.reasonItems ?? []);
        this.motifMainHtml.set(payload.motifMainHtml ?? '');
        this.testsHtml.set(payload.testsHtml ?? '');
        this.dysfunctionHtml.set(payload.dysfunctionHtml ?? '');
        this.schemaHtml.set(payload.schemaHtml ?? '');
        this.treatmentsHtml.set(payload.treatmentsHtml ?? '');
        this.remarksHtml.set(payload.remarksHtml ?? '');
        if (payload.notBillable) this.restoreFreeChoice(payload);
        else if (payload.notBillable === false) {
          this.billingChoice.set('bill');
          if (this.paymentSplits().length === 0) this.addPaymentSplit();
        }
        this.pendingDocuments.set(
          (payload.consultationDocuments ?? []).map((doc) => ({
            tempKey: this.createTempKey('draft-doc'),
            documentRef: doc.documentRef || this.createDocumentRef(),
            fileName: doc.fileName, mimeType: doc.mimeType, sizeBytes: doc.sizeBytes,
            title: doc.title, comment: doc.comment, contentBase64: doc.contentBase64, documentType: doc.documentType
          }))
        );
        // Le serveur renvoie une heure UTC sans fuseau (« 2026-12-08 17:23:00 ») : on le précise,
        // sinon le brouillon paraît vieux d'une ou deux heures.
        const rawUpdatedAt = String(draft.updatedAt ?? '');
        const isoUpdatedAt = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(rawUpdatedAt)
          ? `${rawUpdatedAt.replace(' ', 'T')}Z`
          : rawUpdatedAt;
        const updatedAtMs = Number(new Date(isoUpdatedAt));
        if (!Number.isNaN(updatedAtMs)) {
          this.lastSavedAt.set(updatedAtMs);
          this.autosaveState.set('saved');
          this.restoredDraftAt.set(updatedAtMs);
        }
      }
    } catch { /* Draft loading is non-blocking */ }
  }

  private async hydrateFromBillingState(consultation: ConsultationRecord): Promise<void> {
    const consultationId = Number(consultation.id);
    if (!Number.isInteger(consultationId) || consultationId <= 0) return;

    const billingInvoiceId = Number(consultation.billingInvoiceId);
    const hasInvoice = Number.isInteger(billingInvoiceId) && billingInvoiceId > 0;

    if (hasInvoice) {
      try {
        const invoice = await this.api.getBillingInvoice(billingInvoiceId);
        const invoiceDocumentRef = this.resolveInvoiceDocumentRef(consultationId, invoice.issuedAt);
        const state = this.mapInvoiceToState(consultationId, consultation.practitioner || '-', invoiceDocumentRef, invoice);
        this.billingState.set(state);
        this.billingChoice.set('bill');
        return;
      } catch { /* fallback to localStorage */ }
    }

    const persisted = this.readPersistedBillingState();
    // Sans facture en cours côté serveur, un état gardé ici avec une facture date d'avant son annulation.
    if (persisted && (hasInvoice || persisted.billingInvoiceId == null)) {
      this.billingState.set(persisted);
      this.billingChoice.set('bill');
    } else if (consultation.notBillable) {
      this.restoreFreeChoice(consultation);
    }
  }

  private restoreFreeChoice(saved: { freeReason?: FreeConsultationReason | ''; freeComment?: string }): void {
    this.billingChoice.set('free');
    this.freeReason.set(saved.freeReason ?? '');
    this.freeComment.set(saved.freeComment ?? '');
  }

  // ── Private: Create/Save consultation ─────────────────────────────────────

  /** Même clé à chaque essai d'enregistrement de cette séance, brouillon repris compris : le serveur reconnaît un second envoi. */
  private creationKey = '';

  private async createConsultation(navigateOnSuccess: boolean): Promise<void> {
    const patientId = this.patientId();
    if (!patientId || this.editForm.invalid || this.isSaving()) return;

    this.isSaving.set(true);
    this.isCreating.set(true);
    this.saveError.set('');
    this.autosaveState.set('idle');

    const sentChoice = JSON.stringify(this.freeChoice());
    try {
      const created = await this.api.createPatientConsultation(patientId, this.buildCreatePayload());
      this.consultation.set(created);
      this.lastSavedAt.set(Date.now());
      this.autosaveState.set('saved');
      this.pendingDocuments.set([]);

      const [docs] = await Promise.all([
        this.api.getPatientDocuments(patientId),
        this.api.deleteNewConsultationDraft(patientId).catch(() => { /* non-blocking */ })
      ]);
      this.patientDocuments.set(docs);

      // La consultation existe désormais : l'écran passe en modification, pour qu'un
      // second « Enregistrer » la mette à jour au lieu d'en créer une deuxième.
      this.cancelSafetySave();
      this.restoredDraftAt.set(null);
      this.consultationId.set(created.id);
      // Motif ou commentaire changé pendant l'enregistrement.
      if (JSON.stringify(this.freeChoice()) !== sentChoice) await this.persistBillingChoice();
      this.markSaved();
      // L'onglet affiché (?onglet=…) reste dans l'adresse ; « premiere » n'a plus lieu d'être.
      this.location.replaceState(`/patients/${patientId}/consultations/${created.id}`, this.tabQuery());

      if (navigateOnSuccess) this.goBack();
    } catch (error) {
      this.autosaveState.set('idle');
      this.saveError.set(error instanceof HttpErrorResponse && error.error?.code === 'PRACTITIONER_INVOICED'
        ? error.error.message
        : 'La consultation n\'a pas pu être enregistrée. Vérifiez votre connexion, puis réessayez.');
    } finally {
      this.isCreating.set(false);
      this.isSaving.set(false);
    }
  }

  private async persistDraft(options?: { manual?: boolean; silent?: boolean }): Promise<void> {
    const isManual = options?.manual === true;
    const isSilent = options?.silent === true;
    if (this.mode() !== 'create') return;
    const patientId = this.patientId();
    if (!patientId || this.editForm.invalid) return;
    if (!this.hasDraftChanges()) return;
    if (this.isPersistingDraft) { this.pendingDraftSave = true; return; }

    this.isPersistingDraft = true;
    this.autosaveState.set('saving');
    try {
      await this.api.saveNewConsultationDraft(patientId, this.buildCreatePayload());
      this.lastSavedAt.set(Date.now());
      this.autosaveState.set('saved');
      if (isManual) {
        this.showToast('Brouillon enregistré', { force: true });
      } else if (!isSilent) {
        this.showToast('Brouillon enregistré automatiquement');
      }
    } catch {
      this.autosaveState.set('error');
    } finally {
      this.isPersistingDraft = false;
      if (this.pendingDraftSave) {
        this.pendingDraftSave = false;
        void this.persistDraft();
      }
    }
  }

  // ── Private: Build payloads ───────────────────────────────────────────────

  private buildCreatePayload(): CreatePatientConsultationPayload {
    const raw = this.editForm.getRawValue();
    return {
      creationKey: this.creationKey,
      startedAt: this.fromDateTimeLocal(raw.startedAtLocal) ?? new Date().toISOString(),
      practitioner: raw.practitioner,
      title: raw.title,
      important: raw.important,
      heightCm: this.parseNullableNumber(raw.heightCm),
      weightKg: this.parseNullableNumber(raw.weightKg),
      evaBefore: Number(raw.evaBefore) || 0,
      evaAfter: Number(raw.evaAfter) || 0,
      profile: raw.profile,
      reasonItems: this.selectedReasonItems(),
      motifMainHtml: this.motifMainHtml(),
      testsHtml: this.testsHtml(),
      dysfunctionHtml: this.dysfunctionHtml(),
      schemaHtml: this.schemaHtml(),
      treatmentsHtml: this.treatmentsHtml(),
      remarksHtml: this.remarksHtml(),
      officeId: this.officeId(),
      // « À facturer » part aussi : la séance déjà enregistrée depuis ce brouillon peut être restée gratuite.
      ...(this.billingChoice() ? this.freeChoice() : {}),
      consultationDocuments: this.pendingDocuments().map((doc) => ({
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

  private buildUpdatePayload(active: ConsultationRecord): ConsultationUpdatePayload {
    const raw = this.editForm.getRawValue();
    return {
      startedAt: this.fromDateTimeLocal(raw.startedAtLocal) ?? active.startedAt,
      practitioner: raw.practitioner,
      title: raw.title,
      important: raw.important,
      heightCm: this.parseNullableNumber(raw.heightCm),
      weightKg: this.parseNullableNumber(raw.weightKg),
      evaBefore: Number(raw.evaBefore) || 0,
      evaAfter: Number(raw.evaAfter) || 0,
      profile: raw.profile,
      reasonItems: this.selectedReasonItems(),
      motifMainHtml: this.motifMainHtml(),
      testsHtml: this.testsHtml(),
      dysfunctionHtml: this.dysfunctionHtml(),
      schemaHtml: this.schemaHtml(),
      treatmentsHtml: this.treatmentsHtml(),
      remarksHtml: this.remarksHtml()
    };
  }

  private hasDraftChanges(): boolean {
    return this.editForm.dirty
      || Boolean(this.motifMainHtml().trim())
      || Boolean(this.testsHtml().trim())
      || Boolean(this.dysfunctionHtml().trim())
      || Boolean(this.schemaHtml().trim())
      || Boolean(this.treatmentsHtml().trim())
      || Boolean(this.remarksHtml().trim())
      || this.pendingDocuments().length > 0
      || this.billingChoice() !== null
      || this.selectedReasonItems().length > 0;
  }

  private hasChanges(active: ConsultationRecord): boolean {
    return JSON.stringify(this.buildUpdatePayload(active)) !== JSON.stringify({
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
      dysfunctionHtml: active.dysfunctionHtml,
      schemaHtml: active.schemaHtml,
      treatmentsHtml: active.treatmentsHtml,
      remarksHtml: active.remarksHtml
    } satisfies ConsultationUpdatePayload);
  }

  // ── Private: Editors ───────────────────────────────────────────────────────

  private getEditorElement(section: ConsultationEditorSection): HTMLDivElement | null {
    if (section === 'motifMainHtml') return this.motifMainEditorRef()?.nativeElement ?? null;
    if (section === 'testsHtml') return this.testsEditorRef()?.nativeElement ?? null;
    if (section === 'dysfunctionHtml') return this.dysfunctionEditorRef()?.nativeElement ?? null;
    if (section === 'treatmentsHtml') return this.treatmentsEditorRef()?.nativeElement ?? null;
    if (section === 'remarksHtml') return this.remarksEditorRef()?.nativeElement ?? null;
    return null;
  }

  private hydrateEditors(): void {
    const set = (section: ConsultationEditorSection, html: string) => {
      const el = this.getEditorElement(section);
      if (el) el.innerHTML = this.htmlSanitizer.sanitize(html || '');
    };
    set('motifMainHtml', this.motifMainHtml());
    set('testsHtml', this.testsHtml());
    set('dysfunctionHtml', this.dysfunctionHtml());
    set('treatmentsHtml', this.treatmentsHtml());
    set('remarksHtml', this.remarksHtml());
  }

  // ── Private: Autosave ─────────────────────────────────────────────────────

  private startAutosave(): void {
    this.stopAutosave();
    this.autosaveNowTick.set(Date.now());
    const intervalMs = this.getAutosaveIntervalMs();
    if (intervalMs === null) {
      if (this.mode() === 'create') {
        // Pas d'enregistrement périodique réglé : le filet de sécurité du brouillon reste actif.
        if (this.autosaveState() === 'disabled') this.autosaveState.set('idle');
        this.autosaveStatusTimer = setInterval(() => this.autosaveNowTick.set(Date.now()), 1000);
        return;
      }
      this.autosaveState.set('disabled');
      return;
    }
    if (this.autosaveState() !== 'saved') this.autosaveState.set('idle');
    this.autosaveStatusTimer = setInterval(() => this.autosaveNowTick.set(Date.now()), 1000);
    this.autosaveTimer = setInterval(() => {
      if (this.mode() === 'edit' && !this.consultation()) return;
      void this.save({ close: false, isAutoSave: true });
    }, intervalMs);
  }

  private stopAutosave(): void {
    if (this.autosaveTimer !== null) { clearInterval(this.autosaveTimer); this.autosaveTimer = null; }
    if (this.autosaveStatusTimer !== null) { clearInterval(this.autosaveStatusTimer); this.autosaveStatusTimer = null; }
  }

  private getAutosaveIntervalMs(): number | null {
    const freq = this.preferences()?.patientAutoSaveFrequency ?? 'Jamais';
    if (freq === 'Toutes les 2 minutes') return 2 * 60 * 1000;
    if (freq === 'Toutes les 5 minutes') return 5 * 60 * 1000;
    if (freq === 'Toutes les 10 minutes') return 10 * 60 * 1000;
    return null;
  }

  // ── Private: Hydration helpers ────────────────────────────────────────────

  private hydrateReasonsFromRecord(reasonItems: ConsultationReasonItem[]): void {
    const next: Record<string, ConsultationReasonSelection> = {};
    for (const item of reasonItems ?? []) {
      const label = String(item?.label ?? '').trim();
      if (!label) continue;
      next[label] = { checked: true, value: String(item?.value ?? ''), important: Boolean(item?.important) };
    }
    this.reasonSelections.set(next);
  }

  private applyDefaultPractitioner(force = false): void {
    const current = String(this.editForm.controls.practitioner.value ?? '').trim();
    if (!force && current) return;
    this.editForm.controls.practitioner.setValue(this.getDefaultPractitioner());
  }

  /** La personne connectée, si elle est praticienne du cabinet ; sinon c'est à elle de choisir. */
  private getDefaultPractitioner(): string {
    const username = this.authService.username().trim().toLowerCase();
    const own = this.practitioners().find((p) => p.username.trim().toLowerCase() === username);
    return own ? this.practitionerLabel(own) : '';
  }

  /**
   * Prestation proposée tant que l'utilisateur n'en a pas choisi une : celle liée au
   * profil de la consultation, sinon le tarif enfant pour un patient mineur, sinon la
   * prestation par défaut du praticien, sinon la première.
   */
  private applyBillingDefaults(): void {
    if (this.billingForm.controls.serviceLabel.dirty) return;
    const options = this.billingServiceOptions();
    const profileName = String(this.editForm.controls.profile.value ?? '').trim();
    const linkedLabel = String(this.officeProfiles().find((p) => p.name === profileName)?.serviceLabel ?? '').trim();
    const selected = (linkedLabel ? options.find((o) => o.label === linkedLabel) : undefined)
      ?? (this.isPatientMinor() ? options.find((o) => o.isChild) : undefined)
      ?? options.find((o) => o.label === this.userDefaultService())
      ?? options[0];
    if (selected) {
      this.billingForm.patchValue({ serviceLabel: selected.label, amountHt: selected.amountHt, tvaRate: selected.tvaRate });
    }
  }

  /** Moins de 18 ans à la date de la consultation ; faux si la date de naissance est inconnue. */
  private isPatientMinor(): boolean {
    const birth = new Date(String(this.patient()?.birthDate ?? ''));
    if (Number.isNaN(birth.getTime())) return false;
    const majority = new Date(birth);
    majority.setFullYear(birth.getFullYear() + 18);
    const consultationDate = new Date(this.fromDateTimeLocal(this.editForm.controls.startedAtLocal.value) ?? Date.now());
    return consultationDate < majority;
  }

  /** Informations du patient proposées sur la facture ; ce qui a déjà été saisi n'est pas remplacé. */
  private populateBillingForm(): void {
    if (this.billingForm.dirty) return;
    const patient = this.patient();
    this.billingForm.patchValue({
      lastName: patient?.lastName ?? '',
      firstName: patient?.firstName ?? '',
      birthDate: patient?.birthDate ?? '',
      address1: patient?.address1 ?? '',
      address2: patient?.address2 ?? '',
      postalCode: patient?.postalCode ?? '',
      city: patient?.city ?? '',
      country: patient?.country || 'France',
      socialSecurityNumber: patient?.socialSecurityNumber ?? '',
      insurance: patient?.insuranceNumber ?? ''
    });
  }

  // ── Private: Billing state persistence ───────────────────────────────────

  private persistBillingState(state: ConsultationBillingState): void {
    const patientId = this.patientId();
    if (!patientId || typeof window === 'undefined') return;
    try {
      const key = `${CONSULTATION_BILLING_STORAGE_KEY}:${patientId}`;
      const existing = (() => { try { return JSON.parse(window.localStorage.getItem(key) ?? '{}'); } catch { return {}; } })();
      existing[state.consultationId] = state;
      window.localStorage.setItem(key, JSON.stringify(existing));
    } catch { /* ignore */ }
  }

  private clearPersistedBillingState(): void {
    const patientId = this.patientId();
    const consultationId = this.consultation()?.id;
    if (!patientId || !consultationId || typeof window === 'undefined') return;
    try {
      const key = `${CONSULTATION_BILLING_STORAGE_KEY}:${patientId}`;
      const existing = (() => { try { return JSON.parse(window.localStorage.getItem(key) ?? '{}'); } catch { return {}; } })();
      delete existing[consultationId];
      window.localStorage.setItem(key, JSON.stringify(existing));
    } catch { /* ignore */ }
  }

  private readPersistedBillingState(): ConsultationBillingState | null {
    const patientId = this.patientId();
    const consultationId = this.consultationId();
    if (!patientId || !consultationId || typeof window === 'undefined') return null;
    try {
      const raw = window.localStorage.getItem(`${CONSULTATION_BILLING_STORAGE_KEY}:${patientId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed[consultationId] ?? null;
    } catch { return null; }
  }

  // ── Private: Mapping & utilities ──────────────────────────────────────────

  private mapInvoiceToState(
    consultationId: number,
    practitionerName: string,
    invoiceDocumentRef: string,
    invoice: Awaited<ReturnType<ApiService['getBillingInvoice']>>
  ): ConsultationBillingState {
    const payments = invoice.payments.map((e) => ({
      id: `db-pay-${e.id}`,
      amount: Number((e.amountCents / 100).toFixed(2)),
      currency: e.currency,
      method: e.paymentMethod,
      bankName: String(e.bankName ?? '').trim(),
      chequeNumber: String(e.chequeNumber ?? '').trim(),
      comment: String(e.notes ?? '').trim(),
      paidAt: e.paidAt
    }));
    const totalAmount = Number((invoice.amountCents / 100).toFixed(2));
    return {
      consultationId,
      billingInvoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      totalAmount,
      currency: payments[0]?.currency || 'EUR',
      issuedAt: invoice.issuedAt,
      internalComment: invoice.notes,
      practitionerName,
      invoiceDocumentRef,
      paymentStatus: this.computePaymentStatus(totalAmount, payments),
      payments,
      retrocession: invoice.retrocession
    };
  }

  private computePaymentStatus(totalAmount: number, payments: ConsultationPaymentEntry[]): ConsultationPaymentStatus {
    const paid = payments.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
    const effective = Math.max(0, Number(totalAmount) || 0);
    if (paid <= 0) return 'pending';
    if (paid >= effective) return 'paid';
    return 'partial';
  }

  private resolveInvoiceDocumentRef(consultationId: number, issuedAtIso: string): string {
    const docs = this.patientDocuments().filter((d) =>
      Number(d.consultationId) === consultationId && String(d.mimeType ?? '').toLowerCase() === 'application/pdf'
    );
    if (!docs.length) return '';
    const typed = docs.filter((d) => d.documentType === 'invoice');
    const candidates = typed.length > 0 ? typed : docs.filter((d) => String(d.title ?? '').toLowerCase().includes('facture') || String(d.fileName ?? '').toLowerCase().includes('facture'));
    // Jamais un autre PDF de la séance (compte rendu, radio) : il serait ouvert, voire supprimé, à la place de la facture.
    if (!candidates.length) return '';
    const issuedAtMs = new Date(issuedAtIso).getTime();
    if (!Number.isFinite(issuedAtMs)) return String(candidates[0]?.documentRef ?? '');
    const best = [...candidates].sort((a, b) => {
      const aMs = new Date(a.createdAt).getTime();
      const bMs = new Date(b.createdAt).getTime();
      return Math.abs((Number.isFinite(aMs) ? aMs : issuedAtMs) - issuedAtMs) - Math.abs((Number.isFinite(bMs) ? bMs : issuedAtMs) - issuedAtMs);
    })[0];
    return String(best?.documentRef ?? '');
  }

  private resolvePreferredOfficeId(): number | null {
    const active = this.authService.activeOfficeId();
    if (Number.isInteger(active) && Number(active) > 0) return Number(active);
    const ctx = this.officeId();
    return Number.isInteger(ctx) && Number(ctx) > 0 ? Number(ctx) : null;
  }

  private resolveOffice(offices: Office[]): Office | null {
    const ctxId = this.officeId();
    if (Number.isInteger(ctxId) && Number(ctxId) > 0) {
      return offices.find((o) => o.id === Number(ctxId)) ?? null;
    }
    return null;
  }

  private parsePaymentAmount(raw: unknown): number {
    const normalized = String(raw ?? '').replace(/\s+/g, '').replace(',', '.');
    const parsed = Number(normalized);
    return Number.isFinite(parsed) && parsed > 0 ? Number(parsed.toFixed(2)) : 0;
  }

  isChequeMethod(method: string): boolean {
    const normalized = String(method ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    return normalized.includes('cheque') || normalized.includes('chq') || normalized.includes('check');
  }

  // ── Private: Document upload ───────────────────────────────────────────────

  private async addDocuments(files: File[]): Promise<void> {
    const consultationId = this.consultation()?.id;
    const patientId = this.patientId();
    if (!patientId || this.isUploadingDocuments()) return;

    this.documentActionError.set('');
    this.isUploadingDocuments.set(true);

    try {
      if (consultationId) {
        // Edit mode: upload directly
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
      } else {
        // Create mode: stage for upload on save
        const created: ConsultationUploadDocument[] = [];
        for (const file of files) {
          const contentBase64 = await this.fileToBase64(file);
          created.push({
            tempKey: this.createTempKey('doc'),
            documentRef: this.createDocumentRef(),
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            sizeBytes: file.size,
            title: file.name,
            comment: '',
            contentBase64
          });
        }
        this.pendingDocuments.update((items) => [...items, ...created]);
      }
    } catch {
      this.documentActionError.set('Impossible d\'ajouter le document.');
    } finally {
      this.isUploadingDocuments.set(false);
    }
  }

  // ── Private: Letter PDF ───────────────────────────────────────────────────

  private buildLetterPdf(office: Office | null, profile: MyUserProfile | null): Blob {
    const raw = this.letterForm.getRawValue();
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
    const margin = 14;
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const contentWidth = pageWidth - margin * 2;

    const dateIso = (raw.date ? new Date(`${raw.date}T00:00:00`).toISOString() : null) ?? new Date().toISOString();
    const subject = this.normalizeText(String(raw.subject ?? '').trim() || 'Courrier patient');
    const content = this.normalizeText(String(raw.content ?? '').trim());

    let y = this.pdfBuilder.writeUnifiedHeader(pdf, { office, profile, officeFallbackName: this.officeName() });
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(11);
    // Destinataire à droite, sous l'en-tête, comme sur une lettre.
    const recipient = this.normalizeText(String(raw.recipient ?? ''));
    const recipientX = 110;
    const recipientLines = recipient ? pdf.splitTextToSize(recipient, pageWidth - margin - recipientX) as string[] : [];
    if (recipientLines.length > 0) pdf.text(recipientLines, recipientX, y + 4);
    y += Math.max(20, 4 + recipientLines.length * 4.6 + 6);
    pdf.text(`Date : ${this.formatShortDate(dateIso)}`, margin + 2, y);
    y += 8;
    pdf.setFont('helvetica', 'bold');
    const subjectLines = pdf.splitTextToSize(subject, contentWidth - 4) as string[];
    pdf.text(subjectLines, margin + 2, y);
    y += 8 + (subjectLines.length - 1) * 4.6;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(10.8);
    // Ligne par ligne : les textes de la consultation peuvent dépasser une page.
    for (const line of pdf.splitTextToSize(content, contentWidth - 4) as string[]) {
      if (y > pageHeight - 20) {
        pdf.addPage();
        y = margin + 4;
      }
      pdf.text(line, margin + 2, y);
      y += 4.4;
    }

    for (let page = 1; page <= pdf.getNumberOfPages(); page += 1) {
      pdf.setPage(page);
      this.pdfBuilder.writeUnifiedFooter(pdf, { margin, pageWidth, pageHeight, profile, office });
    }
    return pdf.output('blob');
  }

  // ── Private: Autosave toast ───────────────────────────────────────────────

  private showToast(message: string, options?: { force?: boolean }): void {
    const now = Date.now();
    if (!options?.force && now - this.autosaveToastLastShownAt < 15000) return;
    this.autosaveToastLastShownAt = now;
    this.autosaveToastMessage.set(message);
    this.autosaveToastVisible.set(true);
    this.clearToastTimer();
    this.autosaveToastHideTimer = setTimeout(() => {
      this.autosaveToastVisible.set(false);
      this.autosaveToastHideTimer = null;
    }, 2600);
  }

  private clearToastTimer(): void {
    if (this.autosaveToastHideTimer !== null) { clearTimeout(this.autosaveToastHideTimer); this.autosaveToastHideTimer = null; }
  }

  // ── Private: Text utilities ───────────────────────────────────────────────

  private parseNullableNumber(value: string): number | null {
    const normalized = String(value ?? '').trim();
    if (!normalized) return null;
    const parsed = Number(normalized.replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : null;
  }

  private formatAmountFr(amount: number): string {
    return this.amountFormatter.format(Number.isFinite(Number(amount)) ? Number(amount) : 0);
  }

  private formatShortDate(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
  }

  private formatConsultationDate(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
  }

  private toDateTimeLocal(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}`;
  }

  private fromDateTimeLocal(value: string): string | null {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) return null;
    const date = new Date(trimmed);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  private interpolateColor(startHex: string, endHex: string, ratio: number): string {
    const clamp = Math.max(0, Math.min(1, ratio));
    const parse = (hex: string) => {
      const n = hex.replace('#', '');
      const [r, g, b] = n.length === 3
        ? n.split('').map((c) => parseInt(c + c, 16))
        : [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)];
      return { r: r ?? 0, g: g ?? 0, b: b ?? 0 };
    };
    const s = parse(startHex);
    const e = parse(endHex);
    return `rgb(${Math.round(s.r + (e.r - s.r) * clamp)}, ${Math.round(s.g + (e.g - s.g) * clamp)}, ${Math.round(s.b + (e.b - s.b) * clamp)})`;
  }

  private htmlToPlain(html: string): string {
    const withBreaks = String(html ?? '')
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\s*\/p\s*>/gi, '\n\n')
      .replace(/<\s*li\s*>/gi, '- ')
      .replace(/<\s*\/li\s*>/gi, '\n');
    const div = document.createElement('div');
    div.innerHTML = this.htmlSanitizer.sanitize(withBreaks);
    return this.normalizeText(div.textContent ?? '');
  }

  private normalizeText(value: string): string {
    return String(value ?? '').replace(/\r\n/g, '\n').replace(/[\t\f\v ]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }

  private toSlug(value: string): string {
    return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  }

  private fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const idx = result.indexOf('base64,');
        resolve(idx >= 0 ? result.slice(idx + 7) : result);
      };
      reader.onerror = () => reject(new Error('File read failed'));
      reader.readAsDataURL(file);
    });
  }

  private blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const idx = result.indexOf('base64,');
        resolve(idx >= 0 ? result.slice(idx + 7) : result);
      };
      reader.onerror = () => reject(new Error('Blob read failed'));
      reader.readAsDataURL(blob);
    });
  }

  private createDocumentRef(): string {
    return `doc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }

  private createTempKey(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}
