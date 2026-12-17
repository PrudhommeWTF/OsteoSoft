import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, computed, effect, inject, signal, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { WebosteoReconciliationDialog } from './webosteo-reconciliation-dialog';
import { PatientDuplicatesPanel } from './patient-duplicates-panel';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { ApiService, SmtpAccount, SmtpSecurity } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ConfigService } from '../../core/config.service';
import { PdfBuilderService } from '../../core/pdf-builder.service';
import { BsTooltipDirective } from '../../core/bs-tooltip.directive';
import { UpdatePanelComponent } from '../updates/update-panel.component';
import { ProfilePage } from './profile.page';
import {
  AccessManagedUser,
  AgendaSettingsPayload,
  AuthUser,
  BackupRestoreTempPassword,
  CreateOfficePayload,
  DataCleanupKind,
  DataCleanupTabId,
  DataImportDataset,
  DataImportFormat,
  DataImportResult,
  WebosteoImportResult,
  WebosteoReconciliation,
  WebosteoReconciliationResult,
  DoctolibToken,
  GeneralSettingsPayload,
  InvoiceTemplateBlockId,
  InvoiceTemplateBlockLayout,
  InvoiceTemplateGlobalSettings,
  InvoiceTemplateLayout,
  LocalAgendaCalendar,
  NewOfficeDraft,
  Office,
  OfficeConsultationProfile,
  OfficeOpeningHours,
  OfficeWeekDay,
  Patient,
  PaymentMethodSetting,
  ServiceTypeSetting,
  SystemAuditLog,
  UserAccountPayload,
  MfaPolicy
} from '../../core/api.types';
import { PatientEmailService } from '../../core/patient-email.service';
import { GoogleBusinessHours, GoogleBusinessLocation, GoogleBusinessState, Microsoft365DeviceCode, Microsoft365Settings } from '../../core/api.service';
import { apiErrorMessage } from '../../core/system-update.service';

type SettingsSectionId =
  | 'overview'
  | 'account'
  | 'data-management'
  | 'audit-logs'
  | 'user-management'
  | 'roles-and-access'
  | 'offices'
  | 'integrations'
  | 'updates';

/** `/parametres?section=mises-a-jour` ouvre directement la section (lien de la cloche). */
const SECTION_QUERY_ALIASES: Record<string, SettingsSectionId> = {
  'mises-a-jour': 'updates'
};

type SettingsSection = {
  id: SettingsSectionId;
  label: string;
  icon: string;
  summary: string;
  description: string;
  items: string[];
};

/**
 * Une entrée du menu des réglages. Le menu est rangé par sujet (ce que l'on
 * cherche à régler) ; chaque entrée ouvre une ou plusieurs rubriques existantes.
 */
type SettingsNavGroupId = 'general' | 'office' | 'people' | 'system';
type SettingsNavItem = {
  id: string;
  group: SettingsNavGroupId;
  label: string;
  icon: string;
  hint: string;
  keywords: string;
  sections: SettingsSectionId[];
  officeTabs?: OfficeModalTabId[];
  dataTabs?: DataManagementTabId[];
};

const normalizeSearchText = (value: string): string =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

type AccessDomain = {
  id:
    | 'patient-record'
    | 'patients-list'
    | 'agenda'
    | 'billing'
    | 'statistics'
    | 'contact-directory'
    | 'office-management';
  label: string;
  icon: string;
  description: string;
  permissions: Array<{ id: string; label: string }>;
  impactedProfiles: string[];
};

type AccessDomainId = AccessDomain['id'];

type SetupSecurityEventFilter =
  | 'all'
  | 'setup_guard_blocked'
  | 'setup_rate_limit_blocked'
  | 'setup_restore_blocked'
  | 'setup_restore_rejected';

type AccessProfile = {
  id: string;
  label: string;
  description: string;
  immutable?: boolean;
  rights: Record<AccessDomainId, Record<string, boolean>>;
};

type EditableServiceType = ServiceTypeSetting & {
  tempKey: string;
};

type EditablePaymentMethod = PaymentMethodSetting & {
  tempKey: string;
};

type EditableLocalCalendar = LocalAgendaCalendar & {
  tempKey: string;
};

type EditableConsultationReason = {
  tempKey: string;
  label: string;
};

type EditableConsultationProfile = {
  tempKey: string;
  id: string;
  name: string;
  reasons: EditableConsultationReason[];
  /** tempKey de la prestation liée ('' = aucune) : insensible au renommage en cours de saisie. */
  serviceTempKey: string;
};

type EditableOfficeUserDelegation = {
  tempKey: string;
  userId: number | null;
  profileId: string;
};

type OfficeLetterControlName =
  | 'paymentReminderLetterTitle'
  | 'paymentReminderLetterContent';

type OfficeModalTabId =
  | 'general'
  | 'contact-details'
  | 'billing'
  | 'agendas'
  | 'users-profiles'
  | 'consultation-reasons'
  | 'patient-letters';

type OfficeCreateStep = 1 | 2 | 3 | 4 | 5 | 6;
type RestoreProgressStep = 'idle' | 'reading' | 'validating' | 'checksum' | 'ready' | 'uploading' | 'applying' | 'done' | 'error';
type RestoreStepStatus = 'pending' | 'active' | 'done' | 'error';
type DraftSaveState = 'idle' | 'saving' | 'saved' | 'error';
type UserModalTabId = 'application-rights' | 'cabinet-rights' | 'identity' | 'professional' | 'billing' | 'preferences';
type DataManagementTabId = 'backup-restore' | 'rgpd' | 'import' | 'cleanup';
type DataCleanupRow = {
  key: string;
  count: number;
  value: string;
  postalCode: string;
  newValue: string;
  newPostalCode: string;
};
type UserModalTabDefinition = {
  id: UserModalTabId;
  label: string;
};
const DEFAULT_PAYMENT_REMINDER_LETTER_TITLE = 'Relance de règlement';
const DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT = `{$CIVILITE},

Suite à la consultation ostéopathique du {$DATECONSULTATION}, il apparaît que la somme de {$MONTANTCONSULTATION} {$DEVISE} n'a pas été réglée à ce jour. Si ceci n'est pas une erreur de ma part, je vous prie de bien vouloir régulariser cette situation par retour de courrier.

Je vous remercie par avance, et vous prie d'agréer mes sincères salutations.`;

@Component({
  selector: 'app-settings-page',
  imports: [ReactiveFormsModule, BsTooltipDirective, UpdatePanelComponent, ProfilePage, WebosteoReconciliationDialog, PatientDuplicatesPanel],
  templateUrl: './settings.page.html',
  styleUrl: './settings.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown.escape)': 'onEscapeKey($event)'
  }
})
export class SettingsPage implements OnDestroy {
  private readonly fb = inject(FormBuilder);
  private readonly api = inject(ApiService);
  private readonly config = inject(ConfigService);
  private readonly pdfBuilder = inject(PdfBuilderService);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly hostElement = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly eurFormatter = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });

  readonly accessDomains: AccessDomain[] = [
    {
      id: 'patient-record',
      label: 'Fiche patient',
      icon: 'fa-solid fa-id-card',
      description: 'Accès au détail du dossier patient, à la consultation de l’historique clinique et aux informations administratives.',
      permissions: [
        { id: 'read-patient-record', label: 'Accéder aux fiches patients existantes' },
        { id: 'create-patient-record', label: 'Créer une nouvelle fiche patient' },
        { id: 'delete-patient-record', label: 'Supprimer une fiche patient' },
        { id: 'export-patient-record', label: 'Exporter une fiche patient en PDF' },
        { id: 'create-consultation', label: 'Créer une nouvelle consultation' },
        { id: 'read-consultation-detail', label: 'Afficher le détail d\'une consultation existante' },
        { id: 'choose-consultation-author', label: 'Choisir le créateur d\'une consultation' },
        { id: 'read-protected-patient-record', label: 'Accéder aux fiches patients protégées' },
        { id: 'protect-patient-record', label: 'Protéger l\'accès à une fiche patient' },
        { id: 'invoice-consultation', label: 'Facturer une consultation' },
        { id: 'cancel-invoice', label: 'Annuler une facture' }
      ],
      impactedProfiles: ['Administrateur', 'Praticien', 'Assistant']
    },
    {
      id: 'patients-list',
      label: 'Liste des patients',
      icon: 'fa-solid fa-list-ul',
      description: 'Visibilité de la liste des patients, recherche rapide et navigation vers les dossiers individuels.',
      permissions: [
        { id: 'read-patient-list', label: 'Voir la liste des patients' },
        { id: 'search-patient-list', label: 'Rechercher et filtrer' },
        { id: 'export-patient-list', label: 'Exporter la liste des patients' }
      ],
      impactedProfiles: ['Administrateur', 'Praticien', 'Secrétariat']
    },
    {
      id: 'agenda',
      label: 'Agenda',
      icon: 'fa-solid fa-calendar-days',
      description: 'Gestion du planning, des rendez-vous, des créneaux et des statuts de consultation.',
      permissions: [
        { id: 'read-agenda', label: 'Consulter l\'agenda' },
        { id: 'create-appointment', label: 'Créer un rendez-vous' },
        { id: 'edit-appointment', label: 'Déplacer ou modifier un rendez-vous' },
        { id: 'delete-appointment', label: 'Supprimer un rendez-vous' },
        { id: 'export-agenda', label: 'Exporter les données de l\'agenda' }
      ],
      impactedProfiles: ['Administrateur', 'Praticien', 'Secrétariat']
    },
    {
      id: 'billing',
      label: 'Comptabilité',
      icon: 'fa-solid fa-file-invoice-dollar',
      description: 'Accès aux factures, aux paiements, aux relances et aux exports comptables.',
      permissions: [
        { id: 'read-billing-kpis', label: 'Voir les indicateurs financiers' },
        { id: 'create-invoice', label: 'Créer une facture' },
        { id: 'customize-invoice-template', label: 'Personnaliser la mise en page des factures' },
        { id: 'mark-payment', label: 'Enregistrer un paiement' },
        { id: 'export-billing', label: 'Exporter les données comptables' }
      ],
      impactedProfiles: ['Administrateur', 'Comptabilité']
    },
    {
      id: 'statistics',
      label: 'Statistiques',
      icon: 'fa-solid fa-chart-column',
      description: 'Consultation des tableaux de bord, indicateurs d’activité et analyses de fréquentation.',
      permissions: [
        { id: 'read-dashboard', label: 'Voir les tableaux de bord' },
        { id: 'read-advanced-statistics', label: 'Accéder aux statistiques avancées' },
        { id: 'read-peer-statistics', label: 'Consulter les statistiques des autres utilisateurs' },
        { id: 'export-statistics', label: 'Exporter les statistiques' }
      ],
      impactedProfiles: ['Administrateur', 'Direction', 'Praticien référent']
    },
    {
      id: 'contact-directory',
      label: 'Répertoire de contacts',
      icon: 'fa-solid fa-address-book',
      description: 'Gestion des contacts externes et correspondants du cabinet utilisés dans les échanges métier.',
      permissions: [
        { id: 'read-directory', label: 'Consulter le répertoire' },
        { id: 'create-directory-contact', label: 'Ajouter un contact' },
        { id: 'edit-directory-contact', label: 'Modifier un contact' },
        { id: 'delete-directory-contact', label: 'Supprimer un contact' },
        { id: 'export-directory', label: 'Exporter le répertoire' }
      ],
      impactedProfiles: ['Administrateur', 'Praticien', 'Secrétariat']
    },
    {
      id: 'office-management',
      label: 'Gestion des cabinets',
      icon: 'fa-solid fa-building',
      description: 'Administration des cabinets, paramètres organisationnels, délégations et organisation multi-cabinets.',
      permissions: [
        { id: 'read-office-settings', label: 'Consulter les paramètres des cabinets accessibles' },
        { id: 'create-office', label: 'Créer un cabinet' },
        { id: 'update-office-settings', label: 'Modifier les paramètres d\'un cabinet' },
        { id: 'delete-office', label: 'Supprimer un cabinet' },
        { id: 'reorder-offices', label: 'Réorganiser l\'ordre des cabinets' },
        { id: 'manage-data-backup-restore', label: 'Sauvegarder et restaurer les données' },
        { id: 'manage-data-rgpd', label: 'Gérer les exports RGPD' },
        { id: 'manage-data-import', label: 'Gérer les imports de données' },
        { id: 'manage-data-cleanup', label: 'Gérer le nettoyage des données' }
      ],
      impactedProfiles: ['Administrateur', 'Direction', 'Responsable cabinet délégué']
    }
  ];

  readonly profileForm = this.fb.nonNullable.group({
    label: ['', [Validators.required, Validators.maxLength(80)]],
    description: ['', [Validators.maxLength(160)]]
  });



  readonly serviceTypeForm = this.fb.nonNullable.group({
    label: ['', [Validators.required, Validators.maxLength(120)]],
    amountHt: [0, [Validators.required, Validators.min(0), Validators.max(1_000_000)]],
    vatRate: [0, [Validators.required, Validators.min(0), Validators.max(100)]]
  });

  readonly officeDelegationForm = this.fb.nonNullable.group({
    userId: [0, [Validators.required, Validators.min(1)]],
    profileId: ['super-admin', [Validators.required]]
  });

  /**
   * Un seul administrateur actif : si son mot de passe est perdu sans envoi d'e-mail possible,
   * ou s'il est absent, personne ne peut gérer les comptes. Conseil masquable, mémorisé par compte.
   */
  private readonly secondAdminHintKey = computed(() => `osteosoft.second-admin-hint-dismissed.${this.auth.username() ?? ''}`);
  readonly secondAdminHintDismissed = signal(false);
  readonly showSecondAdminHint = computed(() => {
    const isGlobalAdmin = this.auth.role() === 'admin' || this.auth.profileId() === this.superAdminId;
    const users = this.users();
    const activeAdmins = users.filter((user) => user.isActive && (user.role === 'admin' || user.profileId === this.superAdminId)).length;
    return isGlobalAdmin && users.length > 0 && activeAdmins <= 1 && !this.secondAdminHintDismissed();
  });

  dismissSecondAdminHint(): void {
    this.secondAdminHintDismissed.set(true);
    try {
      localStorage.setItem(this.secondAdminHintKey(), '1');
    } catch {
      // Stockage indisponible : la bannière reste masquée jusqu'au prochain chargement.
    }
  }

  /** Double authentification : réglage du cabinet et réinitialisation d'un compte. */
  readonly mfaPolicy = signal<MfaPolicy | null>(null);
  readonly mfaPolicyMessage = signal('');
  readonly mfaResetTarget = signal<AccessManagedUser | null>(null);
  readonly mfaResetPassword = signal('');
  readonly mfaResetMessage = signal('');
  readonly mfaResetBusy = signal(false);

  async saveMfaPolicy(policy: MfaPolicy): Promise<void> {
    this.mfaPolicyMessage.set('');
    try {
      await this.api.setMfaPolicy(policy);
      this.mfaPolicy.set(policy);
      this.mfaPolicyMessage.set('Réglage enregistré.');
    } catch {
      this.mfaPolicyMessage.set('Le réglage n’a pas pu être enregistré. Réessayez.');
    }
  }

  startMfaReset(user: AccessManagedUser): void {
    this.mfaResetPassword.set('');
    this.mfaResetMessage.set('');
    this.mfaResetTarget.set(user);
    setTimeout(() => document.getElementById('mfa-reset-password')?.focus());
  }

  async confirmMfaReset(): Promise<void> {
    const target = this.mfaResetTarget();
    if (!target || this.mfaResetBusy()) return;
    if (!this.mfaResetPassword()) {
      this.mfaResetMessage.set('Saisissez votre mot de passe.');
      return;
    }
    this.mfaResetBusy.set(true);
    try {
      await this.api.resetUserMfa(target.id, this.mfaResetPassword());
      this.mfaResetTarget.set(null);
      this.userProfileLinkSuccess.set(`Double authentification de ${target.username} réinitialisée : ses sessions sont fermées.`);
    } catch (error) {
      this.mfaResetMessage.set(error instanceof HttpErrorResponse && error.error?.message ? String(error.error.message) : 'La réinitialisation n’a pas abouti.');
    } finally {
      this.mfaResetPassword.set('');
      this.mfaResetBusy.set(false);
    }
  }

  /** Création d'un compte : invitation par e-mail proposée si l'application sait envoyer des e-mails. */
  readonly passwordLinksAvailable = signal(false);
  readonly sendUserInvitation = signal(false);
  readonly userForm = this.fb.nonNullable.group({
    isActive: [true],
    profileId: ['super-admin', [Validators.required]],
    role: ['practitioner', [Validators.required, Validators.maxLength(40)]],
    officeId: [0, [Validators.min(0)]],
    username: ['', [Validators.required, Validators.maxLength(100)]],
    password: ['', [Validators.maxLength(256)]],
    confirmPassword: ['', [Validators.maxLength(256)]],
    lastName: ['', [Validators.maxLength(100)]],
    firstName: ['', [Validators.maxLength(100)]],
    email: ['', [Validators.maxLength(150), Validators.email]],
    mobilePhone: ['', [Validators.maxLength(50)]],
    country: ['France', [Validators.maxLength(80)]],
    siret: ['', [Validators.maxLength(30)]],
    adeliCode: ['', [Validators.maxLength(40)]],
    rppsCode: ['', [Validators.maxLength(40)]],
    apeNafCode: ['', [Validators.maxLength(40)]],
    nameSuffixText: ['', [Validators.maxLength(200)]],
    letterHeader: ['', [Validators.maxLength(500)]],
    letterFooter: ['', [Validators.maxLength(500)]],
    signatureText: ['', [Validators.maxLength(2_000_000)]],
    colorHex: ['#4d92d1', [Validators.maxLength(20)]],
    bankName: ['', [Validators.maxLength(150)]],
    iban: ['', [Validators.maxLength(60)]],
    defaultAgendaView: ['Semaine', [Validators.maxLength(80)]],
    defaultYearsForStatistics: [5, [Validators.required, Validators.min(2), Validators.max(10)]],
    invoiceMentions: ['', [Validators.maxLength(2000)]],
    includeFreeConsultations: [true],
    showConsultationHour: [true]
  });

  readonly officeForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    defaultSessionDurationMinutes: [60, [Validators.required, Validators.min(15), Validators.max(90)]],
    country: ['France', [Validators.required, Validators.maxLength(80)]],
    devise: ['EUR', [Validators.required]],
    invoiceNumberFormat: [
      'AAAA-XXXXXX' as
        | 'AAAA-XXXXXX'
        | 'AAAAMM-XXXXXX'
        | 'AAAAMMJJ-XXXXXX'
        | 'AAAAMM-XXXX : RAZ mensuelle (déconseillé)'
        | 'AAAA-XXXX : RAZ annuel',
      [Validators.required]
    ],
    numberingConfiguration: [
      'Numérotation globale au cabinet' as 'Numérotation globale au cabinet' | 'Numérotation par praticien',
      [Validators.required]
    ],
    alwaysShowSocialSecurityAndMutuelle: [false],
    hideVatMention: [false],
    addressLine1: ['', [Validators.maxLength(200)]],
    addressLine2: ['', [Validators.maxLength(200)]],
    postalCode: ['', [Validators.maxLength(20)]],
    city: ['', [Validators.maxLength(100)]],
    phoneMobile: ['', [Validators.maxLength(30)]],
    phoneLandline: ['', [Validators.maxLength(30)]],
    phoneFax: ['', [Validators.maxLength(30)]],
    email: ['', [Validators.email]],
    website: ['', [Validators.maxLength(200)]],
    vatNumber: ['', [Validators.maxLength(30)]],
    logoData: [''],
    paymentReminderLetterTitle: ['', [Validators.maxLength(200)]],
    paymentReminderLetterContent: ['', [Validators.maxLength(20_000)]],
    openingHoursJson: [''],
    invoiceTemplateLayoutJson: ['']
  });

  readonly agendaSettingsForm = this.fb.nonNullable.group({
    lunchStartHour: [12, [Validators.required, Validators.min(0), Validators.max(23)]],
    lunchEndHour: [13, [Validators.required, Validators.min(1), Validators.max(24)]],
    defaultSessionDurationMinutes: [60, [Validators.required, Validators.min(15), Validators.max(90)]],
    slotDurationMinutes: [15, [Validators.required, Validators.min(5), Validators.max(50)]],
    displayHeight: [14, [Validators.required, Validators.min(14), Validators.max(35)]],
    autoConsultationType: [false]
  });

  readonly localCalendarForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(120)]],
    description: ['', [Validators.maxLength(300)]],
    colorHex: ['#4d92d1', [Validators.pattern(/^#[0-9a-fA-F]{6}$/)]],
    visibility: ['all' as 'all' | 'selected', [Validators.required]]
  });

  readonly profileFormError = signal('');
  readonly profileLinkError = signal('');
  readonly profileLinkSuccess = signal('');
  readonly rightsSaveError = signal('');
  readonly isProfilesLoading = signal(false);
  readonly isCreatingProfile = signal(false);
  readonly isCreateProfileModalOpen = signal(false);
  /** Vrai après un envoi refusé (phrase de passe trop courte) : affiche l'erreur à côté du champ. */
  readonly encryptedBackupPassphraseRejected = signal(false);
  readonly isSavingRights = signal(false);
  readonly isSavingCurrentUserProfile = signal(false);
  readonly isDownloadingBackup = signal(false);
  readonly isRestoringBackup = signal(false);
  readonly isResettingDemo = signal(false);
  // Sauvegarde chiffrée (phrase de passe)
  readonly encryptedBackupPassphrase = signal('');
  // Offre hébergée : « Télécharger mon cabinet »
  readonly officeDownloadPassword = signal('');
  readonly officeDownloadPassphrase = signal('');
  readonly isDownloadingOffice = signal(false);
  readonly canDownloadOffice = computed(() => this.config.isHosted() && this.auth.isSuperAdmin());
  readonly officeRestoreGuideUrl = 'https://github.com/PrudhommeWTF/OsteoSoft/blob/main/INSTALLATION.md#changer-dinstallation-sans-perte--sauvegarde-et-restauration';
  readonly encryptedRestorePassphrase = signal('');
  readonly selectedEncryptedBackupFile = signal<File | null>(null);
  readonly selectedEncryptedBackupFileName = signal('');
  // RGPD : conservation et anonymisation confirmee
  readonly retentionEligible = signal<Array<{ id: number; retentionUntil: string; processingRestricted: boolean }>>([]);
  readonly retentionExpiringSoon = signal<Array<{ id: number; retentionUntil: string; isExpired: boolean }>>([]);
  readonly retentionChecked = signal(false);
  readonly isCheckingRetention = signal(false);
  readonly isAnonymizingExpired = signal(false);
  readonly retentionMessage = signal('');
  readonly retentionError = signal('');
  readonly isCleanupLoading = signal(false);
  readonly isCleanupApplying = signal(false);
  readonly isSearchingRgpdPatients = signal(false);
  readonly isExportingRgpdPatient = signal(false);
  readonly isExportingDelegations = signal(false);
  readonly isAuditLogsLoading = signal(false);
  readonly isSetupSecurityLogsLoading = signal(false);
  readonly isUsersLoading = signal(false);
  readonly isSavingUserProfile = signal(false);
  readonly isCreatingUserAccount = signal(false);
  readonly isSavingUserAccount = signal(false);
  readonly isCreatingUserMode = signal(false);
  readonly isUserModalOpen = signal(false);
  readonly userModalTab = signal<UserModalTabId>('identity');
  readonly deletingUserId = signal<number | null>(null);
  readonly resettingPasswordUserId = signal<number | null>(null);
  readonly resetPasswordTempResult = signal<{ userId: number; tempPassword: string } | null>(null);
  readonly userProfileLinkError = signal('');
  readonly userProfileLinkSuccess = signal('');
  readonly userSignatureError = signal('');
  readonly dataManagementError = signal('');
  readonly dataManagementSuccess = signal('');
  readonly auditLogsError = signal('');
  readonly setupSecurityLogsError = signal('');
  readonly backupReminderError = signal('');
  readonly backupReminderSuccess = signal('');
  readonly selectedBackupReminderFrequency = signal<GeneralSettingsPayload['backupReminderFrequency']>('Tous les mois');
  readonly isSavingBackupReminder = signal(false);
  readonly isLoadingGeneralSettings = signal(false);
  readonly lastBackupAt = signal<string | null>(null);
  readonly lastBackupAtFormatted = computed(() => {
    const raw = this.lastBackupAt();
    if (!raw) {
      return null;
    }
    const d = new Date(raw);
    return Number.isNaN(d.getTime())
      ? null
      : new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short' }).format(d);
  });
  readonly selectedBackupFileName = signal('');
  readonly selectedDataImportFileName = signal('');
  readonly selectedDataImportFileBase64 = signal('');
  readonly selectedDataImportFileMimeType = signal('');
  readonly dataImportTargetOfficeId = signal<number | null>(null);
  readonly dataImportFormat = signal<DataImportFormat>('csv');
  readonly dataImportDataset = signal<DataImportDataset>('patients');
  readonly isDownloadingImportTemplate = signal(false);
  readonly isImportingDataFile = signal(false);
  readonly dataImportResult = signal<DataImportResult | null>(null);
  readonly isImportingWebosteo = signal(false);
  readonly selectedWebosteoFileName = signal('');
  readonly selectedWebosteoFileBase64 = signal('');
  // Export « liste patients » WebOsteo (.xlsx) optionnel : identite en clair.
  readonly selectedListingFileName = signal('');
  readonly selectedListingFileBase64 = signal('');
  readonly webosteoImportResult = signal<WebosteoImportResult | null>(null);
  // Assistant de réconciliation WebOsteo : ce qui reste à rapprocher dans le cabinet choisi.
  readonly reconciliation = signal<WebosteoReconciliation | null>(null);
  readonly isReconciliationOpen = signal(false);
  readonly reconciliationMessage = signal('');
  readonly reconciliationError = signal('');
  readonly reconciliationSessionGroups = computed(() => (this.reconciliation()?.groups ?? []).filter((g) => g.consultations.length || g.appointmentCount).length);
  readonly reconciliationNameCount = computed(() => this.reconciliation()?.patients.length ?? 0);
  readonly reconciliationOtherGroups = computed(() => (this.reconciliation()?.groups.length ?? 0) - this.reconciliationSessionGroups());
  readonly reconciliationPending = computed(() => this.reconciliationNameCount() + (this.reconciliation()?.groups.length ?? 0));
  readonly webosteoTargetOfficeId = signal<number | null>(null);
  readonly webosteoImportConfirmOpen = signal(false);
  readonly isBuildingPrivacyNotice = signal(false);
  readonly privacyNoticeError = signal('');
  // « replace » efface le cabinet avant l'import ; « complete » ajoute seulement ce qui manque.
  readonly webosteoImportMode = signal<'replace' | 'complete'>('replace');

  // Intégration Doctolib : jetons d'accès pour l'extension navigateur.
  readonly doctolibTokens = signal<DoctolibToken[]>([]);
  readonly isLoadingDoctolibTokens = signal(false);
  readonly isCreatingDoctolibToken = signal(false);
  readonly doctolibTokenLabel = signal('');
  readonly doctolibTokenOfficeId = signal<number | null>(null);
  // Mot de passe redemandé à la création : un jeton ouvre un accès durable aux patients.
  readonly doctolibTokenPassword = signal('');
  // Clair affiché une seule fois, juste après la création.
  readonly doctolibCreatedToken = signal<string | null>(null);
  readonly doctolibCopied = signal(false);
  readonly doctolibError = signal('');
  // Paquet d'extension proposé au téléchargement, avec sa procédure d'installation.
  readonly doctolibBrowser = signal<'chrome' | 'firefox' | 'safari'>('chrome');
  // Adresse à saisir dans l'extension : celle de l'interface, qui sert aussi l'API sous /api.
  readonly doctolibServerUrl = window.location.origin;
  readonly activeCleanupTabId = signal<DataCleanupTabId>('cities');
  readonly cleanupRows = signal<DataCleanupRow[]>([]);
  readonly cleanupDoctorSuggestions = signal<string[]>([]);
  readonly restoreProgressStep = signal<RestoreProgressStep>('idle');
  readonly restoreProgressLabel = signal('');
  readonly restoreProgressPercent = signal(0);
  readonly restoreLastOperationalStep = signal<RestoreProgressStep>('idle');
  readonly restoreTimeline: Array<{ id: RestoreProgressStep; label: string }> = [
    { id: 'reading', label: 'Lecture du fichier' },
    { id: 'validating', label: 'Validation de la structure' },
    { id: 'checksum', label: 'Vérification que le fichier est intact' },
    { id: 'ready', label: 'Sauvegarde prête' },
    { id: 'uploading', label: 'Envoi vers le serveur' },
    { id: 'applying', label: 'Remplacement des données' },
    { id: 'done', label: 'Restauration terminée' }
  ];
  readonly selectedAuditLogLimit = signal(100);
  readonly selectedSetupSecurityEvent = signal<SetupSecurityEventFilter>('all');
  readonly isServiceTypeModalOpen = signal(false);
  readonly isOfficeDelegationModalOpen = signal(false);
  readonly officeDelegationModalError = signal('');
  readonly editingOfficeDelegationTempKey = signal<string | null>(null);
  readonly showRgpdPatientPicker = signal(false);
  readonly rgpdPatientSearch = signal('');
  readonly rgpdSearchResults = signal<Patient[]>([]);
  readonly selectedRgpdPatient = signal<Patient | null>(null);
  readonly selectedUserSignatureFileName = signal('');
  readonly expandedAccordionId = signal<string | null>('general-root');
  readonly userSignatureValue = signal('');
  readonly selectedUserOfficeIds = signal<number[]>([]);
  readonly userModalBaselinePayload = signal<UserAccountPayload | null>(null);
  readonly userModalBaselineOfficeIds = signal<number[]>([]);
  readonly auditLogs = signal<SystemAuditLog[]>([]);
  readonly setupSecurityLogs = signal<SystemAuditLog[]>([]);
  readonly offices = signal<Office[]>([]);
  readonly isOfficesLoading = signal(false);
  readonly isCreatingOffice = signal(false);
  readonly isUpdatingOffice = signal<number | null>(null);
  readonly isDeletingOffice = signal<number | null>(null);
  readonly officesError = signal('');
  readonly officesSuccess = signal('');
  readonly isOfficeModalOpen = signal(false);
  readonly editingOfficeId = signal<number | null>(null);
  readonly officeModalTab = signal<OfficeModalTabId>('general');
  readonly officeCreateStep = signal<OfficeCreateStep>(1);
  readonly officeDraftSaveState = signal<DraftSaveState>('idle');
  readonly lastOfficeDraftSavedAt = signal<number | null>(null);
  readonly officeDraftStatusNowTick = signal(Date.now());
  readonly officeConfigTargetId = signal<number | null>(null);
  readonly officeOpeningHoursDraft = signal<OfficeOpeningHours>(this.createDefaultOfficeOpeningHours());
  readonly invoiceTemplateLayout = signal<InvoiceTemplateLayout>(this.createDefaultInvoiceTemplateLayout());
  readonly draggedInvoiceTemplateBlockId = signal<InvoiceTemplateBlockId | null>(null);
  readonly selectedInvoiceTemplateBlockId = signal<InvoiceTemplateBlockId | null>(null);
  readonly invoiceTemplateMoveAnnouncement = signal('');
  readonly invoiceTemplatePreviewMode = signal<'labels' | 'sample-data'>('labels');
  readonly invoiceTemplateBlockOptions: Array<{ key: InvoiceTemplateBlockId; label: string }> = [
    { key: 'logo', label: 'Logo' },
    { key: 'practitioner', label: 'Praticien' },
    { key: 'patient', label: 'Patient' },
    { key: 'invoiceMeta', label: 'Informations facture' },
    { key: 'lineItems', label: 'Lignes de prestation' },
    { key: 'totals', label: 'Totaux' },
    { key: 'payment', label: 'Paiement' },
    { key: 'mentions', label: 'Mentions légales' },
    { key: 'signature', label: 'Signature' }
  ];
  invoiceTemplateDragOffset: { x: number; y: number } | null = null;
  readonly serviceTypes = signal<EditableServiceType[]>([]);
  readonly paymentMethods = signal<EditablePaymentMethod[]>([]);
  readonly consultationProfiles = signal<EditableConsultationProfile[]>([]);
  readonly officeUserDelegations = signal<EditableOfficeUserDelegation[]>([]);
  readonly patientLetterTemplates = signal<Array<{ title: string; content: string }>>([]);
  readonly activePatientLetterIndex = signal(0);
  readonly activeLetterSubTab = signal<'payment-reminder' | 'patient-letters'>('payment-reminder');
  readonly localCalendars = signal<EditableLocalCalendar[]>([]);
  readonly isAgendaSettingsLoading = signal(false);
  readonly isSavingAgendaSettings = signal(false);
  readonly agendaSettingsError = signal('');
  readonly agendaSettingsSuccess = signal('');
  readonly isLocalCalendarModalOpen = signal(false);
  readonly editingLocalCalendarTempKey = signal<string | null>(null);
  readonly localCalendarModalOfficeId = signal<number | null>(null);
  readonly localCalendarModalSelectedUserIds = signal<number[]>([]);

  readonly currentUser = signal<AuthUser | null>(null);
  readonly users = signal<AccessManagedUser[]>([]);
  readonly selectedUserId = signal<number | null>(null);
  readonly selectedUserProfileId = signal('');
  readonly selectedBackupPayload = signal<unknown | null>(null);
  readonly restoreTempPasswords = signal<BackupRestoreTempPassword[]>([]);

  readonly agendaViewOptions = ['Semaine', 'Jour', 'Mois'];
  readonly calendarOptions = ['Tous les calendriers', 'Calendrier personnel'];
  readonly calendarVisibilityOptions = [
    { value: 'all' as const, label: 'Tout le monde' },
    { value: 'selected' as const, label: 'Selon le profil de l\'utilisateur' }
  ];
  readonly patientRemarksDisplayOptions = [
    { value: 'hidden' as const, label: 'Ne pas afficher' },
    { value: 'edit' as const, label: 'Afficher en écriture' },
    { value: 'readonly' as const, label: 'Afficher en lecture seule' }
  ];
  readonly appointmentColorModeOptions = [
    { value: 'calendar' as const, label: 'Couleur du calendrier' },
    { value: 'user' as const, label: 'Couleur de l\'utilisateur' }
  ];
  readonly countryOptions = ['France', 'Belgique', 'Suisse', 'Luxembourg', 'Canada'];
  readonly userModalTabs: UserModalTabDefinition[] = [
    { id: 'identity', label: 'Identité' },
    { id: 'professional', label: 'Informations professionnelles' },
    { id: 'billing', label: 'Facturation' },
    { id: 'preferences', label: 'Préférences' },
    { id: 'cabinet-rights', label: 'Droits dans les cabinets' },
    { id: 'application-rights', label: 'Compte et profil d\'accès' }
  ];
  readonly auditLogLimitOptions = [50, 100, 200, 500];
  readonly setupSecurityEventOptions: Array<{ value: SetupSecurityEventFilter; label: string }> = [
    { value: 'all', label: 'Tous les incidents' },
    { value: 'setup_guard_blocked', label: 'Accès à l\'installation bloqué' },
    { value: 'setup_rate_limit_blocked', label: 'Trop de tentatives sur l\'installation' },
    { value: 'setup_restore_blocked', label: 'Restauration non autorisée pendant l\'installation' },
    { value: 'setup_restore_rejected', label: 'Restauration refusée (fichier invalide)' }
  ];
  readonly generalDeviseOptions = ['EUR', 'USD', 'CHF', 'GBP', 'CAD'];
  readonly backupReminderOptions = ['Toutes les semaines', 'Tous les mois', 'Tous les 3 mois'] as const;
  readonly dataImportFormatOptions: Array<{ value: DataImportFormat; label: string }> = [
    { value: 'csv', label: 'CSV (un seul type de données)' },
    { value: 'xlsx', label: 'Excel XLSX (plusieurs feuilles)' }
  ];
  readonly dataImportDatasetOptions: Array<{ value: DataImportDataset; label: string }> = [
    { value: 'patients', label: 'Patients' },
    { value: 'directory-contacts', label: 'Contacts du répertoire' },
    { value: 'mixed', label: 'Patients + Consultations + Contacts (XLSX)' }
  ];
  readonly invoiceNumberFormatOptions: Array<{ value: CreateOfficePayload['invoiceNumberFormat']; label: string }> = [
    { value: 'AAAA-XXXXXX', label: 'Compteur continu annuel (AAAA-XXXXXX)' },
    { value: 'AAAAMM-XXXXXX', label: 'Compteur continu mensuel (AAAAMM-XXXXXX)' },
    { value: 'AAAAMMJJ-XXXXXX', label: 'Compteur continu journalier (AAAAMMJJ-XXXXXX)' },
    { value: 'AAAAMM-XXXX : RAZ mensuelle (déconseillé)', label: 'Remise à zéro mensuelle (AAAAMM-XXXX)' },
    { value: 'AAAA-XXXX : RAZ annuel', label: 'Remise à zéro annuelle (AAAA-XXXX)' }
  ];
  readonly numberingConfigurationOptions = ['Numérotation globale au cabinet', 'Numérotation par praticien'] as const;
  readonly vatRateOptions = [0, 5.5, 10, 20];
  readonly officeLetterCommonVariables: Array<{ token: string; description: string }> = [
    { token: '{$DATE}', description: 'Date du jour' },
    { token: '{$CIVILITE}', description: 'Civilité du patient (Monsieur ou Madame)' },
    { token: '{$NOM}', description: 'Nom du patient' },
    { token: '{$PRENOM}', description: 'Prénom du patient' },
    { token: '{$AGE}', description: 'Âge du patient' },
    { token: '{$DATE_NAISSANCE}', description: 'Date de naissance du patient' },
    { token: '{$DATE_DERNIERE_CONSULTATION}', description: 'Date de la dernière consultation enregistrée' },
    { token: '{$NOMPRATICIEN}', description: 'Nom du praticien connecté' },
    { token: '{$PRENOMPRATICIEN}', description: 'Prénom du praticien connecté' }
  ];
  readonly officeLetterConsultationVariables: Array<{ token: string; description: string }> = [
    { token: '{$DATECONSULTATION}', description: 'Date de la consultation' },
    { token: '{$MOTIFSCONSULTATION}', description: 'Motifs de la consultation' },
    { token: '{$TESTCONSULTATION}', description: 'Tests effectués lors de la consultation' },
    { token: '{$SCHEMADYSFONCTIONNEL}', description: 'Schéma dysfonctionnel de la consultation' },
    { token: '{$TRAITEMENTCONSULTATION}', description: 'Traitement effectué lors de la consultation' },
    { token: '{$REMARQUECONSULTATION}', description: 'Remarques et conseils sur la consultation' }
  ];
  readonly officeWeekDays: OfficeWeekDay[] = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

  readonly serviceTypeLabels = computed(() => this.serviceTypes().map((item) => item.label));
  readonly isCreatingOfficeMode = computed(() => this.isOfficeModalOpen() && !this.editingOfficeId());

  readonly officeDraftStatusText = computed(() => {
    this.officeDraftStatusNowTick();

    const state = this.officeDraftSaveState();
    if (state === 'saving') {
      return 'Enregistrement du brouillon en cours…';
    }
    if (state === 'error') {
      return 'Le brouillon n\'a pas pu être enregistré automatiquement. Vérifiez votre connexion.';
    }

    const savedAt = this.lastOfficeDraftSavedAt();
    if (!savedAt) {
      return 'Votre saisie sera enregistrée automatiquement en brouillon';
    }

    const elapsedSeconds = Math.max(0, Math.floor((Date.now() - savedAt) / 1000));
    if (elapsedSeconds < 5) {
      return 'Brouillon enregistré à l\'instant';
    }
    if (elapsedSeconds < 60) {
      return `Brouillon enregistré il y a ${elapsedSeconds} s`;
    }

    const elapsedMinutes = Math.floor(elapsedSeconds / 60);
    if (elapsedMinutes < 60) {
      return `Brouillon enregistré il y a ${elapsedMinutes} min`;
    }

    const elapsedHours = Math.floor(elapsedMinutes / 60);
    return `Brouillon enregistré il y a ${elapsedHours} h`;
  });

  readonly setupSecurityIncidentSummary = computed(() => {
    const logs = this.setupSecurityLogs();
    const byEvent = new Map<string, number>();

    for (const log of logs) {
      const event = String(log.metadata?.['event'] ?? '').trim() || 'inconnu';
      byEvent.set(event, (byEvent.get(event) ?? 0) + 1);
    }

    return [...byEvent.entries()]
      .map(([event, count]) => ({ event, count }))
      .sort((left, right) => right.count - left.count)
      .slice(0, 4);
  });

  readonly activityAuditLogs = computed(() =>
    this.auditLogs().filter((log) => String(log.action ?? '').toUpperCase() !== 'SECURITY')
  );

  readonly securityAuditLogs = computed(() =>
    this.auditLogs().filter((log) => String(log.action ?? '').toUpperCase() === 'SECURITY')
  );

  readonly selectedSecurityJournalFilter = signal<'all' | 'auth' | 'setup'>('all');

  readonly filteredSecurityAuditLogs = computed(() => {
    const filter = this.selectedSecurityJournalFilter();
    const logs = this.securityAuditLogs();
    if (filter === 'all') return logs;
    return logs.filter((log) => {
      const event = String(log.metadata?.['event'] ?? '');
      if (filter === 'auth') {
        return event.startsWith('login_') || event.startsWith('unauthenticated_');
      }
      if (filter === 'setup') {
        return event.startsWith('setup_');
      }
      return true;
    });
  });

  private readonly superAdminId = 'super-admin';
  private rightsPersistTimer: ReturnType<typeof setTimeout> | null = null;
  private rgpdSearchDebounceId: ReturnType<typeof setTimeout> | null = null;
  private rgpdSearchRequestId = 0;
  private officeDraftAutosaveTimer: ReturnType<typeof setInterval> | null = null;
  private officeDraftStatusTimer: ReturnType<typeof setInterval> | null = null;
  private isPersistingOfficeDraft = false;
  /** État de la fenêtre du cabinet à son ouverture (modification uniquement). */
  private officeFormBaseline: string | null = null;
  private pendingOfficeDraftSave = false;

  readonly profiles = signal<AccessProfile[]>([
    {
      id: this.superAdminId,
      label: 'Super Administrateur',
      description: 'Profil système avec tous les droits activés par défaut.',
      immutable: true,
      rights: this.buildRights(true)
    }
  ]);

  readonly selectedProfileId = signal(this.superAdminId);
  readonly currentUserProfileId = signal(this.superAdminId);

  readonly isCurrentUserSuperAdmin = computed(
    () => this.currentUserProfileId() === this.superAdminId
  );

  readonly selectedProfile = computed(() => {
    return this.profiles().find((profile) => profile.id === this.selectedProfileId()) ?? this.profiles()[0];
  });

  readonly isOfficeAdminOnlyMode = computed(() => Boolean(this.route.snapshot.data?.['officeAdminOnly']));
  readonly pageTitle = computed(() => this.isOfficeAdminOnlyMode() ? 'Administration des cabinets' : 'Paramètres');
  readonly pageDescription = computed(() =>
    this.isOfficeAdminOnlyMode()
      ? 'Réglages des cabinets auxquels vous avez accès\u00a0: coordonnées, horaires, tarifs et utilisateurs.'
      : this.config.isHosted()
        ? 'Réglez ici vos cabinets, les comptes utilisateurs et les sauvegardes.'
        : 'Réglez ici vos cabinets, les comptes utilisateurs, les sauvegardes et les mises à jour.'
  );

  readonly canReadOfficeSettings = computed(() => this.auth.hasPermission('read-office-settings'));
  readonly isApplicationSuperAdmin = computed(() => this.auth.role() === 'admin' || this.auth.isSuperAdmin());
  readonly canCreateOffice = computed(() => this.isApplicationSuperAdmin() && this.auth.hasPermission('create-office'));
  readonly canUpdateOfficeSettings = computed(() => this.auth.hasPermission('update-office-settings'));
  /** Droit de modifier CE cabinet : ce sont ses propres droits qui comptent, pas ceux du cabinet en cours. */
  canUpdateOffice(officeId: number): boolean {
    return this.auth.hasPermissionInOffice('update-office-settings', officeId);
  }
  readonly canCustomizeInvoiceTemplate = computed(() => this.auth.hasPermission('customize-invoice-template') || this.canUpdateOfficeSettings());
  readonly canDeleteOffice = computed(() => this.isApplicationSuperAdmin() && this.auth.hasPermission('delete-office'));
  readonly canReorderOffices = computed(() => this.auth.hasPermission('reorder-offices'));
  readonly canResetDemoInstance = computed(() => this.isApplicationSuperAdmin());
  readonly canManageDataBackupRestore = computed(() => this.auth.hasPermission('manage-data-backup-restore'));
  readonly canManageDataRgpd = computed(() =>
    this.auth.hasPermission('manage-data-rgpd') || this.auth.hasPermission('export-patient-record')
  );
  readonly canManageDataImport = computed(() => this.auth.hasPermission('manage-data-import'));
  readonly canManageDataCleanup = computed(() => this.auth.hasPermission('manage-data-cleanup'));
  readonly canAccessDataManagement = computed(() =>
    this.canManageDataBackupRestore()
    || this.canManageDataRgpd()
    || this.canManageDataImport()
    || this.canManageDataCleanup()
  );
  // Marqueur posé par le serveur à la création d'une démo : jamais déduit du nom d'un cabinet.
  readonly isSetupDemoInstance = signal(false);
  // Offre hébergée : la démo se régénère avec seed:demo --reset (pas de compte « admin » à reprendre).
  readonly canShowDemoReset = computed(() => this.isSetupDemoInstance() && !this.config.isHosted());

  // L'intégration Doctolib crée des rendez-vous et des patients : réservée à qui
  // peut déjà le faire dans OsteoSoft.
  readonly canUseDoctolibIntegration = computed(() => this.auth.hasPermission('create-appointment'));

  // Intégrations : une seule affichée à la fois, choisie dans le menu vertical (?integration=… dans l'URL).
  readonly integrationTabs = computed(() => [
    ...(this.canUseDoctolibIntegration() ? [{ id: 'doctolib', label: 'Doctolib', icon: 'fa-solid fa-calendar-check' }] : []),
    { id: 'microsoft365', label: 'Microsoft 365', icon: 'fa-brands fa-microsoft' },
    { id: 'smtp', label: 'Envoi d\'e-mail (SMTP)', icon: 'fa-solid fa-paper-plane' },
    ...(this.canConfigureMicrosoft365() ? [{ id: 'google', label: 'Fiche Google', icon: 'fa-brands fa-google' }] : [])
  ]);
  private readonly requestedIntegrationId = signal('');
  readonly activeIntegrationId = computed(() =>
    (this.integrationTabs().find((tab) => tab.id === this.requestedIntegrationId()) ?? this.integrationTabs()[0]).id);

  selectIntegration(id: string): void {
    this.requestedIntegrationId.set(id);
    this.syncStateToUrl();
  }

  // Intégration Microsoft 365 : l'application est celle du cabinet, le compte celui du praticien.
  readonly email = inject(PatientEmailService);
  readonly canConfigureMicrosoft365 = computed(() => this.auth.hasPermission('update-office-settings'));
  readonly ms365Settings = signal<Microsoft365Settings | null>(null);
  readonly ms365ClientId = signal('');
  readonly ms365TenantId = signal('');
  readonly ms365DeviceCode = signal<Microsoft365DeviceCode | null>(null);
  readonly ms365Busy = signal(false);
  readonly ms365Error = signal('');
  readonly ms365Notice = signal('');
  readonly ms365RedirectUri = `${window.location.origin}/api/integrations/microsoft365/callback`;
  // Microsoft n'accepte un retour vers OsteoSoft qu'en HTTPS (ou sur localhost).
  readonly ms365CanRedirect = window.location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(window.location.hostname);
  private ms365PollTimer: ReturnType<typeof setTimeout> | undefined;

  // Intégration Google Business Profile : horaires du cabinet actif publiés sur sa fiche Google.
  readonly googleState = signal<GoogleBusinessState | null>(null);
  readonly googleClientId = signal('');
  readonly googleClientSecret = signal('');
  readonly googleLocations = signal<GoogleBusinessLocation[] | null>(null);
  readonly googleLocationName = signal('');
  readonly googleHours = signal<GoogleBusinessHours | null>(null);
  readonly googleBusy = signal(false);
  readonly googleError = signal('');
  readonly googleNotice = signal('');
  readonly googleRedirectUri = `${window.location.origin}/api/integrations/google-business/callback`;
  readonly googleOfficeName = computed(() => this.offices().find((office) => office.id === this.ms365OfficeId())?.name ?? '');

  readonly visibleSections = computed(() => {
    const base = this.isOfficeAdminOnlyMode()
      ? this.sections.filter((section) =>
        section.id === 'offices' || (section.id === 'data-management' && this.canAccessDataManagement())
      )
      : this.sections;

    // Offre hébergée : l'hébergeur installe les mises à jour.
    return this.config.isHosted() ? base.filter((section) => section.id !== 'updates') : base;
  });

  /**
   * Fenêtres ouvertes, de la plus basse à la plus haute (identifiées par l'id de
   * leur titre). Sert à la touche Échap et au déplacement du focus clavier.
   */
  private readonly openModalTitleIds = computed(() => {
    const ids: string[] = [];
    // Un cabinet ouvert en modification s'affiche dans la page : seule la création est une fenêtre.
    if (this.isCreatingOfficeMode()) ids.push('office-modal-title');
    if (this.isUserModalOpen()) ids.push('user-account-modal-title');
    if (this.isCreateProfileModalOpen()) ids.push('create-access-profile-modal-title');
    if (this.isOfficeDelegationModalOpen()) ids.push('office-delegation-modal-title');
    if (this.isServiceTypeModalOpen()) ids.push('service-type-modal-title');
    if (this.webosteoImportConfirmOpen()) ids.push('webosteo-confirm-modal-title');
    return ids;
  });
  private trackedModalTitleIds: string[] = [];
  private readonly modalReturnFocusTargets: Array<HTMLElement | null> = [];

  /** Échap ferme la fenêtre du dessus (les confirmations « modifications non enregistrées » restent en place). */
  onEscapeKey(event: Event): void {
    if (event.defaultPrevented) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('.os-dp-popup, .dropdown-menu.show')) {
      // Un calendrier ou une liste déroulante ouverte se ferme d'abord.
      return;
    }

    const topModal = this.openModalTitleIds().at(-1);
    switch (topModal) {
      case 'webosteo-confirm-modal-title':
        if (this.isImportingWebosteo()) {
          // Même règle que le bouton Annuler, désactivé pendant l'import.
          return;
        }
        this.closeWebosteoImportConfirm();
        break;
      case 'service-type-modal-title':
        this.closeServiceTypeModal();
        break;
      case 'office-delegation-modal-title':
        this.closeOfficeDelegationModal();
        break;
      case 'create-access-profile-modal-title':
        this.closeCreateProfileModal();
        break;
      case 'user-account-modal-title':
        this.closeUserModal();
        break;
      case 'office-modal-title':
        this.closeOfficeModal();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  /**
   * Après un enregistrement refusé : place le curseur sur le premier champ en
   * erreur de la fenêtre du dessus (ou de la page), une fois l'affichage à jour.
   */
  private focusFirstInvalidField(): void {
    setTimeout(() => {
      const host = this.hostElement.nativeElement;
      const dialogs = host.querySelectorAll<HTMLElement>('[role="dialog"]');
      const scope = dialogs.length > 0 ? dialogs[dialogs.length - 1] : host;
      scope.querySelector<HTMLElement>('input.ng-invalid, select.ng-invalid, textarea.ng-invalid')?.focus();
    });
  }

  /** Champ refusé hors formulaire Angular : on y ramène le curseur. */
  private focusFieldById(id: string): void {
    setTimeout(() => this.hostElement.nativeElement.querySelector<HTMLElement>(`#${id}`)?.focus());
  }

  constructor() {
    this.api.getSetupStatus().then((status) => this.isSetupDemoInstance.set(status.demoInstance === true), () => undefined);
    // Offre hébergée (connue une fois /api/config chargée) : pas de rubrique Mises à jour,
    // son adresse ouvre la vue d'ensemble.
    effect(() => {
      if (this.config.isHosted() && this.activeSectionId() === 'updates') {
        untracked(() => this.selectSection('overview'));
      }
    });
    // Un seul cabinet : il est la cible de la reprise WebOsteo, et ses noms à compléter s'affichent d'emblée.
    effect(() => {
      const offices = this.offices();
      if (offices.length === 1 && untracked(this.webosteoTargetOfficeId) === null) {
        untracked(() => this.onWebosteoOfficeChange(String(offices[0].id)));
      }
    });
    // Focus clavier : il entre dans la fenêtre à l'ouverture et revient sur le
    // bouton d'origine à la fermeture.
    effect(() => {
      const ids = this.openModalTitleIds();
      const previous = this.trackedModalTitleIds;
      this.trackedModalTitleIds = ids;

      if (ids.length > previous.length) {
        const active = document.activeElement;
        this.modalReturnFocusTargets.push(active instanceof HTMLElement ? active : null);
        const titleId = ids.at(-1);
        setTimeout(() => {
          this.hostElement.nativeElement
            .querySelector<HTMLElement>(`[role="dialog"][aria-labelledby="${titleId}"]`)
            ?.focus();
        });
      } else if (ids.length < previous.length) {
        const target = this.modalReturnFocusTargets.pop();
        setTimeout(() => {
          if (target?.isConnected) {
            target.focus();
          }
        });
      }
    });

    if (this.isOfficeAdminOnlyMode()) {
      this.activeSectionId.set('offices');
      void this.loadCurrentUser();
      void this.loadOffices();
      return;
    }

    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      // Retour de la connexion Microsoft par redirection.
      const microsoft365 = params.get('microsoft365');
      if (microsoft365 === 'connecte') this.ms365Notice.set('Compte Microsoft 365 connecté.');
      if (microsoft365 === 'echec') this.ms365Error.set('La connexion à Microsoft 365 n\'a pas abouti. Recommencez, ou utilisez la connexion par code.');
      // Retour de la connexion Google.
      const google = params.get('google');
      if (google === 'connecte') this.googleNotice.set('Compte Google connecté. Choisissez maintenant la fiche du cabinet.');
      if (google === 'echec') this.googleError.set('La connexion à Google n\'a pas abouti. Recommencez.');
      // Un retour de connexion ouvre l'intégration concernée.
      this.requestedIntegrationId.set(params.get('integration') ?? (google ? 'google' : microsoft365 ? 'microsoft365' : ''));
      if (params.get('section')) this.mobilePanelOpen.set(true);
      this.restoreStateFromUrl(params.get('section') ?? '', params.get('onglet') ?? '', params.get('correction') ?? '');
    });

    try {
      this.secondAdminHintDismissed.set(localStorage.getItem(this.secondAdminHintKey()) === '1');
    } catch {
      // Stockage indisponible : la bannière s'affiche.
    }
    void this.loadAccessProfiles();
    void this.loadCurrentUser();
    void this.loadUsers();
    // Réservé aux administrateurs : l'appel échoue (403) pour les autres, le bloc reste caché.
    this.api.getMfaPolicy().then((policy) => this.mfaPolicy.set(policy), () => this.mfaPolicy.set(null));
    void this.loadOffices();
    void this.loadGeneralSettings();
  }

  ngOnDestroy(): void {
    this.stopOfficeDraftAutosave();
    clearTimeout(this.ms365PollTimer);
  }

  previousOfficeCreateStep(): void {
    const current = this.officeCreateStep();
    if (current <= 1) {
      return;
    }

    this.officeCreateStep.set((current - 1) as OfficeCreateStep);
  }

  async nextOfficeCreateStep(): Promise<void> {
    const current = this.officeCreateStep();
    if (!this.isOfficeCreateStepValid(current)) {
      this.markOfficeCreateStepTouched(current);
      return;
    }

    if (current >= 6) {
      return;
    }

    await this.persistOfficeDraft();
    this.officeCreateStep.set((current + 1) as OfficeCreateStep);
  }

  // Ordre du menu : les réglages du quotidien d'abord, l'administration technique ensuite.
  readonly sections: SettingsSection[] = [
    {
      id: 'overview',
      label: 'Vue d\'ensemble',
      icon: 'fa-solid fa-compass',
      summary: 'Où se trouve chaque réglage.',
      description: 'Où se trouve chaque réglage, et ce qu\'il reste à terminer.',
      items: []
    },
    {
      id: 'account',
      label: 'Mon compte',
      icon: 'fa-solid fa-circle-user',
      summary: 'Vos informations et préférences.',
      description: 'Vos informations personnelles, votre mot de passe et vos préférences d\'affichage.',
      items: []
    },
    {
      id: 'offices',
      label: 'Cabinets',
      icon: 'fa-solid fa-building',
      summary: 'Coordonnées, horaires, tarifs, agenda.',
      description: 'Coordonnées, horaires d\'ouverture, durée des séances, tarifs, moyens de paiement, agenda et lettres types de chaque cabinet.',
      items: [
        'Liste des cabinets',
        'Coordonnées et contacts',
        'Logo et identité visuelle'
      ]
    },
    {
      id: 'user-management',
      label: 'Utilisateurs',
      icon: 'fa-solid fa-users-gear',
      summary: 'Comptes de connexion et mots de passe.',
      description: 'Créez, modifiez ou désactivez les comptes des personnes qui se connectent au logiciel (praticiens, secrétariat).',
      items: [
        'Liste des utilisateurs actifs',
        'Création et suspension de comptes',
        'Réinitialisation d’accès'
      ]
    },
    {
      id: 'roles-and-access',
      label: 'Droits d\'accès',
      icon: 'fa-solid fa-user-shield',
      summary: 'Ce que chaque profil peut voir et faire.',
      description: 'Choisissez ce que chaque profil d\'utilisateur (praticien, secrétariat…) a le droit de voir et de faire dans le logiciel.',
      items: [
        'Profils standards et personnalisés',
        'Droits de lecture, modification et export',
        'Affectation des profils aux utilisateurs'
      ]
    },
    {
      id: 'data-management',
      label: 'Sauvegardes et données',
      icon: 'fa-solid fa-database',
      summary: 'Sauvegarder, restaurer, importer, corriger.',
      description: 'Mettez vos données à l\'abri avec une sauvegarde, récupérez-les après une panne, importez-les depuis un autre logiciel ou corrigez-les.',
      items: [
        'Sauvegarde et restauration de la base',
        'Export RGPD et archivage',
        'Import de données de test ou de reprise'
      ]
    },
    {
      id: 'updates',
      label: 'Mises à jour',
      icon: 'fa-solid fa-cloud-arrow-down',
      summary: 'Version installée et nouvelles versions.',
      description: 'Vérifiez si une nouvelle version du logiciel est disponible et installez-la en un clic. À faire en dehors des consultations.',
      items: ['Canal stable ou préversions', 'Notes de version', 'Installation avec sauvegarde et retour arrière automatique']
    },
    {
      id: 'audit-logs',
      label: 'Historique des actions',
      icon: 'fa-solid fa-clipboard-list',
      summary: 'Qui a fait quoi, et quand.',
      description: 'Le journal d\'audit\u00a0: la liste de qui a fait quoi et quand dans le logiciel. À consulter en cas de doute ou de contrôle.',
      items: ['Historique des actions', 'Filtrage des derniers événements', 'Suivi des opérations sensibles']
    },
    {
      id: 'integrations',
      label: 'Intégrations',
      icon: 'fa-solid fa-plug',
      summary: 'Connecter Doctolib, Microsoft 365 et Google Business.',
      description: 'Reliez OsteoSoft à des outils externes. Choisissez une intégration dans le menu pour la configurer.',
      items: ['Jetons d\'accès pour l\'extension Doctolib', 'Envoi des factures et documents depuis votre adresse Microsoft 365', 'Horaires du cabinet publiés sur sa fiche Google', 'Aucun identifiant Doctolib ni mot de passe Microsoft stocké']
    }
  ];

  readonly activeSectionId = signal<SettingsSectionId>('overview');
  readonly activeDataManagementTabId = signal<DataManagementTabId>('backup-restore');
  readonly dataManagementTabs: Array<{ id: DataManagementTabId; label: string }> = [
    { id: 'backup-restore', label: 'Sauvegarde et restauration' },
    { id: 'rgpd', label: 'Données personnelles (RGPD)' },
    { id: 'import', label: 'Importer des données' },
    { id: 'cleanup', label: 'Corriger les données' }
  ];
  readonly visibleDataManagementTabs = computed(() =>
    this.dataManagementTabs.filter((tab) => {
      if (tab.id === 'backup-restore') {
        return this.canManageDataBackupRestore();
      }
      if (tab.id === 'rgpd') {
        return this.canManageDataRgpd();
      }
      if (tab.id === 'import') {
        return this.canManageDataImport();
      }
      if (tab.id === 'cleanup') {
        return this.canManageDataCleanup();
      }
      return false;
    })
  );
  readonly cleanupTabs: Array<{ id: DataCleanupTabId; label: string }> = [
    { id: 'cities', label: 'Villes' },
    { id: 'banks', label: 'Banques' },
    { id: 'referred-by', label: 'Envoyés par' },
    { id: 'primary-doctors', label: 'Médecins traitants' },
    { id: 'duplicates', label: 'Doublons de patients' }
  ];

  // ── Menu des réglages ──
  readonly navItems: SettingsNavItem[] = [
    { id: 'overview', group: 'general', label: 'Vue d\'ensemble', icon: 'fa-solid fa-compass', hint: 'Où se trouve chaque réglage, et ce qu\'il reste à terminer.', keywords: 'accueil sommaire', sections: ['overview'] },
    { id: 'offices', group: 'general', label: 'Mes cabinets', icon: 'fa-solid fa-building', hint: 'Ajouter, ouvrir ou supprimer un cabinet.', keywords: 'cabinet créer nouveau lieu', sections: ['offices'] },
    { id: 'office-identity', group: 'office', label: 'Identité et coordonnées', icon: 'fa-solid fa-id-card', hint: 'Nom, logo, adresse, téléphones, e-mail, durée des séances.', keywords: 'fax site web pays devise email mail rgpd données personnelles information patients cnil', sections: ['offices'], officeTabs: ['general', 'contact-details'] },
    { id: 'office-agenda', group: 'office', label: 'Horaires et agenda', icon: 'fa-solid fa-calendar-days', hint: 'Jours et heures d\'ouverture, agenda du cabinet.', keywords: 'ouverture calendrier rendez-vous planning', sections: ['offices'], officeTabs: ['agendas'] },
    { id: 'office-consultations', group: 'office', label: 'Consultations', icon: 'fa-solid fa-stethoscope', hint: 'Motifs proposés selon le profil du patient.', keywords: 'motif profil adulte enfant nourrisson', sections: ['offices'], officeTabs: ['consultation-reasons'] },
    { id: 'office-billing', group: 'office', label: 'Factures et paiements', icon: 'fa-solid fa-file-invoice', hint: 'Tarifs, moyens de paiement, numérotation, modèle de facture.', keywords: 'prestation prix tva chèque espèces carte mutuelle sécurité sociale numéro', sections: ['offices'], officeTabs: ['billing'] },
    { id: 'office-letters', group: 'office', label: 'Courriers', icon: 'fa-solid fa-envelope-open-text', hint: 'Lettres types et relance de paiement.', keywords: 'lettre modèle relance impayé champs automatiques', sections: ['offices'], officeTabs: ['patient-letters'] },
    { id: 'office-team', group: 'office', label: 'Accès à ce cabinet', icon: 'fa-solid fa-user-check', hint: 'Qui travaille dans ce cabinet, et avec quels droits.', keywords: 'utilisateur délégation praticien secrétariat', sections: ['offices'], officeTabs: ['users-profiles'] },
    { id: 'account', group: 'people', label: 'Mon compte', icon: 'fa-solid fa-circle-user', hint: 'Vos informations, votre mot de passe, vos préférences d\'affichage.', keywords: 'profil siret adeli rpps signature thème sombre banque', sections: ['account'] },
    { id: 'team', group: 'people', label: 'Équipe et accès', icon: 'fa-solid fa-users-gear', hint: 'Comptes de connexion et droits de chaque profil.', keywords: 'utilisateur compte mot de passe droits profil rôle permission', sections: ['user-management', 'roles-and-access'] },
    { id: 'backups', group: 'system', label: 'Sauvegardes', icon: 'fa-solid fa-shield-halved', hint: 'Télécharger, restaurer, rappel, données personnelles (RGPD).', keywords: 'sauvegarde restauration export rgpd anonymisation conservation', sections: ['data-management'], dataTabs: ['backup-restore', 'rgpd'] },
    { id: 'import', group: 'system', label: 'Import et reprise', icon: 'fa-solid fa-file-import', hint: 'Reprendre WebOsteo, importer Excel ou CSV, corriger les fautes de saisie.', keywords: 'webosteo migration excel csv nettoyage villes banques médecins', sections: ['data-management'], dataTabs: ['import', 'cleanup'] },
    { id: 'system', group: 'system', label: 'Système', icon: 'fa-solid fa-server', hint: 'Mises à jour, historique des actions, Doctolib, Microsoft 365, Google.', keywords: 'version mise à jour journal audit sécurité intégration doctolib jeton extension microsoft 365 outlook e-mail email mail envoi facture google business fiche établissement maps horaires ouverture', sections: ['updates', 'audit-logs', 'integrations'] }
  ];
  readonly navSearch = signal('');
  /** Cabinet dont les rubriques sont proposées dans le menu. */
  readonly navOfficeId = signal<number | null>(null);
  readonly navOffice = computed(() => this.offices().find((office) => office.id === this.navOfficeId()) ?? this.offices()[0] ?? null);
  readonly isEditingOffice = computed(() => this.isOfficeModalOpen() && this.editingOfficeId() !== null);

  /** Offre hébergée : la rubrique Système n'annonce plus les mises à jour (gérées par l'hébergeur). */
  private readonly modeNavItems = computed(() => this.config.isHosted()
    ? this.navItems.map((item) => (item.id === 'system'
      ? { ...item, hint: 'Historique des actions, Doctolib, Microsoft 365, Google.' }
      : item))
    : this.navItems);

  private readonly allowedNavItems = computed(() => {
    const sectionIds = new Set(this.visibleSections().map((section) => section.id));
    const dataTabIds = new Set(this.visibleDataManagementTabs().map((tab) => tab.id));
    return this.modeNavItems().filter((item) =>
      item.sections.some((id) => sectionIds.has(id))
      && (!item.dataTabs || item.dataTabs.some((id) => dataTabIds.has(id)))
      && (!item.officeTabs || this.offices().some((office) => this.canUpdateOffice(office.id)))
    );
  });

  readonly navGroups = computed(() => {
    const query = normalizeSearchText(this.navSearch());
    const items = this.allowedNavItems().filter((item) =>
      !query || normalizeSearchText(`${item.label} ${item.hint} ${item.keywords}`).includes(query)
    );
    const groups: Array<{ id: SettingsNavGroupId; title: string }> = [
      { id: 'general', title: 'Général' },
      { id: 'office', title: this.navOffice()?.name ?? 'Cabinet' },
      { id: 'people', title: 'Vous et votre équipe' },
      { id: 'system', title: 'Données et système' }
    ];
    return groups
      .map((group) => ({ ...group, items: items.filter((item) => item.group === group.id) }))
      .filter((group) => group.items.length > 0);
  });

  readonly activeNavItem = computed(() => {
    const sectionId = this.activeSectionId();
    const find = (predicate: (item: SettingsNavItem) => boolean | undefined) => this.modeNavItems().find(predicate);
    if (sectionId === 'offices') {
      const tab = this.officeModalTab();
      return (this.isEditingOffice() ? find((item) => item.officeTabs?.includes(tab)) : undefined) ?? find((item) => item.id === 'offices')!;
    }
    if (sectionId === 'data-management') {
      const tab = this.activeDataManagementTabId();
      return find((item) => item.dataTabs?.includes(tab)) ?? find((item) => item.id === 'backups')!;
    }
    return find((item) => !item.officeTabs && item.sections.includes(sectionId)) ?? this.modeNavItems()[0];
  });

  /** Rubriques réunies sous l'entrée de menu ouverte (onglets affichés s'il y en a plusieurs). */
  readonly activeNavSections = computed(() => {
    const ids = this.activeNavItem().sections;
    return this.visibleSections().filter((section) => ids.includes(section.id));
  });

  readonly navDataTabs = computed(() => {
    const ids = this.activeNavItem().dataTabs ?? [];
    return this.visibleDataManagementTabs().filter((tab) => ids.includes(tab.id));
  });

  /** Ce qu'il reste à régler, d'après les données réelles (vue d'ensemble). */
  readonly overviewTodos = computed(() => {
    const todos: Array<{ label: string; detail: string; navId: string; officeId?: number }> = [];
    if (!this.isOfficesLoading() && this.offices().length === 0) {
      todos.push({ label: 'Créer votre premier cabinet', detail: 'Un cabinet porte vos coordonnées, vos horaires et vos tarifs.', navId: 'offices' });
    }
    for (const office of this.offices()) {
      if (!office.addressLine1 || !office.city) {
        todos.push({ label: `Compléter l'adresse de ${office.name}`, detail: 'Elle figure sur vos factures et vos courriers.', navId: 'office-identity', officeId: office.id });
      }
      if (office.serviceTypes.length === 0) {
        todos.push({ label: `Ajouter les tarifs de ${office.name}`, detail: 'Sans tarif, la facture d\'une consultation est à remplir à la main.', navId: 'office-billing', officeId: office.id });
      }
    }
    if (this.hasLoadedGeneralSettings() && !this.lastBackupAt() && this.canManageDataBackupRestore()) {
      todos.push({ label: 'Télécharger une première sauvegarde', detail: 'Aucune sauvegarde n\'a encore été téléchargée depuis ce logiciel.', navId: 'backups' });
    }
    const allowed = new Set(this.allowedNavItems().map((item) => item.id));
    return todos.filter((todo) => allowed.has(todo.navId));
  });
  private readonly hasLoadedGeneralSettings = signal(false);

  readonly overviewGroups = computed(() => {
    const titles: Record<SettingsNavGroupId, string> = {
      general: 'Général',
      office: this.navOffice()?.name ?? 'Cabinet',
      people: 'Vous et votre équipe',
      system: 'Données et système'
    };
    const items = this.allowedNavItems().filter((item) => item.id !== 'overview');
    return (Object.keys(titles) as SettingsNavGroupId[])
      .map((id) => ({ id, title: titles[id], items: items.filter((item) => item.group === id) }))
      .filter((group) => group.items.length > 0);
  });

  /**
   * Sur téléphone et petite tablette, le menu et la rubrique ne tiennent pas côte à côte : on montre
   * l'un ou l'autre (sans effet sur ordinateur, où les deux restent visibles).
   */
  readonly mobilePanelOpen = signal(false);

  /** Affiche la rubrique choisie en haut de l'écran. */
  private showMobilePanel(): void {
    this.mobilePanelOpen.set(true);
    setTimeout(() => this.hostElement.nativeElement.querySelector('.set-layout')?.scrollIntoView({ block: 'start' }));
  }

  /** Revient à la liste des rubriques. */
  backToMobileMenu(): void {
    this.mobilePanelOpen.set(false);
    setTimeout(() => this.hostElement.nativeElement.scrollIntoView({ block: 'start' }));
  }

  selectNavItem(item: SettingsNavItem): void {
    this.showMobilePanel();
    if (item.officeTabs) {
      this.openOfficePage(item.officeTabs[0]);
      return;
    }
    if (!this.leaveOfficeEditor()) {
      return;
    }
    const visibleIds = this.visibleSections().map((section) => section.id);
    const current = this.activeSectionId();
    const sectionId = item.sections.includes(current) ? current : item.sections.find((id) => visibleIds.includes(id));
    if (!sectionId) {
      return;
    }
    this.selectSection(sectionId);
    if (item.dataTabs && !item.dataTabs.includes(this.activeDataManagementTabId())) {
      const tab = this.visibleDataManagementTabs().find((candidate) => item.dataTabs!.includes(candidate.id));
      if (tab) {
        this.selectDataManagementTab(tab.id);
      }
    }
  }

  openNavById(navId: string, officeId?: number): void {
    const item = this.navItems.find((candidate) => candidate.id === navId);
    if (item?.officeTabs) {
      this.showMobilePanel();
      this.openOfficePage(item.officeTabs[0], officeId);
    } else if (item) {
      this.selectNavItem(item);
    }
  }

  /** Ouvre une rubrique d'un cabinet dans la page (le cabinet du menu par défaut). */
  openOfficePage(tabId: OfficeModalTabId, officeId: number | undefined = this.navOffice()?.id): void {
    if (!officeId) {
      this.selectSection('offices');
      return;
    }
    if (!this.isEditingOffice() || this.editingOfficeId() !== officeId) {
      if (!this.leaveOfficeEditor()) {
        return;
      }
      this.openOfficeModal(officeId);
      if (!this.isEditingOffice()) {
        return;
      }
    }
    if (this.activeSectionId() !== 'offices') {
      this.selectSection('offices');
    }
    this.selectOfficeModalTab(tabId);
  }

  /** Liste déroulante du menu : change de cabinet en restant sur la même rubrique. */
  switchNavOffice(select: HTMLSelectElement): void {
    const officeId = Number(select.value);
    if (this.isEditingOffice()) {
      this.openOfficePage(this.officeModalTab(), officeId);
      // Changement refusé (modifications non enregistrées gardées) : la liste revient au cabinet ouvert.
      select.value = String(this.editingOfficeId());
    } else {
      this.navOfficeId.set(officeId);
    }
  }

  /** Ferme le cabinet ouvert ; faux si l'utilisateur préfère garder ses modifications. */
  private leaveOfficeEditor(): boolean {
    if (this.isEditingOffice()) {
      this.closeOfficeModal();
    }
    return !this.isEditingOffice();
  }

  /** Garde de route : quitter les paramètres avec un cabinet modifié demande confirmation. */
  confirmLeave(): boolean {
    return this.leaveOfficeEditor();
  }

  /** Recharge le cabinet ouvert depuis ses derniers réglages enregistrés, sur la même rubrique. */
  private reloadOfficeEditor(officeId: number): void {
    const tab = this.officeModalTab();
    this.openOfficeModal(officeId);
    this.selectOfficeModalTab(tab);
  }

  discardOfficeChanges(): void {
    const officeId = this.editingOfficeId();
    if (!officeId || !globalThis.confirm('Annuler les modifications ?\n\nLe cabinet retrouvera ses derniers réglages enregistrés.')) {
      return;
    }
    this.reloadOfficeEditor(officeId);
  }

  readonly activeSection = computed(
    () => this.visibleSections().find((section) => section.id === this.activeSectionId()) ?? this.visibleSections()[0]
  );

  readonly isUserSignatureImage = computed(() => this.userSignatureValue().startsWith('data:image/'));

  readonly userCabinetOptions = computed(() => {
    return this.offices()
      .map((office) => ({ id: office.id, name: office.name.trim() }))
      .filter((office) => !!office.name)
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  });

  readonly agendaUserVisibilityOptions = computed(() => {
    return this.users()
      .filter((user) => user.isActive)
      .map((user) => ({
        id: user.id,
        label: this.getUserDisplayName(user)
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'fr'));
  });

  readonly officeCalendars = computed(() => {
    const officeId = this.editingOfficeId();
    if (!officeId) {
      return [] as EditableLocalCalendar[];
    }

    return this.localCalendars()
      .filter((calendar) => calendar.officeId === officeId)
      .sort((a, b) => a.displayOrder - b.displayOrder);
  });

  readonly officeDelegationUserOptions = computed(() => {
    const officeId = this.editingOfficeId();
    if (!officeId) {
      return [] as Array<{ id: number; label: string }>;
    }

    const optionsById = new Map<number, { id: number; label: string }>();

    // Include all active users
    for (const user of this.users().filter((u) => u.isActive)) {
      optionsById.set(user.id, {
        id: user.id,
        label: this.getUserDisplayName(user)
      });
    }

    // Keep existing delegations displayable even if a user is inactive or no longer linked to this office.
    for (const delegation of this.officeUserDelegations()) {
      const delegatedUserId = Number(delegation.userId);
      if (!Number.isInteger(delegatedUserId) || delegatedUserId <= 0 || optionsById.has(delegatedUserId)) {
        continue;
      }

      const user = this.users().find((item) => item.id === delegatedUserId);
      optionsById.set(delegatedUserId, {
        id: delegatedUserId,
        label: user ? this.getUserDisplayName(user) : `Utilisateur #${delegatedUserId} (introuvable)`
      });
    }

    return Array.from(optionsById.values())
      .sort((a, b) => a.label.localeCompare(b.label, 'fr'));
  });

  readonly officeDelegationProfileOptions = computed(() => {
    const optionsById = new Map<string, { id: string; label: string }>();

    for (const profile of this.profiles()) {
      optionsById.set(profile.id, {
        id: profile.id,
        label: profile.label
      });
    }

    // Keep existing delegations displayable if a profile was removed from the active list.
    for (const delegation of this.officeUserDelegations()) {
      const delegatedProfileId = String(delegation.profileId ?? '').trim();
      if (!delegatedProfileId || optionsById.has(delegatedProfileId)) {
        continue;
      }

      optionsById.set(delegatedProfileId, {
        id: delegatedProfileId,
        label: `Profil ${delegatedProfileId} (archivé)`
      });
    }

    return Array.from(optionsById.values())
      .sort((a, b) => a.label.localeCompare(b.label, 'fr'));
  });

  /** Users available to receive a new delegation (excludes users who already have one). */
  readonly officeDelegationAvailableUserOptions = computed(() => {
    const usedUserIds = new Set(
      this.officeUserDelegations()
        .map((item) => Number(item.userId))
        .filter((id) => Number.isInteger(id) && id > 0)
    );

    return this.officeDelegationUserOptions()
      .filter((option) => !usedUserIds.has(option.id));
  });

  readonly isEditingOfficeDelegation = computed(() => this.editingOfficeDelegationTempKey() !== null);

  readonly selectedEditableUser = computed(() => {
    const userId = this.selectedUserId();
    if (!userId) {
      return null;
    }

    return this.users().find((user) => user.id === userId) ?? null;
  });

  readonly isEditingAdminUser = computed(() => {
    const selectedUser = this.selectedEditableUser();
    return Boolean(selectedUser && selectedUser.username === 'admin');
  });

  readonly isEditingOwnProfile = computed(() => {
    const currentUser = this.currentUser();
    const selectedUser = this.selectedEditableUser();
    return Boolean(currentUser && selectedUser && currentUser.id === selectedUser.id);
  });

  readonly selectedUserCabinetDelegations = computed(() => {
    const userId = this.selectedUserId();
    if (!userId) {
      return [] as Array<{
        officeId: number;
        officeName: string;
        profileId: string | null;
        profileLabel: string;
        isConfigured: boolean;
      }>;
    }

    const selectedOfficeIds = [...new Set(
      this.selectedUserOfficeIds()
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0)
    )];

    if (selectedOfficeIds.length === 0) {
      return [];
    }

    return selectedOfficeIds
      .map((officeId) => {
        const office = this.offices().find((item) => item.id === officeId);
        const officeName = office?.name?.trim() || `Cabinet #${officeId}`;
        const delegation = office?.officeUserDelegations.find((item) => Number(item.userId) === userId) ?? null;

        if (!delegation) {
          return {
            officeId,
            officeName,
            profileId: null,
            profileLabel: 'Aucun profil défini pour ce cabinet',
            isConfigured: false
          };
        }

        return {
          officeId,
          officeName,
          profileId: delegation.profileId,
          profileLabel: delegation.profileLabel || delegation.profileId,
          isConfigured: true
        };
      })
      .sort((a, b) => a.officeName.localeCompare(b.officeName, 'fr'));
  });

  /**
   * Etat partageable dans l'URL : ?section=…&onglet=…&correction=…
   * (section = rubrique, onglet = onglet de « Gestion des données », correction =
   * liste à corriger). Restauré au chargement et au bouton Précédent du navigateur.
   * La valeur historique « mises-a-jour » est conservée telle quelle.
   */
  private isRestoringStateFromUrl = false;

  private restoreStateFromUrl(sectionParam: string, tabParam: string, cleanupParam: string): void {
    // Pendant la restauration, on ne réécrit pas l'URL à chaque étape : une seule fois à la fin.
    this.isRestoringStateFromUrl = true;
    try {
      this.applyStateFromUrl(sectionParam, tabParam, cleanupParam);
    } finally {
      this.isRestoringStateFromUrl = false;
    }
    this.syncStateToUrl();
  }

  private applyStateFromUrl(sectionParam: string, tabParam: string, cleanupParam: string): void {
    const sectionId = SECTION_QUERY_ALIASES[sectionParam]
      ?? this.sections.find((section) => section.id === sectionParam)?.id
      ?? 'overview';
    if (sectionId !== this.activeSectionId()) {
      this.selectSection(sectionId);
    }

    if (this.activeSectionId() !== 'data-management') {
      return;
    }

    const tab = this.visibleDataManagementTabs().find((item) => item.id === tabParam);
    const cleanupTab = this.cleanupTabs.find((item) => item.id === cleanupParam);
    if (cleanupTab && cleanupTab.id !== this.activeCleanupTabId() && (tab?.id ?? this.activeDataManagementTabId()) === 'cleanup') {
      // La liste à corriger est positionnée avant l'onglet : un seul chargement.
      this.activeCleanupTabId.set(cleanupTab.id);
      this.cleanupDoctorSuggestions.set([]);
      if (!tab || tab.id === this.activeDataManagementTabId()) {
        void this.loadCleanupRows();
      }
    }
    if (tab && tab.id !== this.activeDataManagementTabId()) {
      this.selectDataManagementTab(tab.id);
    }
  }

  /** Recopie la rubrique et les onglets actifs dans l'URL, sans créer d'entrée d'historique. */
  private syncStateToUrl(): void {
    if (this.isOfficeAdminOnlyMode() || this.isRestoringStateFromUrl) {
      return;
    }

    const sectionId = this.activeSectionId();
    const alias = Object.keys(SECTION_QUERY_ALIASES).find((key) => SECTION_QUERY_ALIASES[key] === sectionId);
    const isDataManagement = sectionId === 'data-management';
    const tabId = isDataManagement ? this.activeDataManagementTabId() : null;

    const queryParams: Record<string, string | null> = {
      section: sectionId === 'overview' ? null : (alias ?? sectionId),
      onglet: tabId,
      correction: tabId === 'cleanup' ? this.activeCleanupTabId() : null,
      integration: sectionId === 'integrations' && this.requestedIntegrationId() ? this.activeIntegrationId() : null
    };
    const current = this.route.snapshot.queryParamMap;
    if (Object.keys(queryParams).every((key) => current.get(key) === queryParams[key])) {
      return;
    }

    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
  }

  selectSection(sectionId: SettingsSectionId): void {
    const allowedSectionIds = new Set(this.visibleSections().map((section) => section.id));
    if (!allowedSectionIds.has(sectionId)) {
      return;
    }

    this.activeSectionId.set(sectionId);

    if (sectionId === 'user-management' && this.users().length === 0) {
      void this.loadUsers();
    }

    if (sectionId === 'user-management' && this.offices().length === 0 && !this.isOfficesLoading()) {
      void this.loadOffices();
    }

    if (sectionId === 'data-management' && this.offices().length === 0 && !this.isOfficesLoading()) {
      void this.loadOffices();
    }

    if (sectionId === 'data-management') {
      const currentTabId = this.activeDataManagementTabId();
      const isCurrentTabVisible = this.visibleDataManagementTabs().some((tab) => tab.id === currentTabId);
      if (!isCurrentTabVisible) {
        const fallbackTabId = this.visibleDataManagementTabs()[0]?.id ?? null;
        if (fallbackTabId) {
          this.activeDataManagementTabId.set(fallbackTabId);
        }
      }
      void this.loadGeneralSettings();
    }



    if (sectionId === 'offices' && this.offices().length === 0 && !this.isOfficesLoading()) {
      void this.loadOffices();
    }

    if (sectionId === 'audit-logs' && this.auditLogs().length === 0 && !this.isAuditLogsLoading()) {
      void this.loadAuditLogs();
    }

    if (sectionId === 'audit-logs' && this.setupSecurityLogs().length === 0 && !this.isSetupSecurityLogsLoading()) {
      void this.loadSetupSecurityLogs();
    }

    if (sectionId === 'integrations') {
      if (this.offices().length === 0 && !this.isOfficesLoading()) {
        void this.loadOffices();
      }
      if (this.canUseDoctolibIntegration()) {
        void this.loadDoctolibTokens();
      }
      void this.loadMicrosoft365();
      void this.loadSmtp();
      if (this.canConfigureMicrosoft365()) {
        void this.loadGoogleBusiness();
      }
    }

    this.syncStateToUrl();
  }

  private ms365OfficeId(): number | null {
    return this.auth.activeOfficeId() ?? this.offices()[0]?.id ?? null;
  }

  private ms365Failure(error: unknown, fallback: string): string {
    const detail = error instanceof HttpErrorResponse ? String(error.error?.detail ?? '').trim() : '';
    const message = apiErrorMessage(error, fallback);
    return detail ? `${message} Réponse de Microsoft : ${detail}` : message;
  }

  async loadMicrosoft365(): Promise<void> {
    try {
      const state = await this.api.getMicrosoft365State(this.ms365OfficeId());
      this.ms365Settings.set(state.settings);
      this.ms365ClientId.set(state.settings?.clientId ?? '');
      this.ms365TenantId.set(state.settings?.tenantId === 'organizations' ? '' : state.settings?.tenantId ?? '');
      this.email.account.set(state.account);
    } catch (error) {
      this.ms365Error.set(this.ms365Failure(error, 'Impossible de charger l\'état de Microsoft 365.'));
    }
  }

  async saveMicrosoft365Settings(): Promise<void> {
    const officeId = this.ms365OfficeId();
    if (!officeId || this.ms365Busy()) return;
    this.ms365Busy.set(true);
    this.ms365Error.set('');
    this.ms365Notice.set('');
    try {
      const settings = await this.api.saveMicrosoft365Settings(officeId, this.ms365ClientId().trim(), this.ms365TenantId().trim());
      this.ms365Settings.set(settings);
      this.ms365Notice.set(settings ? 'Application Microsoft 365 enregistrée pour ce cabinet.' : 'Configuration Microsoft 365 supprimée pour ce cabinet.');
    } catch (error) {
      this.ms365Error.set(this.ms365Failure(error, 'Impossible d\'enregistrer la configuration.'));
    } finally {
      this.ms365Busy.set(false);
    }
  }

  async startMicrosoft365DeviceFlow(): Promise<void> {
    const officeId = this.ms365OfficeId();
    if (!officeId || this.ms365Busy()) return;
    this.ms365Busy.set(true);
    this.ms365Error.set('');
    this.ms365Notice.set('');
    try {
      const code = await this.api.startMicrosoft365DeviceFlow(officeId);
      this.ms365DeviceCode.set(code);
      this.scheduleMicrosoft365Poll(code.interval);
    } catch (error) {
      this.ms365Error.set(this.ms365Failure(error, 'Impossible de démarrer la connexion.'));
    } finally {
      this.ms365Busy.set(false);
    }
  }

  private scheduleMicrosoft365Poll(intervalSeconds: number): void {
    clearTimeout(this.ms365PollTimer);
    this.ms365PollTimer = setTimeout(async () => {
      if (!this.ms365DeviceCode()) return;
      try {
        const result = await this.api.pollMicrosoft365DeviceFlow();
        if (result.status === 'pending') {
          this.scheduleMicrosoft365Poll(intervalSeconds);
          return;
        }
        this.ms365DeviceCode.set(null);
        if (result.status === 'connected') {
          this.email.account.set(result.account ?? null);
          this.ms365Notice.set('Compte Microsoft 365 connecté.');
        } else {
          this.ms365Error.set(result.status === 'declined' ? 'Connexion refusée sur la page Microsoft.' : 'Le code a expiré. Recommencez.');
        }
      } catch (error) {
        this.ms365DeviceCode.set(null);
        this.ms365Error.set(this.ms365Failure(error, 'La connexion à Microsoft 365 a échoué.'));
      }
    }, Math.max(2, intervalSeconds) * 1000);
  }

  cancelMicrosoft365DeviceFlow(): void {
    clearTimeout(this.ms365PollTimer);
    this.ms365DeviceCode.set(null);
  }

  async connectMicrosoft365ByRedirect(): Promise<void> {
    const officeId = this.ms365OfficeId();
    if (!officeId || this.ms365Busy()) return;
    this.ms365Busy.set(true);
    this.ms365Error.set('');
    try {
      window.location.assign(await this.api.getMicrosoft365AuthorizeUrl(officeId, window.location.origin));
    } catch (error) {
      this.ms365Error.set(this.ms365Failure(error, 'Impossible de démarrer la connexion.'));
      this.ms365Busy.set(false);
    }
  }

  async disconnectMicrosoft365(): Promise<void> {
    this.ms365Error.set('');
    this.ms365Notice.set('');
    try {
      await this.api.disconnectMicrosoft365();
      this.email.account.set(null);
      this.ms365Notice.set('Compte Microsoft 365 déconnecté. OsteoSoft n\'a plus accès à votre boîte.');
    } catch (error) {
      this.ms365Error.set(this.ms365Failure(error, 'Impossible de déconnecter le compte.'));
    }
  }

  // --- Envoi d'e-mail (SMTP) : la boîte du praticien, quel que soit son fournisseur ---
  // Réglages repris des pages d'aide officielles des fournisseurs (décembre 2026).
  readonly smtpPresets: { id: string; label: string; host: string; port: number; security: SmtpSecurity; note: string }[] = [
    { id: 'gmail', label: 'Gmail', host: 'smtp.gmail.com', port: 587, security: 'starttls',
      note: 'Gmail refuse votre mot de passe habituel : activez la validation en deux étapes, puis créez un « mot de passe d\'application » (16 caractères) dans votre compte Google, rubrique Sécurité. Il n\'est pas proposé pour les comptes protégés par une clé de sécurité seule ni pour ceux gérés par une organisation.' },
    { id: 'yahoo', label: 'Yahoo', host: 'smtp.mail.yahoo.com', port: 465, security: 'ssl',
      note: 'Yahoo demande un « mot de passe d\'application », à créer dans la sécurité de votre compte Yahoo.' },
    { id: 'icloud', label: 'iCloud', host: 'smtp.mail.me.com', port: 587, security: 'starttls',
      note: 'Apple demande un « mot de passe pour app », à créer sur account.apple.com (la double authentification doit être activée). L\'adresse d\'expédition doit être votre adresse iCloud.' },
    { id: 'ovh', label: 'OVHcloud (MX Plan)', host: 'ssl0.ovh.net', port: 465, security: 'ssl',
      note: 'Identifiant : l\'adresse e-mail complète ; mot de passe : celui de la boîte.' },
    { id: 'other', label: 'Autre fournisseur', host: '', port: 465, security: 'ssl',
      note: 'Cherchez « SMTP » dans l\'aide de votre fournisseur (Orange, Free, SFR, La Poste, Infomaniak, hébergeur de votre nom de domaine…) : il indique le serveur, le port et le chiffrement à utiliser.' }
  ];
  readonly smtpPresetId = signal('gmail');
  readonly smtpPreset = computed(() => this.smtpPresets.find((preset) => preset.id === this.smtpPresetId()) ?? this.smtpPresets[0]);
  readonly smtpHost = signal('smtp.gmail.com');
  readonly smtpPort = signal(587);
  readonly smtpSecurity = signal<SmtpSecurity>('starttls');
  readonly smtpUsername = signal('');
  readonly smtpPassword = signal('');
  readonly smtpEmail = signal('');
  readonly smtpDisplayName = signal('');
  readonly smtpCopyToSelf = signal(true);
  readonly smtpBusy = signal(false);
  readonly smtpError = signal('');
  readonly smtpNotice = signal('');

  selectSmtpPreset(id: string): void {
    this.smtpPresetId.set(id);
    const preset = this.smtpPreset();
    this.smtpHost.set(preset.host);
    this.smtpPort.set(preset.port);
    this.smtpSecurity.set(preset.security);
  }

  async loadSmtp(): Promise<void> {
    try {
      const { account } = await this.api.getSmtpAccount();
      this.email.smtpAccount.set(account);
      if (account) this.fillSmtpForm(account);
    } catch (error) {
      this.smtpError.set(apiErrorMessage(error, 'Impossible de charger les réglages d\'envoi.'));
    }
  }

  private fillSmtpForm(account: SmtpAccount): void {
    this.smtpPresetId.set(this.smtpPresets.find((preset) => preset.host === account.host)?.id ?? 'other');
    this.smtpHost.set(account.host);
    this.smtpPort.set(account.port);
    this.smtpSecurity.set(account.security);
    this.smtpUsername.set(account.username);
    this.smtpPassword.set('');
    this.smtpEmail.set(account.email);
    this.smtpDisplayName.set(account.displayName);
    this.smtpCopyToSelf.set(account.copyToSelf);
  }

  async saveSmtp(): Promise<void> {
    if (this.smtpBusy()) return;
    this.smtpBusy.set(true);
    this.smtpError.set('');
    this.smtpNotice.set('');
    try {
      const { account } = await this.api.saveSmtpAccount({
        host: this.smtpHost().trim(), port: Number(this.smtpPort()), security: this.smtpSecurity(),
        username: this.smtpUsername().trim(), password: this.smtpPassword(), email: this.smtpEmail().trim(),
        displayName: this.smtpDisplayName().trim(), copyToSelf: this.smtpCopyToSelf()
      });
      this.email.smtpAccount.set(account);
      this.fillSmtpForm(account);
      this.smtpNotice.set(this.email.account()
        ? 'Connexion vérifiée et réglages enregistrés. Microsoft 365 étant connecté, c\'est lui qui envoie : déconnectez-le pour passer par cette boîte.'
        : 'Connexion vérifiée et réglages enregistrés. Les boutons « Envoyer par e-mail » sont disponibles.');
    } catch (error) {
      const detail = error instanceof HttpErrorResponse ? String(error.error?.detail ?? '').trim() : '';
      const message = apiErrorMessage(error, 'Impossible d\'enregistrer les réglages d\'envoi.');
      this.smtpError.set(detail ? `${message} Réponse du serveur : ${detail}` : message);
    } finally {
      this.smtpBusy.set(false);
    }
  }

  async deleteSmtp(): Promise<void> {
    this.smtpError.set('');
    this.smtpNotice.set('');
    try {
      await this.api.deleteSmtpAccount();
      this.email.smtpAccount.set(null);
      this.smtpPassword.set('');
      this.smtpNotice.set('Réglages d\'envoi supprimés, mot de passe compris.');
    } catch (error) {
      this.smtpError.set(apiErrorMessage(error, 'Impossible de supprimer les réglages d\'envoi.'));
    }
  }

  formatGooglePublishedAt(iso: string): string {
    return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
  }

  formatOpeningRanges(ranges: { start: string; end: string }[] | undefined): string {
    return ranges?.length ? ranges.map((range) => `${range.start} – ${range.end}`).join(', ') : 'Fermé';
  }

  /** Lance une action Google Business sur le cabinet actif, avec indicateur d'attente et message d'erreur. */
  private async runGoogle(fallback: string, action: (officeId: number) => Promise<void>): Promise<void> {
    const officeId = this.ms365OfficeId();
    if (!officeId || this.googleBusy()) return;
    this.googleBusy.set(true);
    this.googleError.set('');
    try {
      await action(officeId);
    } catch (error) {
      this.googleError.set(this.ms365Failure(error, fallback).replace('Réponse de Microsoft', 'Réponse de Google'));
      // Accès révoqué : le serveur a déconnecté le cabinet, l'affichage doit suivre.
      if (error instanceof HttpErrorResponse && error.error?.code === 'reconnect') {
        this.googleState.update((state) => state && { ...state, connected: false, location: null });
        this.googleHours.set(null);
      }
    } finally {
      this.googleBusy.set(false);
    }
  }

  private applyGoogleState(state: GoogleBusinessState): void {
    this.googleState.set(state);
    this.googleClientId.set(state.clientId);
    this.googleClientSecret.set('');
    this.googleLocationName.set(state.location?.name ?? '');
  }

  loadGoogleBusiness(): Promise<void> {
    return this.runGoogle('Impossible de charger l\'état de Google Business.', async (officeId) => {
      this.applyGoogleState(await this.api.getGoogleBusinessState(officeId));
    });
  }

  saveGoogleBusinessSettings(): Promise<void> {
    this.googleNotice.set('');
    return this.runGoogle('Impossible d\'enregistrer la configuration.', async (officeId) => {
      this.applyGoogleState(await this.api.saveGoogleBusinessSettings(officeId, this.googleClientId().trim(), this.googleClientSecret().trim()));
      this.googleLocations.set(null);
      this.googleHours.set(null);
      this.googleNotice.set(this.googleState()?.clientId ? 'Projet Google enregistré pour ce cabinet.' : 'Configuration Google supprimée pour ce cabinet.');
    });
  }

  connectGoogleBusiness(): Promise<void> {
    return this.runGoogle('Impossible de démarrer la connexion.', async (officeId) => {
      window.location.assign(await this.api.getGoogleBusinessAuthorizeUrl(officeId, window.location.origin));
    });
  }

  disconnectGoogleBusiness(): Promise<void> {
    return this.runGoogle('Impossible de déconnecter le compte.', async (officeId) => {
      this.applyGoogleState(await this.api.disconnectGoogleBusiness(officeId));
      this.googleLocations.set(null);
      this.googleHours.set(null);
      this.googleNotice.set('Compte Google déconnecté. OsteoSoft n\'a plus accès à la fiche.');
    });
  }

  loadGoogleBusinessLocations(): Promise<void> {
    return this.runGoogle('Impossible de lire les fiches gérées par ce compte.', async (officeId) => {
      this.googleLocations.set(await this.api.getGoogleBusinessLocations(officeId));
    });
  }

  selectGoogleBusinessLocation(): Promise<void> {
    this.googleNotice.set('');
    return this.runGoogle('Impossible d\'enregistrer la fiche.', async (officeId) => {
      this.applyGoogleState(await this.api.selectGoogleBusinessLocation(officeId, this.googleLocationName()));
      this.googleLocations.set(null);
      this.googleHours.set(null);
    });
  }

  compareGoogleBusinessHours(): Promise<void> {
    this.googleNotice.set('');
    return this.runGoogle('Impossible de lire les horaires de la fiche Google.', async (officeId) => {
      this.googleHours.set(await this.api.getGoogleBusinessHours(officeId));
    });
  }

  publishGoogleBusinessHours(): Promise<void> {
    return this.runGoogle('Les horaires n\'ont pas été publiés.', async (officeId) => {
      this.applyGoogleState(await this.api.publishGoogleBusinessHours(officeId));
      this.googleHours.set(null);
      this.googleNotice.set('Horaires publiés sur la fiche Google. Google peut mettre quelques minutes à les afficher.');
    });
  }

  async loadDoctolibTokens(): Promise<void> {
    this.isLoadingDoctolibTokens.set(true);
    this.doctolibError.set('');
    try {
      this.doctolibTokens.set(await this.api.getDoctolibTokens());
    } catch {
      this.doctolibError.set('Impossible de charger les jetons Doctolib.');
    } finally {
      this.isLoadingDoctolibTokens.set(false);
    }
  }

  async createDoctolibToken(): Promise<void> {
    if (this.isCreatingDoctolibToken()) {
      return;
    }
    this.isCreatingDoctolibToken.set(true);
    this.doctolibError.set('');
    this.doctolibCopied.set(false);
    try {
      const created = await this.api.createDoctolibToken({
        label: this.doctolibTokenLabel().trim(),
        officeId: this.doctolibTokenOfficeId(),
        password: this.doctolibTokenPassword()
      });
      this.doctolibCreatedToken.set(created.token);
      this.doctolibTokenLabel.set('');
      this.doctolibTokenPassword.set('');
      await this.loadDoctolibTokens();
    } catch (error) {
      this.doctolibError.set(error instanceof HttpErrorResponse && error.status === 403
        ? 'Mot de passe incorrect : saisissez votre mot de passe de connexion pour générer un jeton.'
        : 'La génération du jeton a échoué.');
    } finally {
      this.isCreatingDoctolibToken.set(false);
    }
  }

  async revokeDoctolibToken(id: number): Promise<void> {
    this.doctolibError.set('');
    try {
      await this.api.revokeDoctolibToken(id);
      this.doctolibCreatedToken.set(null);
      this.doctolibCopied.set(false);
      await this.loadDoctolibTokens();
    } catch {
      this.doctolibError.set('La révocation du jeton a échoué.');
    }
  }

  async copyDoctolibToken(): Promise<void> {
    const token = this.doctolibCreatedToken();
    if (!token) {
      return;
    }
    try {
      await navigator.clipboard.writeText(token);
      this.doctolibCopied.set(true);
    } catch {
      this.doctolibCopied.set(false);
    }
  }

  dismissDoctolibCreatedToken(): void {
    this.doctolibCreatedToken.set(null);
    this.doctolibCopied.set(false);
  }

  doctolibOfficeName(officeId: number | null): string {
    if (officeId == null) {
      return 'Tous les cabinets';
    }
    return this.offices().find((office) => Number(office.id) === officeId)?.name ?? `Cabinet #${officeId}`;
  }

  formatDoctolibDate(iso: string | null, withTime = false): string {
    if (!iso) {
      return withTime ? 'Jamais' : '—';
    }
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
      return '—';
    }
    const day = date.toLocaleDateString('fr-FR');
    return withTime
      ? `${day} ${date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
      : day;
  }

  selectDataManagementTab(tabId: DataManagementTabId): void {
    const isAllowed = this.visibleDataManagementTabs().some((tab) => tab.id === tabId);
    if (!isAllowed) {
      this.dataManagementError.set('Vous n\'avez pas le droit d\'ouvrir cet onglet. Demandez à l\'administrateur du logiciel.');
      return;
    }

    this.activeDataManagementTabId.set(tabId);
    if (tabId === 'cleanup') {
      void this.loadCleanupRows();
    }
    this.syncStateToUrl();
  }

  selectCleanupTab(tabId: DataCleanupTabId): void {
    this.activeCleanupTabId.set(tabId);
    this.cleanupDoctorSuggestions.set([]);
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    void this.loadCleanupRows();
    this.syncStateToUrl();
  }

  updateCleanupValue(rowKey: string, value: string): void {
    this.cleanupRows.update((rows) => rows.map((row) => (row.key === rowKey ? { ...row, newValue: value } : row)));
  }

  async updateCleanupDoctorValue(rowKey: string, value: string): Promise<void> {
    this.updateCleanupValue(rowKey, value);

    if (this.activeCleanupTabId() !== 'primary-doctors') {
      this.cleanupDoctorSuggestions.set([]);
      return;
    }

    const query = value.trim();
    if (query.length < 2) {
      this.cleanupDoctorSuggestions.set([]);
      return;
    }

    try {
      const people = await this.api.searchPeopleContacts(query);
      const values = Array.from(
        new Set(
          people
            .map((person) => String(person.fullName ?? '').trim())
            .filter((item) => item.length > 0)
        )
      );
      this.cleanupDoctorSuggestions.set(values.slice(0, 12));
    } catch {
      this.cleanupDoctorSuggestions.set([]);
    }
  }

  updateCleanupPostalCode(rowKey: string, value: string): void {
    this.cleanupRows.update((rows) => rows.map((row) => (row.key === rowKey ? { ...row, newPostalCode: value } : row)));
  }

  applyCleanupUppercase(): void {
    this.cleanupRows.update((rows) =>
      rows.map((row) => ({
        ...row,
        newValue: row.newValue.toUpperCase(),
        newPostalCode: row.newPostalCode.toUpperCase()
      }))
    );
  }

  applyCleanupLowercase(): void {
    this.cleanupRows.update((rows) =>
      rows.map((row) => ({
        ...row,
        newValue: row.newValue.toLowerCase(),
        newPostalCode: row.newPostalCode.toLowerCase()
      }))
    );
  }

  applyCleanupTitlecase(): void {
    this.cleanupRows.update((rows) =>
      rows.map((row) => ({
        ...row,
        newValue: this.toTitleCase(row.newValue),
        newPostalCode: this.toTitleCase(row.newPostalCode)
      }))
    );
  }

  async saveCleanupChanges(): Promise<void> {
    if (this.isCleanupApplying()) {
      return;
    }

    const kind = this.activeCleanupTabId();
    if (kind === 'duplicates') {
      return;
    }
    const rows = this.cleanupRows();
    const changes = kind === 'cities'
      ? rows
        .filter(
          (row) =>
            row.newValue.trim().length > 0
            && (row.newValue.trim() !== row.value || row.newPostalCode.trim() !== row.postalCode)
        )
        .map((row) => ({
          sourceValue: row.value,
          replacementValue: row.newValue.trim(),
          sourcePostalCode: row.postalCode,
          replacementPostalCode: row.newPostalCode.trim() || row.postalCode
        }))
      : rows
        .filter((row) => row.newValue.trim().length > 0 && row.newValue.trim() !== row.value)
        .map((row) => ({
          sourceValue: row.value,
          replacementValue: row.newValue.trim()
        }));

    if (changes.length === 0) {
      this.dataManagementError.set('Aucune correction à enregistrer\u00a0: modifiez d\'abord une valeur dans la colonne de droite.');
      return;
    }

    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.isCleanupApplying.set(true);

    try {
      const result = await this.api.applyDataCleanup({ kind, changes });
      this.dataManagementSuccess.set(`Corrections enregistrées\u00a0: ${result.updatedCount} fiche(s) mise(s) à jour.`);
      await this.loadCleanupRows();
    } catch {
      this.dataManagementError.set('Impossible d\'enregistrer les corrections pour le moment.');
    } finally {
      this.isCleanupApplying.set(false);
    }
  }

  onAuditLogLimitChange(value: string): void {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return;
    }

    this.selectedAuditLogLimit.set(parsed);
    void this.loadAuditLogs();
  }

  refreshAuditLogs(): void {
    void this.loadAuditLogs();
    void this.loadSetupSecurityLogs();
  }

  onSetupSecurityEventChange(value: string): void {
    const normalized = String(value ?? '').trim() as SetupSecurityEventFilter;
    const allowed = this.setupSecurityEventOptions.some((option) => option.value === normalized);
    if (!allowed) {
      return;
    }

    this.selectedSetupSecurityEvent.set(normalized);
    void this.loadSetupSecurityLogs();
  }

  refreshSetupSecurityLogs(): void {
    void this.loadSetupSecurityLogs();
  }

  toggleAccordion(accordionId: string): void {
    const currentExpanded = this.expandedAccordionId();
    this.expandedAccordionId.set(currentExpanded === accordionId ? null : accordionId);
  }

  openServiceTypeModal(): void {
    this.serviceTypeForm.reset({
      label: '',
      amountHt: 0,
      vatRate: 0
    });
    this.isServiceTypeModalOpen.set(true);
  }

  closeServiceTypeModal(forceClose = false): void {
    if (!forceClose && this.serviceTypeForm.dirty && !globalThis.confirm('Fermer sans enregistrer\u00a0?\n\nCe que vous avez saisi sera perdu.')) {
      return;
    }

    this.isServiceTypeModalOpen.set(false);
  }

  addServiceType(): void {
    if (this.serviceTypeForm.invalid) {
      this.serviceTypeForm.markAllAsTouched();
      this.focusFirstInvalidField();
      return;
    }

    const raw = this.serviceTypeForm.getRawValue();
    const label = raw.label.trim();
    if (!label) {
      return;
    }

    this.serviceTypes.update((items) => [
      ...items,
      {
        id: 0,
        label,
        amountHt: Number(raw.amountHt) || 0,
        vatRate: Number(raw.vatRate) || 0,
        displayOrder: items.length + 1,
        tempKey: this.createTempKey('srv')
      }
    ]);

    this.closeServiceTypeModal(true);
  }

  removeServiceType(tempKey: string): void {
    const target = this.serviceTypes().find((item) => item.tempKey === tempKey);
    const targetLabel = String(target?.label ?? '').trim();
    if (target && ((target.id ?? 0) > 0 || targetLabel)) {
      const confirmation = globalThis.confirm(
        `Supprimer le tarif « ${targetLabel || 'sans nom'} »\u00a0?\n\n`
        + 'Il ne sera plus proposé pour ce cabinet une fois le cabinet enregistré. '
        + 'Tant que vous n\'enregistrez pas, rien n\'est supprimé.'
      );
      if (!confirmation) {
        return;
      }
    }

    this.serviceTypes.update((items) => items.filter((item) => item.tempKey !== tempKey));
  }

  removePaymentMethod(tempKey: string): void {
    // Une ligne tout juste ajoutée et jamais renommée se retire sans question.
    const target = this.paymentMethods().find((item) => item.tempKey === tempKey);
    const targetLabel = String(target?.label ?? '').trim();
    const isUntouchedNewLine = !!target && !target.id && (!targetLabel || /^Nouveau moyen \d+$/.test(targetLabel));
    if (target && !target.isSystem && !isUntouchedNewLine) {
      const confirmation = globalThis.confirm(
        `Supprimer le moyen de paiement « ${targetLabel || 'sans nom'} »\u00a0?\n\n`
        + 'Il ne sera plus proposé pour ce cabinet une fois le cabinet enregistré. '
        + 'Tant que vous n\'enregistrez pas, rien n\'est supprimé.'
      );
      if (!confirmation) {
        return;
      }
    }

    this.paymentMethods.update((items) => {
      const target = items.find((item) => item.tempKey === tempKey);
      if (target?.isSystem) {
        return items;
      }
      return items.filter((item) => item.tempKey !== tempKey);
    });
  }

  togglePaymentMethodActive(tempKey: string): void {
    this.paymentMethods.update((items) =>
      items.map((item) => (item.tempKey === tempKey ? { ...item, isActive: !item.isActive } : item))
    );
  }

  onServiceTypeDragStart(event: DragEvent, tempKey: string): void {
    if (!event.dataTransfer) {
      return;
    }

    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/service-type-temp-key', tempKey);
  }

  onPaymentMethodDragStart(event: DragEvent, tempKey: string): void {
    if (!event.dataTransfer) {
      return;
    }

    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/payment-method-temp-key', tempKey);
  }

  allowDrop(event: DragEvent): void {
    event.preventDefault();
  }

  onServiceTypeDrop(event: DragEvent, targetTempKey: string): void {
    event.preventDefault();
    const draggedTempKey = event.dataTransfer?.getData('text/service-type-temp-key') ?? '';
    if (!draggedTempKey || draggedTempKey === targetTempKey) {
      return;
    }

    this.serviceTypes.update((items) => this.moveByTempKey(items, draggedTempKey, targetTempKey));
  }

  onPaymentMethodDrop(event: DragEvent, targetTempKey: string): void {
    event.preventDefault();
    const draggedTempKey = event.dataTransfer?.getData('text/payment-method-temp-key') ?? '';
    if (!draggedTempKey || draggedTempKey === targetTempKey) {
      return;
    }

    this.paymentMethods.update((items) => this.moveByTempKey(items, draggedTempKey, targetTempKey));
  }

  addPaymentMethod(): void {
    this.paymentMethods.update((items) => [
      ...items,
      {
        id: 0,
        systemKey: null,
        isSystem: false,
        label: `Nouveau moyen ${items.length + 1}`,
        isActive: true,
        displayOrder: items.length + 1,
        tempKey: this.createTempKey('pay')
      }
    ]);
  }

  updatePaymentMethodLabel(tempKey: string, value: string): void {
    this.paymentMethods.update((items) =>
      items.map((item) => {
        if (item.tempKey !== tempKey || item.isSystem) {
          return item;
        }
        return { ...item, label: value };
      })
    );
  }

  updateServiceTypeLabel(tempKey: string, value: string): void {
    this.serviceTypes.update((items) =>
      items.map((item) => (item.tempKey === tempKey ? { ...item, label: value } : item))
    );
  }

  /** Une seule tarification enfant par cabinet : cocher une ligne décoche les autres. */
  setChildServiceType(tempKey: string, checked: boolean): void {
    this.serviceTypes.update((items) =>
      items.map((item) => ({ ...item, isChild: checked && item.tempKey === tempKey }))
    );
  }

  updateServiceTypeAmount(tempKey: string, value: string): void {
    const parsed = Number(value);
    this.serviceTypes.update((items) =>
      items.map((item) => (item.tempKey === tempKey ? { ...item, amountHt: Number.isFinite(parsed) ? parsed : 0 } : item))
    );
  }

  updateServiceTypeVat(tempKey: string, value: string): void {
    const parsed = Number(value);
    this.serviceTypes.update((items) =>
      items.map((item) => (item.tempKey === tempKey ? { ...item, vatRate: Number.isFinite(parsed) ? parsed : 0 } : item))
    );
  }

  formatCurrency(value: number): string {
    return this.eurFormatter.format(value);
  }

  openCreateLocalCalendarModal(officeId?: number): void {
    const resolvedOfficeId = officeId ?? this.editingOfficeId() ?? null;
    if (!resolvedOfficeId) {
      this.agendaSettingsError.set('Enregistrez d\'abord le cabinet avant d\'ajouter un agenda.');
      return;
    }

    const nextIndex = this.officeCalendars().length + 1;
    this.editingLocalCalendarTempKey.set(null);
    this.localCalendarModalOfficeId.set(resolvedOfficeId);
    this.localCalendarForm.reset({
      name: `Calendrier ${nextIndex}`,
      description: '',
      colorHex: '#4d92d1',
      visibility: 'all' as const
    });
    this.localCalendarForm.get('name')?.updateValueAndValidity();
    this.localCalendarForm.updateValueAndValidity();
    this.localCalendarModalSelectedUserIds.set([]);
    this.isLocalCalendarModalOpen.set(true);
    this.agendaSettingsError.set('');
  }

  openEditLocalCalendarModal(tempKey: string): void {
    const calendar = this.localCalendars().find((item) => item.tempKey === tempKey);
    if (!calendar) {
      console.warn(`Calendar with tempKey ${tempKey} not found`);
      return;
    }

    this.editingLocalCalendarTempKey.set(tempKey);
    this.localCalendarModalOfficeId.set(calendar.officeId ?? null);
    
    // Create properly typed values
    const nameValue = (calendar.name || '').trim();
    const descriptionValue = (calendar.description || '').trim();
    const colorValue = calendar.colorHex && /^#[0-9a-fA-F]{6}$/.test(calendar.colorHex) ? calendar.colorHex : '#4d92d1';
    const visibilityValue: 'all' | 'selected' = calendar.visibility === 'selected' ? 'selected' : 'all';
    
    // Reset the form with typed values
    this.localCalendarForm.reset({
      name: nameValue,
      description: descriptionValue,
      colorHex: colorValue,
      visibility: visibilityValue
    });
    
    // Ensure form is marked as valid after reset
    this.localCalendarForm.get('name')?.updateValueAndValidity();
    this.localCalendarForm.get('description')?.updateValueAndValidity();
    this.localCalendarForm.get('colorHex')?.updateValueAndValidity();
    this.localCalendarForm.get('visibility')?.updateValueAndValidity();
    this.localCalendarForm.updateValueAndValidity();
    
    this.localCalendarModalSelectedUserIds.set([...calendar.visibleUserIds]);
    this.isLocalCalendarModalOpen.set(true);
    this.agendaSettingsError.set('');
  }

  closeLocalCalendarModal(): void {
    this.isLocalCalendarModalOpen.set(false);
    this.editingLocalCalendarTempKey.set(null);
    this.localCalendarModalOfficeId.set(null);
    this.localCalendarModalSelectedUserIds.set([]);
  }

  removeLocalCalendar(tempKey: string): void {
    const previousCalendars = this.localCalendars();
    const nextCalendars = previousCalendars
      .filter((item) => item.tempKey !== tempKey)
      .map((item, index) => ({ ...item, displayOrder: index + 1 }));

    this.localCalendars.set(nextCalendars);
    this.agendaSettingsError.set('');
    this.agendaSettingsSuccess.set('');

    void this.persistAgendaSettings('Calendrier supprimé.', previousCalendars);
  }

  onLocalCalendarModalVisibleUsersChange(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const selected = Array.from(select.selectedOptions)
      .map((option) => Number(option.value))
      .filter((id) => Number.isInteger(id) && id > 0);

    this.localCalendarModalSelectedUserIds.set(selected);
  }

  async saveLocalCalendarModal(): Promise<void> {
    if (this.localCalendarForm.invalid) {
      this.localCalendarForm.markAllAsTouched();
      this.agendaSettingsError.set('L\'agenda n\'a pas été enregistré\u00a0: vérifiez son nom et sa couleur.');
      this.focusFirstInvalidField();
      return;
    }

    const raw = this.localCalendarForm.getRawValue();
    const tempKey = this.editingLocalCalendarTempKey();
    
    // Validate required fields
    const nameValue = (raw.name || '').trim();
    if (!nameValue) {
      this.agendaSettingsError.set('Le nom de l\'agenda est obligatoire.');
      return;
    }

    const visibleUserIds = raw.visibility === 'selected'
      ? [...new Set(this.localCalendarModalSelectedUserIds().filter((id) => Number.isInteger(id) && id > 0))]
      : [];

    const previousCalendars = this.localCalendars();
    const modalOfficeId = this.localCalendarModalOfficeId();
    if (!modalOfficeId) {
      this.agendaSettingsError.set('Chaque agenda doit être rattaché à un cabinet.');
      return;
    }

    const editedCalendar = tempKey ? previousCalendars.find((item) => item.tempKey === tempKey) ?? null : null;
    const preservedCalendars = previousCalendars.filter((item) => item.officeId !== modalOfficeId);
    const nextOfficeCalendar: EditableLocalCalendar = {
      id: editedCalendar?.id ?? null,
      tempKey: editedCalendar?.tempKey ?? this.createTempKey('cal'),
      name: nameValue,
      description: (raw.description || '').trim(),
      colorHex: raw.colorHex && /^#[0-9a-fA-F]{6}$/.test(raw.colorHex) ? raw.colorHex : '#4d92d1',
      visibility: raw.visibility,
      visibleUserIds,
      visibleUsernames: editedCalendar?.visibleUsernames ?? [],
      officeId: modalOfficeId,
      displayOrder: 0
    };

    const nextCalendars = [...preservedCalendars, nextOfficeCalendar].map((item, index) => ({
      ...item,
      displayOrder: index + 1
    }));

    this.localCalendars.set(nextCalendars);
    this.agendaSettingsError.set('');
    this.agendaSettingsSuccess.set('');

    const saved = await this.persistAgendaSettings('Calendrier enregistré.', previousCalendars);
    if (saved) {
      this.localCalendarForm.markAsPristine();
      this.closeLocalCalendarModal();
    }
  }

  getLocalCalendarVisibilityText(calendar: EditableLocalCalendar): string {
    if (calendar.visibility === 'all') {
      return 'Tout le monde';
    }

    return 'Selon le profil de l\'utilisateur';
  }

  async saveAgendaSettings(): Promise<void> {
    await this.persistAgendaSettings('Paramètres agenda enregistrés.');
  }

  private async persistAgendaSettings(successMessage: string, rollbackCalendars?: EditableLocalCalendar[]): Promise<boolean> {
    if (this.agendaSettingsForm.invalid) {
      this.agendaSettingsForm.markAllAsTouched();
      this.agendaSettingsError.set('L\'agenda n\'a pas été enregistré\u00a0: vérifiez son nom et sa couleur.');
      if (rollbackCalendars) {
        this.localCalendars.set(rollbackCalendars);
      }
      return false;
    }

    if (this.localCalendars().length === 0) {
      this.agendaSettingsError.set('Le cabinet doit avoir un agenda.');
      if (rollbackCalendars) {
        this.localCalendars.set(rollbackCalendars);
      }
      return false;
    }

    const hasInvalidCalendar = this.localCalendars().some((calendar) => !calendar.name.trim());
    if (hasInvalidCalendar) {
      this.agendaSettingsError.set('Le nom de l\'agenda est obligatoire.');
      if (rollbackCalendars) {
        this.localCalendars.set(rollbackCalendars);
      }
      return false;
    }

    const hasCalendarWithoutOffice = this.localCalendars().some((calendar) => !Number.isInteger(calendar.officeId) || Number(calendar.officeId) <= 0);
    if (hasCalendarWithoutOffice) {
      this.agendaSettingsError.set('Chaque agenda doit être associé à un cabinet.');
      if (rollbackCalendars) {
        this.localCalendars.set(rollbackCalendars);
      }
      return false;
    }

    if (this.isSavingAgendaSettings()) {
      return false;
    }

    this.isSavingAgendaSettings.set(true);
    this.agendaSettingsError.set('');
    this.agendaSettingsSuccess.set('');

    try {
      const payload = this.buildAgendaSettingsPayload();
      const saved = await this.api.updateAgendaSettings(payload);
      this.applyAgendaSettings(saved);
      this.agendaSettingsSuccess.set(successMessage);
      return true;
    } catch {
      if (rollbackCalendars) {
        this.localCalendars.set(rollbackCalendars);
      }
      this.agendaSettingsError.set('Impossible d\'enregistrer les paramètres agenda.');
      return false;
    } finally {
      this.isSavingAgendaSettings.set(false);
    }
  }

  selectUserForProfileLink(userId: number): void {
    const user = this.users().find((item) => item.id === userId);
    if (!user) {
      return;
    }

    this.selectedUserId.set(user.id);
    this.selectedUserProfileId.set(user.profileId ?? this.superAdminId);
    this.isCreatingUserMode.set(false);
    this.userForm.reset({
      isActive: user.isActive,
      profileId: user.profileId ?? this.superAdminId,
      role: user.role || 'practitioner',
      officeId: user.officeId ?? 0,
      username: user.username,
      password: '',
      confirmPassword: '',
      lastName: user.lastName || '',
      firstName: user.firstName || '',
      email: user.email || '',
      mobilePhone: user.mobilePhone || '',
      country: user.country || 'France',
      siret: user.siret || '',
      adeliCode: user.adeliCode || '',
      rppsCode: user.rppsCode || '',
      apeNafCode: user.apeNafCode || '',
      nameSuffixText: user.nameSuffixText || '',
      letterHeader: user.letterHeader || '',
      letterFooter: user.letterFooter || '',
      signatureText: user.signatureText || '',
      colorHex: user.colorHex || '#4d92d1',
      bankName: user.bankName || '',
      iban: user.iban || '',
      defaultAgendaView: user.defaultAgendaView || 'Semaine',
      defaultYearsForStatistics: user.defaultYearsForStatistics ?? 5,
      invoiceMentions: user.invoiceMentions || '',
      includeFreeConsultations: user.includeFreeConsultations ?? true,
      showConsultationHour: user.showConsultationHour ?? true
    });
    this.userProfileLinkError.set('');
    this.userProfileLinkSuccess.set('');
    this.userSignatureError.set('');
    this.selectedUserSignatureFileName.set('');
    this.userSignatureValue.set(user.signatureText || '');
    const officeIds = Array.isArray(user.officeIds) && user.officeIds.length > 0
      ? [...new Set(user.officeIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))]
      : (user.officeId != null ? [user.officeId] : []);
    this.selectedUserOfficeIds.set(officeIds);
  }

  startCreateUserAccount(): void {
    this.sendUserInvitation.set(false);
    this.api.getPasswordResetAvailable().then(
      (available) => this.passwordLinksAvailable.set(available),
      () => this.passwordLinksAvailable.set(false)
    );
    this.selectedUserId.set(null);
    this.selectedUserProfileId.set(this.superAdminId);
    this.isCreatingUserMode.set(true);
    this.userForm.reset({
      isActive: true,
      profileId: this.superAdminId,
      role: 'practitioner',
      officeId: 0,
      username: '',
      password: '',
      confirmPassword: '',
      lastName: '',
      firstName: '',
      email: '',
      mobilePhone: '',
      country: 'France',
      siret: '',
      adeliCode: '',
      rppsCode: '',
      apeNafCode: '',
      nameSuffixText: '',
      letterHeader: '',
      letterFooter: '',
      signatureText: '',
      colorHex: '#4d92d1',
      bankName: '',
      iban: '',
      defaultAgendaView: 'Semaine',
      defaultYearsForStatistics: 5,
      invoiceMentions: '',
      includeFreeConsultations: true,
      showConsultationHour: true
    });
    this.userProfileLinkError.set('');
    this.userProfileLinkSuccess.set('');
    this.userSignatureError.set('');
    this.selectedUserSignatureFileName.set('');
    this.userSignatureValue.set('');
    this.selectedUserOfficeIds.set([]);
  }

  onUserCabinetSelectionChange(event: Event): void {
    const options = Array.from((event.target as HTMLSelectElement).selectedOptions);
    const selectedIds = [...new Set(options
      .map((option) => Number(option.value))
      .filter((id) => Number.isInteger(id) && id > 0))];
    this.selectedUserOfficeIds.set(selectedIds);
  }

  openCreateUserModal(): void {
    this.startCreateUserAccount();
    this.userModalTab.set('identity');

    if (this.offices().length === 0 && !this.isOfficesLoading()) {
      void this.loadOffices();
    }

    this.captureUserModalBaseline();
    this.isUserModalOpen.set(true);
  }

  openEditUserModal(userId?: number): void {
    const targetId = userId ?? this.selectedUserId() ?? this.users()[0]?.id ?? null;
    if (!targetId) {
      return;
    }

    if (this.offices().length === 0 && !this.isOfficesLoading()) {
      void this.loadOffices();
    }

    this.selectUserForProfileLink(targetId);
    this.userModalTab.set('identity');
    this.captureUserModalBaseline();
    this.isUserModalOpen.set(true);
  }

  openCurrentUserProfileModal(): void {
    const currentUserId = this.currentUser()?.id ?? null;
    if (!currentUserId) {
      this.userProfileLinkError.set('Impossible de récupérer votre profil utilisateur.');
      return;
    }

    this.openEditUserModal(currentUserId);
  }

  closeUserModal(forceClose = false): void {
    if (!forceClose && this.hasUserFormUnsavedChanges()) {
      const confirmed = globalThis.confirm('Vos modifications ne sont pas enregistrées et seront perdues. Fermer quand même\u00a0?');
      if (!confirmed) {
        return;
      }
    }

    this.isUserModalOpen.set(false);
    this.userModalTab.set('identity');
    this.userProfileLinkError.set('');
    this.userSignatureError.set('');
    this.userModalBaselinePayload.set(null);
    this.userModalBaselineOfficeIds.set([]);
  }

  selectUserModalTab(tabId: UserModalTabId): void {
    this.userModalTab.set(tabId);
  }

  resetCurrentUserModalTab(): void {
    const baseline = this.userModalBaselinePayload();
    if (!baseline) {
      return;
    }

    const confirmation = globalThis.confirm(
      'Annuler les modifications de cet onglet\u00a0?\n\n'
      + 'Ce que vous venez de modifier dans cet onglet sera effacé et les champs reprendront leurs valeurs enregistrées.'
    );
    if (!confirmation) {
      return;
    }

    const fields = this.getUserModalTabFields(this.userModalTab());
    const patch: Record<string, unknown> = {};

    for (const field of fields) {
      patch[field] = baseline[field];
    }

    this.userForm.patchValue(patch as Parameters<typeof this.userForm.patchValue>[0]);

    if (this.userModalTab() === 'cabinet-rights') {
      this.selectedUserOfficeIds.set([...this.userModalBaselineOfficeIds()]);
    }

    if (this.userModalTab() === 'professional') {
      const signature = String(patch['signatureText'] ?? '');
      this.userSignatureValue.set(signature);
      this.selectedUserSignatureFileName.set('');
      this.userSignatureError.set('');
    }
  }

  isUserModalTabDirty(tabId: UserModalTabId): boolean {
    const baseline = this.userModalBaselinePayload();
    if (!baseline) {
      return false;
    }

    if (tabId === 'cabinet-rights') {
      return !this.areNumberListsEqual(this.selectedUserOfficeIds(), this.userModalBaselineOfficeIds());
    }

    const fields = this.getUserModalTabFields(tabId);
    return fields.some((field) => !this.areJsonValuesEqual(this.userForm.get(field)?.value, baseline[field]));
  }

  hasUserFormUnsavedChanges(): boolean {
    return this.userModalTabs.some((tab) => this.isUserModalTabDirty(tab.id));
  }

  openCabinetDelegationsSection(): void {
    this.closeUserModal();
    this.selectSection('offices');
  }

  getUserDisplayName(user: AccessManagedUser): string {
    const fullName = `${user.lastName || ''} ${user.firstName || ''}`.trim();
    return fullName || user.username;
  }

  getUserInitials(user: AccessManagedUser): string {
    const firstName = (user.firstName || '').trim();
    const lastName = (user.lastName || '').trim();
    const firstInitial = firstName.charAt(0).toUpperCase();
    const lastInitial = lastName.charAt(0).toUpperCase();
    const initials = `${firstInitial}${lastInitial}`.trim();

    if (initials) {
      return initials;
    }

    return user.username.slice(0, 2).toUpperCase();
  }

  async onUserSignatureFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.item(0) ?? null;

    this.userSignatureError.set('');

    if (!file) {
      this.selectedUserSignatureFileName.set('');
      return;
    }

    if (file.size > 1_500_000) {
      this.userSignatureError.set('Le fichier de signature est trop volumineux (maximum 1.5 Mo).');
      if (input) {
        input.value = '';
      }
      return;
    }

    try {
      const dataUrl = await this.readFileAsDataUrl(file);
      this.userForm.controls.signatureText.setValue(dataUrl);
      this.selectedUserSignatureFileName.set(file.name);
      this.userSignatureValue.set(dataUrl);
    } catch {
      this.userSignatureError.set('Impossible de lire le fichier de signature.');
      if (input) {
        input.value = '';
      }
    }
  }

  clearUserSignature(): void {
    const hasSignature = !!this.userSignatureValue()
      || !!this.selectedUserSignatureFileName()
      || String(this.userForm.controls.signatureText.value ?? '').trim() !== '';
    if (hasSignature) {
      const confirmation = globalThis.confirm(
        'Effacer la signature\u00a0?\n\n'
        + 'Elle sera retirée une fois la fiche enregistrée. '
        + 'Pour la remettre, il faudra choisir à nouveau le fichier de signature.'
      );
      if (!confirmation) {
        return;
      }
    }

    this.userForm.controls.signatureText.setValue('');
    this.selectedUserSignatureFileName.set('');
    this.userSignatureValue.set('');
    this.userSignatureError.set('');
  }

  getUserSignaturePreviewText(): string {
    if (!this.userSignatureValue()) {
      return '';
    }

    if (this.isUserSignatureImage()) {
      return 'Signature image enregistrée';
    }

    const value = this.userSignatureValue();
    const compact = value.length > 96 ? `${value.slice(0, 96)}...` : value;
    return compact;
  }

  async downloadBackup(): Promise<void> {
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.isDownloadingBackup.set(true);

    try {
      const blob = await this.api.downloadDataBackup();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      anchor.href = url;
      anchor.download = `osteosoft-backup-${stamp}.zip`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);

      this.dataManagementSuccess.set('Sauvegarde téléchargée. Rangez le fichier en lieu sûr, ailleurs que sur cet ordinateur.');
      this.lastBackupAt.set(new Date().toISOString());
    } catch {
      this.dataManagementError.set('La sauvegarde n\'a pas pu être téléchargée. Vérifiez votre connexion puis réessayez.');
    } finally {
      this.isDownloadingBackup.set(false);
    }
  }

  async downloadEncryptedBackup(): Promise<void> {
    const passphrase = this.encryptedBackupPassphrase();
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    if (passphrase.length < 12) {
      this.dataManagementError.set('La phrase de passe doit contenir au moins 12 caractères.');
      this.encryptedBackupPassphraseRejected.set(true);
      this.focusFieldById('backup-passphrase');
      return;
    }

    this.isDownloadingBackup.set(true);
    try {
      const blob = await this.api.downloadEncryptedDataBackup(passphrase);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      anchor.href = url;
      anchor.download = `osteosoft-backup-${stamp}.osteobackup`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);

      this.encryptedBackupPassphrase.set('');
      this.dataManagementSuccess.set('Sauvegarde chiffrée téléchargée. Conservez la phrase de passe en lieu sûr\u00a0: elle est indispensable pour restaurer.');
      this.lastBackupAt.set(new Date().toISOString());
    } catch {
      this.dataManagementError.set('La sauvegarde chiffrée n\'a pas pu être créée. Vérifiez votre connexion puis réessayez.');
    } finally {
      this.isDownloadingBackup.set(false);
    }
  }

  async downloadOffice(): Promise<void> {
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    if (!this.officeDownloadPassword()) {
      this.dataManagementError.set('Saisissez votre mot de passe pour confirmer.');
      this.focusFieldById('office-download-password');
      return;
    }
    if (this.officeDownloadPassphrase().length < 12) {
      this.dataManagementError.set('La phrase de passe doit contenir au moins 12 caractères.');
      this.focusFieldById('office-download-passphrase');
      return;
    }
    this.isDownloadingOffice.set(true);
    try {
      const blob = await this.api.downloadOfficeArchive(this.officeDownloadPassword(), this.officeDownloadPassphrase());
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `mon-cabinet-osteosoft-${new Date().toISOString().slice(0, 10)}.osteobackup`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      this.officeDownloadPassword.set('');
      this.officeDownloadPassphrase.set('');
      this.dataManagementSuccess.set('Votre cabinet est téléchargé. Gardez la phrase de passe en lieu sûr, séparément du fichier\u00a0: elle est indispensable pour le restaurer.');
      this.lastBackupAt.set(new Date().toISOString());
    } catch (error) {
      this.dataManagementError.set(error instanceof HttpErrorResponse && error.status === 403
        ? 'Mot de passe incorrect.'
        : 'Le téléchargement a échoué. Vérifiez votre connexion puis réessayez.');
    } finally {
      this.isDownloadingOffice.set(false);
    }
  }

  onEncryptedBackupFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.item(0) ?? null;
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.selectedEncryptedBackupFile.set(file);
    this.selectedEncryptedBackupFileName.set(file?.name ?? '');
  }

  async restoreEncryptedBackup(): Promise<void> {
    const file = this.selectedEncryptedBackupFile();
    const passphrase = this.encryptedRestorePassphrase();
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.restoreTempPasswords.set([]);
    if (!file) {
      this.dataManagementError.set('Choisissez d\'abord un fichier de sauvegarde chiffrée (.osteobackup).');
      this.focusFieldById('encrypted-backup-file');
      return;
    }
    if (!passphrase) {
      this.dataManagementError.set('Veuillez saisir la phrase de passe de la sauvegarde.');
      this.focusFieldById('encrypted-restore-passphrase');
      return;
    }

    const confirmation = globalThis.confirm(
      'Restaurer cette sauvegarde\u00a0?\n\n'
      + 'Toutes les données actuelles du logiciel (patients, consultations, rendez-vous, factures, comptes utilisateurs) '
      + 'seront effacées et remplacées par celles du fichier. Cette action est irréversible.'
    );
    if (!confirmation) {
      return;
    }

    this.isRestoringBackup.set(true);
    this.setRestoreProgress('uploading', 'Envoi de la sauvegarde chiffrée au serveur…', 30);
    try {
      const archiveBase64 = await this.readFileAsBase64(file);
      this.setRestoreProgress('applying', 'Déchiffrement et application des données…', 70);
      const result = await this.api.restoreEncryptedDataBackup(archiveBase64, passphrase);
      this.setRestoreProgress('done', 'Restauration terminée avec succes.', 100);
      this.dataManagementSuccess.set('Restauration terminée\u00a0: vos données ont été remplacées par celles de la sauvegarde.');
      this.restoreTempPasswords.set(result?.tempPasswords ?? []);
      this.encryptedRestorePassphrase.set('');
      await this.loadAccessProfiles();
      await this.loadUsers();
      await this.loadCurrentUser();
    } catch (error) {
      this.setRestoreProgress('error', 'La restauration a échoué.', 100);
      const apiMessage = error instanceof HttpErrorResponse ? String(error.error?.message ?? '').trim() : '';
      this.dataManagementError.set(apiMessage || 'La restauration a échoué. Vérifiez le fichier et la phrase de passe.');
    } finally {
      this.isRestoringBackup.set(false);
    }
  }

  async checkRetentionStatus(): Promise<void> {
    this.retentionMessage.set('');
    this.retentionError.set('');
    this.isCheckingRetention.set(true);
    try {
      const status = await this.api.getRetentionStatus();
      this.retentionEligible.set(status.eligibleForAnonymization ?? []);
      this.retentionExpiringSoon.set(status.expiringSoon ?? []);
      this.retentionChecked.set(true);
    } catch {
      this.retentionError.set('Impossible de vérifier l\'état des durées de conservation.');
    } finally {
      this.isCheckingRetention.set(false);
    }
  }

  async anonymizeEligiblePatients(): Promise<void> {
    const eligible = this.retentionEligible();
    if (eligible.length === 0) {
      return;
    }
    this.retentionMessage.set('');
    this.retentionError.set('');

    const count = eligible.length;
    const confirmation = globalThis.confirm(
      `Anonymisation définitive de ${count} dossier(s) dont la durée légale de conservation est échue. `
      + 'Cette opération est irréversible\u00a0: les données personnelles et les consultations seront supprimées, '
      + 'seule la trace d\'audit sera conservée. Confirmer\u00a0?'
    );
    if (!confirmation) {
      return;
    }

    this.isAnonymizingExpired.set(true);
    try {
      const patientIds = eligible.map((item) => item.id);
      const result = await this.api.anonymizeExpiredPatients(patientIds);
      const skippedCount = result.skipped?.length ?? 0;
      this.retentionMessage.set(
        `${result.anonymizedCount} dossier(s) anonymisé(s).`
        + (skippedCount > 0 ? ` ${skippedCount} dossier(s) ignoré(s) (durée non échue ou déjà traités).` : '')
      );
      await this.checkRetentionStatus();
    } catch {
      this.retentionError.set('L\'anonymisation a échoué. Aucune donnée n\'a été modifiée.');
    } finally {
      this.isAnonymizingExpired.set(false);
    }
  }

  async loadGeneralSettings(): Promise<void> {
    this.isLoadingGeneralSettings.set(true);
    this.backupReminderError.set('');
    try {
      const settings = await this.api.getGeneralSettings();
      const validOptions = this.backupReminderOptions as readonly string[];
      const frequency = validOptions.includes(settings.backupReminderFrequency)
        ? settings.backupReminderFrequency as GeneralSettingsPayload['backupReminderFrequency']
        : 'Tous les mois';
      this.selectedBackupReminderFrequency.set(frequency);
      this.lastBackupAt.set(settings.lastBackupAt ?? null);
      this.hasLoadedGeneralSettings.set(true);
    } catch {
      this.backupReminderError.set('Le rappel de sauvegarde n\'a pas pu être chargé. Rechargez la page.');
    } finally {
      this.isLoadingGeneralSettings.set(false);
    }
  }

  async saveBackupReminderFrequency(): Promise<void> {
    this.backupReminderError.set('');
    this.backupReminderSuccess.set('');
    this.isSavingBackupReminder.set(true);
    try {
      await this.api.updateGeneralSettings({ backupReminderFrequency: this.selectedBackupReminderFrequency() });
      this.backupReminderSuccess.set('Rappel de sauvegarde enregistré.');
    } catch {
      this.backupReminderError.set('Impossible d\'enregistrer la fréquence de rappel.');
    } finally {
      this.isSavingBackupReminder.set(false);
    }
  }

  onDataImportFormatChange(value: string): void {
    const nextFormat: DataImportFormat = value === 'xlsx' ? 'xlsx' : 'csv';
    this.dataImportFormat.set(nextFormat);

    if (nextFormat === 'csv' && this.dataImportDataset() === 'mixed') {
      this.dataImportDataset.set('patients');
    }

    this.dataImportResult.set(null);
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
  }

  onDataImportDatasetChange(value: string): void {
    const allowed: DataImportDataset[] = ['patients', 'directory-contacts', 'mixed'];
    const nextDataset = allowed.includes(value as DataImportDataset) ? (value as DataImportDataset) : 'patients';

    if (this.dataImportFormat() === 'csv' && nextDataset === 'mixed') {
      this.dataImportDataset.set('patients');
      return;
    }

    this.dataImportDataset.set(nextDataset);
    this.dataImportResult.set(null);
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
  }

  onDataImportOfficeChange(value: string): void {
    const parsed = Number(value);
    this.dataImportTargetOfficeId.set(Number.isInteger(parsed) && parsed > 0 ? parsed : null);
    this.dataImportResult.set(null);
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
  }

  async downloadDataImportTemplate(): Promise<void> {
    if (this.isDownloadingImportTemplate()) {
      return;
    }

    const format = this.dataImportFormat();
    const dataset = this.dataImportDataset();
    if (format === 'csv' && dataset === 'mixed') {
      this.dataManagementError.set('Le modèle « Patients + Consultations + Contacts » n\'existe qu\'au format Excel (XLSX). Changez le format du fichier.');
      return;
    }

    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.isDownloadingImportTemplate.set(true);

    try {
      const blob = await this.api.downloadDataImportTemplate(format, dataset);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `osteosoft-template-${dataset}.${format}`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      this.dataManagementSuccess.set('Modèle téléchargé. Remplissez-le, puis importez-le ici.');
    } catch {
      this.dataManagementError.set('Le modèle n\'a pas pu être téléchargé. Vérifiez votre connexion puis réessayez.');
    } finally {
      this.isDownloadingImportTemplate.set(false);
    }
  }

  async onDataImportFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.item(0) ?? null;

    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.dataImportResult.set(null);

    if (!file) {
      this.selectedDataImportFileName.set('');
      this.selectedDataImportFileBase64.set('');
      this.selectedDataImportFileMimeType.set('');
      return;
    }

    const extension = file.name.toLowerCase();
    if (!(extension.endsWith('.csv') || extension.endsWith('.xlsx'))) {
      this.dataManagementError.set('Ce fichier ne peut pas être importé. Choisissez un fichier .csv ou .xlsx.');
      this.selectedDataImportFileName.set('');
      this.selectedDataImportFileBase64.set('');
      this.selectedDataImportFileMimeType.set('');
      if (input) {
        input.value = '';
      }
      return;
    }

    this.selectedDataImportFileName.set(file.name);
    this.selectedDataImportFileMimeType.set(file.type || 'application/octet-stream');

    try {
      const contentBase64 = await this.readFileAsBase64(file);
      this.selectedDataImportFileBase64.set(contentBase64);
      this.dataManagementSuccess.set('Fichier prêt. Cliquez sur « Importer le fichier » pour lancer l\'import.');
    } catch {
      this.selectedDataImportFileBase64.set('');
      this.dataManagementError.set('Impossible de lire le fichier sélectionné.');
    }
  }

  async runDataImport(): Promise<void> {
    const officeId = this.dataImportTargetOfficeId();
    if (!officeId) {
      this.dataManagementError.set('Sélectionnez un cabinet cible pour l\'import.');
      return;
    }

    const fileName = this.selectedDataImportFileName();
    const contentBase64 = this.selectedDataImportFileBase64();
    if (!fileName || !contentBase64) {
      this.dataManagementError.set('Choisissez d\'abord le fichier à importer (.csv ou .xlsx).');
      return;
    }

    if (this.isImportingDataFile()) {
      return;
    }

    const format: DataImportFormat = fileName.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'csv';
    const dataset = this.dataImportDataset();
    if (format === 'csv' && dataset === 'mixed') {
      this.dataManagementError.set('L\'import « Patients + Consultations + Contacts » demande un fichier Excel (.xlsx).');
      return;
    }

    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.dataImportResult.set(null);
    this.isImportingDataFile.set(true);

    try {
      const result = await this.api.importDataFile({
        officeId,
        format,
        dataset,
        fileName,
        contentBase64
      });

      this.dataImportResult.set(result);
      this.dataManagementSuccess.set(
        `Import terminé: ${result.importedPatients} patient(s), ${result.importedConsultations} consultation(s), ${result.importedContacts} contact(s), ${result.skippedRows} ligne(s) ignorée(s).`
      );
    } catch {
      this.dataManagementError.set('Echec de l\'import. Vérifiez le format et le contenu du fichier.');
    } finally {
      this.isImportingDataFile.set(false);
    }
  }

  async onBackupFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.item(0) ?? null;

    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.resetRestoreProgress();

    if (!file) {
      this.selectedBackupFileName.set('');
      this.selectedBackupPayload.set(null);
      return;
    }

    this.selectedBackupFileName.set(file.name);

    try {
      this.setRestoreProgress('reading', 'Lecture du fichier de sauvegarde…', 15);
      const payload = await this.readBackupPayloadFromFile(file);

      this.setRestoreProgress('validating', 'Validation de la structure de sauvegarde…', 45);
      if (this.hasBackupManifest(payload)) {
        this.setRestoreProgress('checksum', 'Vérification du checksum SHA-256…', 70);
        await this.verifyBackupChecksum(payload);
      }

      this.selectedBackupPayload.set(payload);
      this.setRestoreProgress('ready', 'Sauvegarde validée. Prête pour restauration.', 100);
      this.dataManagementSuccess.set('Fichier de sauvegarde prêt. Cliquez sur « Restaurer la sauvegarde » pour lancer la restauration.');
    } catch {
      this.selectedBackupPayload.set(null);
      this.setRestoreProgress('error', 'Échec de validation de la sauvegarde.', 100);
      this.dataManagementError.set('Le fichier sélectionné n\'est pas une sauvegarde ZIP ou JSON valide.');
    }
  }

  async restoreBackup(): Promise<void> {
    if (!this.selectedBackupPayload()) {
      this.dataManagementError.set('Choisissez d\'abord un fichier de sauvegarde valide (.zip ou .json).');
      return;
    }

    const confirmation = globalThis.confirm(
      'Restaurer cette sauvegarde\u00a0?\n\n'
      + 'Toutes les données actuelles du logiciel (patients, consultations, rendez-vous, factures, comptes utilisateurs) '
      + 'seront effacées et remplacées par celles du fichier. Cette action est irréversible.'
    );
    if (!confirmation) {
      return;
    }

    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.restoreTempPasswords.set([]);
    this.isRestoringBackup.set(true);
    this.setRestoreProgress('uploading', 'Envoi de la sauvegarde au serveur…', 20);

    try {
      this.setRestoreProgress('applying', 'Application des données sur la base…', 65);
      const result = await this.api.restoreDataBackup(this.selectedBackupPayload());
      this.setRestoreProgress('done', 'Restauration terminée avec succes.', 100);
      this.dataManagementSuccess.set('Restauration terminée\u00a0: vos données ont été remplacées par celles de la sauvegarde.');
      this.restoreTempPasswords.set(result?.tempPasswords ?? []);
      await this.loadAccessProfiles();
      await this.loadUsers();
      await this.loadCurrentUser();
    } catch {
      this.setRestoreProgress('error', 'La restauration a échoué.', 100);
      this.dataManagementError.set('La restauration a échoué. Vérifiez que le fichier est bien une sauvegarde OsteoSoft, puis réessayez.');
    } finally {
      this.isRestoringBackup.set(false);
    }
  }

  async resetDemoInstance(): Promise<void> {
    if (!this.canResetDemoInstance()) {
      this.dataManagementError.set('Action réservée aux super administrateurs du logiciel.');
      return;
    }

    const confirmation = globalThis.confirm(
      'Réinitialiser la démonstration\u00a0?\n\nToutes les données actuelles seront effacées et remplacées par des données fictives de démonstration. Cette action est irréversible.'
    );
    if (!confirmation || this.isResettingDemo()) {
      return;
    }

    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.isResettingDemo.set(true);

    try {
      await this.api.resetDemoInstance();
      this.dataManagementSuccess.set('La démonstration a été réinitialisée.');
      await this.loadOffices();
      await this.loadUsers();
      await this.loadAccessProfiles();
      await this.loadCurrentUser();
    } catch (error) {
      if (error instanceof HttpErrorResponse) {
        const apiMessage = String(error.error?.message ?? '').trim();
        this.dataManagementError.set(apiMessage || 'Impossible de reinitialiser l\'instance de demonstration.');
      } else {
        this.dataManagementError.set('Impossible de reinitialiser l\'instance de demonstration.');
      }
    } finally {
      this.isResettingDemo.set(false);
    }
  }

  private async loadCleanupRows(): Promise<void> {
    // Les doublons de patients se chargent dans leur propre composant.
    if (this.isCleanupLoading() || this.activeCleanupTabId() === 'duplicates') {
      return;
    }

    this.isCleanupLoading.set(true);
    this.dataManagementError.set('');

    try {
      const kind = this.activeCleanupTabId() as DataCleanupKind; // « duplicates » écarté plus haut
      const payload = await this.api.getDataCleanupItems(kind);
      const rows: DataCleanupRow[] = payload.items.map((item) => ({
        key: item.key,
        count: item.count,
        value: item.value,
        postalCode: String(item.postalCode ?? '').trim(),
        newValue: item.value,
        newPostalCode: String(item.postalCode ?? '').trim()
      }));
      this.cleanupRows.set(rows);
    } catch {
      this.cleanupRows.set([]);
      this.dataManagementError.set('Impossible de charger les données à corriger.');
    } finally {
      this.isCleanupLoading.set(false);
    }
  }

  private toTitleCase(value: string): string {
    return String(value ?? '')
      .toLowerCase()
      .replace(/\b\p{L}/gu, (char) => char.toUpperCase());
  }

  private async readBackupPayloadFromFile(file: File): Promise<unknown> {
    const fileName = file.name.toLowerCase();
    if (fileName.endsWith('.json')) {
      return JSON.parse(await file.text());
    }

    if (!fileName.endsWith('.zip')) {
      throw new Error('Unsupported backup format');
    }

    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const manifestText = await zip.file('manifest.json')?.async('string');
    const dataText = await zip.file('data.json')?.async('string');
    const metaText = await zip.file('meta.json')?.async('string');

    if (!manifestText || !dataText) {
      throw new Error('Archive incomplete');
    }

    return {
      manifest: JSON.parse(manifestText),
      data: JSON.parse(dataText),
      ...(metaText ? { meta: JSON.parse(metaText) } : {})
    };
  }

  private async readFileAsBase64(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;

    for (let index = 0; index < bytes.length; index += chunkSize) {
      const chunk = bytes.subarray(index, index + chunkSize);
      binary += String.fromCharCode(...chunk);
    }

    return btoa(binary);
  }

  private resetRestoreProgress(): void {
    this.restoreProgressStep.set('idle');
    this.restoreProgressLabel.set('');
    this.restoreProgressPercent.set(0);
    this.restoreLastOperationalStep.set('idle');
  }

  private setRestoreProgress(step: RestoreProgressStep, label: string, percent: number): void {
    this.restoreProgressStep.set(step);
    this.restoreProgressLabel.set(label);
    this.restoreProgressPercent.set(Math.max(0, Math.min(100, Math.round(percent))));

    if (step !== 'idle' && step !== 'error') {
      this.restoreLastOperationalStep.set(step);
    }
  }

  getRestoreStepStatus(stepId: RestoreProgressStep): RestoreStepStatus {
    const currentStep = this.restoreProgressStep();
    const effectiveCurrent = currentStep === 'error' ? this.restoreLastOperationalStep() : currentStep;
    const currentIndex = this.getRestoreStepIndex(effectiveCurrent);
    const stepIndex = this.getRestoreStepIndex(stepId);

    if (currentStep === 'error' && stepId === effectiveCurrent) {
      return 'error';
    }

    if (stepIndex < currentIndex) {
      return 'done';
    }

    if (stepIndex === currentIndex) {
      return effectiveCurrent === 'done' ? 'done' : 'active';
    }

    return 'pending';
  }

  private getRestoreStepIndex(stepId: RestoreProgressStep): number {
    const index = this.restoreTimeline.findIndex((step) => step.id === stepId);
    return index >= 0 ? index : Number.MAX_SAFE_INTEGER;
  }

  private hasBackupManifest(payload: unknown): payload is { manifest: Record<string, unknown>; data: unknown } {
    if (!payload || typeof payload !== 'object') {
      return false;
    }

    const envelope = payload as { manifest?: unknown; data?: unknown };
    return Boolean(envelope.manifest && typeof envelope.manifest === 'object' && envelope.data && typeof envelope.data === 'object');
  }

  private normalizeForStableHash(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.normalizeForStableHash(item));
    }

    if (value !== null && typeof value === 'object') {
      const sortedEntries = Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nestedValue]) => [key, this.normalizeForStableHash(nestedValue)]);
      return Object.fromEntries(sortedEntries);
    }

    return value;
  }

  private async verifyBackupChecksum(payload: { manifest: Record<string, unknown>; data: unknown }): Promise<void> {
    const expectedChecksum = String(payload.manifest['dataSha256'] ?? '').trim().toLowerCase();
    if (!expectedChecksum) {
      throw new Error('Missing checksum');
    }

    const stableData = this.normalizeForStableHash(payload.data);
    const actualChecksum = await this.computeSha256Hex(JSON.stringify(stableData));
    if (actualChecksum !== expectedChecksum) {
      throw new Error('Checksum mismatch');
    }
  }

  private async computeSha256Hex(input: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    const bytes = new Uint8Array(digest);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  toggleRgpdPatientPicker(): void {
    this.showRgpdPatientPicker.update((value) => !value);
    if (!this.showRgpdPatientPicker()) {
      this.rgpdPatientSearch.set('');
      this.rgpdSearchResults.set([]);
      this.isSearchingRgpdPatients.set(false);
    }
  }

  onRgpdPatientSearchChange(rawValue: string): void {
    this.rgpdPatientSearch.set(rawValue);
    this.dataManagementError.set('');

    if (this.rgpdSearchDebounceId !== null) {
      clearTimeout(this.rgpdSearchDebounceId);
      this.rgpdSearchDebounceId = null;
    }

    const term = rawValue.trim();
    if (term.length < 2) {
      this.rgpdSearchResults.set([]);
      this.isSearchingRgpdPatients.set(false);
      return;
    }

    this.isSearchingRgpdPatients.set(true);
    this.rgpdSearchDebounceId = setTimeout(() => {
      void this.searchRgpdPatients(term);
    }, 250);
  }

  selectRgpdPatient(patient: Patient): void {
    this.selectedRgpdPatient.set(patient);
    this.rgpdPatientSearch.set('');
    this.rgpdSearchResults.set([]);
    this.isSearchingRgpdPatients.set(false);
    this.showRgpdPatientPicker.set(false);
    this.dataManagementError.set('');
  }

  clearRgpdPatientSelection(): void {
    this.selectedRgpdPatient.set(null);
    this.dataManagementError.set('');
  }

  getRelatedPatientIcon(sex: Patient['sex']): string {
    if (sex === 'Femme') {
      return 'fa-solid fa-venus';
    }
    if (sex === 'Homme') {
      return 'fa-solid fa-mars';
    }
    return 'fa-solid fa-circle-question';
  }

  getRelatedPatientMeta(patient: Patient): string {
    const ageText = patient.age === null ? 'Age inconnu' : `${patient.age} ans`;
    const consultationText = `${patient.consultationCount} consultation${patient.consultationCount > 1 ? 's' : ''}`;
    return `${ageText} - ${consultationText}`;
  }

  async exportSelectedPatientRgpd(): Promise<void> {
    const selected = this.selectedRgpdPatient();
    if (!selected) {
      this.dataManagementError.set('Veuillez sélectionner un patient pour l\'export RGPD.');
      return;
    }
    const patientId = selected.id;

    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.isExportingRgpdPatient.set(true);
    try {
      const blob = await this.api.downloadPatientRgpdExport(patientId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const slug = (selected?.fullName ?? `patient-${patientId}`)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const stamp = new Date().toISOString().slice(0, 10);
      anchor.href = url;
      anchor.download = `rgpd-export-${slug || `patient-${patientId}`}-${stamp}.json`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);

      this.dataManagementSuccess.set('Les données du patient ont été téléchargées.');
    } catch {
      this.dataManagementError.set('Impossible de générer l\'export RGPD pour ce patient.');
    } finally {
      this.isExportingRgpdPatient.set(false);
    }
  }

  private async searchRgpdPatients(term: string): Promise<void> {
    const requestId = ++this.rgpdSearchRequestId;

    try {
      const patients = await this.api.getPatients(term);
      if (requestId !== this.rgpdSearchRequestId) {
        return;
      }

      const selectedId = this.selectedRgpdPatient()?.id;
      this.rgpdSearchResults.set(
        patients.filter((patient) => patient.id !== selectedId).slice(0, 40)
      );
    } catch {
      if (requestId === this.rgpdSearchRequestId) {
        this.rgpdSearchResults.set([]);
        this.dataManagementError.set('Impossible de rechercher les patients pour l\'export RGPD.');
      }
    } finally {
      if (requestId === this.rgpdSearchRequestId) {
        this.isSearchingRgpdPatients.set(false);
      }
    }
  }

  formatUserName(user: AccessManagedUser): string {
    const fullName = `${user.lastName || ''} ${user.firstName || ''}`.trim();
    return fullName || '-';
  }

  formatCreatedDate(value: string): string {
    if (!value) {
      return '-';
    }

    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      return '-';
    }

    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).format(parsed);
  }

  formatAuditLogDateTime(value: string): string {
    if (!value) {
      return '-';
    }

    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      return '-';
    }

    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(parsed);
  }

  formatAuditLogMetadata(metadata: Record<string, unknown> | null): string {
    if (!metadata || !this.isRecord(metadata)) {
      return '-';
    }

    const changeFields = this.extractChangedFields(metadata);
    if (changeFields.length) {
      const visibleFields = changeFields.slice(0, 3).join(', ');
      const suffix = changeFields.length > 3 ? ', …' : '';
      return `Champs modifies: ${visibleFields}${suffix}`;
    }

    const entries = Object.entries(metadata).filter(([key]) => key !== 'changes');
    if (entries.length === 0) {
      return '-';
    }

    return entries
      .slice(0, 2)
      .map(([key, value]) => `${key}: ${this.stringifyAuditValue(value)}`)
      .join(' | ');
  }

  getSetupSecurityEventLabel(metadata: Record<string, unknown> | null): string {
    const raw = String(metadata?.['event'] ?? '').trim();
    if (!raw) {
      return 'Événement inconnu';
    }

    const found = this.setupSecurityEventOptions.find((option) => option.value === raw);
    return found?.label ?? raw;
  }

  getSetupSecurityEventLabelByKey(eventKey: string): string {
    const raw = String(eventKey ?? '').trim();
    if (!raw) {
      return 'Événement inconnu';
    }

    const found = this.setupSecurityEventOptions.find((option) => option.value === raw);
    return found?.label ?? raw;
  }

  getSecurityEventSeverity(metadata: Record<string, unknown> | null): 'success' | 'warning' | 'danger' {
    const event = String(metadata?.['event'] ?? '').trim();
    const SUCCESS_EVENTS = new Set(['login_attempt_succeeded']);
    const WARNING_EVENTS = new Set([
      'unauthenticated_request_blocked',
      'login_rate_limit_blocked',
      'setup_rate_limit_blocked',
    ]);
    if (SUCCESS_EVENTS.has(event)) return 'success';
    if (WARNING_EVENTS.has(event)) return 'warning';
    return 'danger';
  }

  getSetupSecurityPrimaryDetail(metadata: Record<string, unknown> | null): string {
    if (!metadata || !this.isRecord(metadata)) {
      return '-';
    }

    const reason = String(metadata['reason'] ?? '').trim();
    const route = String(metadata['route'] ?? '').trim();
    const method = String(metadata['method'] ?? '').trim();
    const remoteAddress = String(metadata['remoteAddress'] ?? '').trim();

    const reasonText = reason || 'raison inconnue';
    const routeText = route ? `${method || 'METHOD'} ${route}` : '';
    const addressText = remoteAddress ? `IP: ${remoteAddress}` : '';

    return [reasonText, routeText, addressText].filter((part) => part.length > 0).join(' | ');
  }

  canDeleteUser(user: AccessManagedUser): boolean {
    return user.username !== 'admin';
  }

  canResetUserPassword(user: AccessManagedUser): boolean {
    return this.isCurrentUserSuperAdmin() && user.username !== 'admin' && user.id !== this.currentUser()?.id;
  }

  async resetUserPassword(user: AccessManagedUser): Promise<void> {
    if (!this.canResetUserPassword(user)) {
      return;
    }

    const confirmation = globalThis.confirm(
      `Réinitialiser le mot de passe de ${user.username}\u00a0?\n\nUn mot de passe temporaire sera généré et affiché une seule fois.`
    );
    if (!confirmation) {
      return;
    }

    this.userProfileLinkError.set('');
    this.userProfileLinkSuccess.set('');
    this.resetPasswordTempResult.set(null);
    this.resettingPasswordUserId.set(user.id);

    try {
      const tempPassword = await this.api.resetUserPassword(user.id);
      this.resetPasswordTempResult.set({ userId: user.id, tempPassword });
    } catch {
      this.userProfileLinkError.set('Le mot de passe n\'a pas pu être réinitialisé. Vérifiez votre connexion puis réessayez.');
    } finally {
      this.resettingPasswordUserId.set(null);
    }
  }

  async deleteUser(user: AccessManagedUser): Promise<void> {
    if (!this.canDeleteUser(user)) {
      this.userProfileLinkError.set('Le compte administrateur principal ne peut pas être supprimé.');
      return;
    }

    const confirmation = globalThis.confirm(
      `Supprimer le compte ${user.username}\u00a0?\n\nCette personne ne pourra plus se connecter au logiciel. Cette action est définitive.`
    );
    if (!confirmation) {
      return;
    }

    this.userProfileLinkError.set('');
    this.userProfileLinkSuccess.set('');
    this.deletingUserId.set(user.id);

    try {
      await this.api.deleteUserAccount(user.id);
      this.users.update((items) => items.filter((item) => item.id !== user.id));

      if (this.selectedUserId() === user.id) {
        this.selectedUserId.set(null);
      }

      this.userProfileLinkSuccess.set('Compte utilisateur supprimé.');
    } catch {
      this.userProfileLinkError.set('Ce compte n\'a pas pu être supprimé. Vérifiez votre connexion puis réessayez.');
    } finally {
      this.deletingUserId.set(null);
    }
  }

  async saveUserAccount(): Promise<void> {
    if (this.userForm.invalid) {
      this.userForm.markAllAsTouched();
      this.userProfileLinkError.set('Un champ est vide ou incorrect. Vérifiez l\'identifiant de connexion, l\'adresse email et le nombre d\'années des statistiques.');
      // On ouvre l'onglet qui contient le premier champ en erreur avant d'y placer le curseur.
      const invalidUserTab = this.userModalTabs.find((tab) =>
        this.getUserModalTabFields(tab.id).some((field) => this.userForm.get(field)?.invalid)
      );
      if (invalidUserTab) {
        this.selectUserModalTab(invalidUserTab.id);
      }
      this.focusFirstInvalidField();
      return;
    }

    if (this.userSignatureError()) {
      this.userProfileLinkError.set('Veuillez corriger le champ signature avant d\'enregistrer.');
      return;
    }

    const userId = this.selectedUserId();
    const payload = this.buildUserAccountPayload();
    const isCreate = this.isCreatingUserMode() || !userId;

    this.userProfileLinkError.set('');
    this.userProfileLinkSuccess.set('');

    if (!payload.profileId) {
      this.userProfileLinkError.set('Veuillez sélectionner un profil.');
      return;
    }

    const raw = this.userForm.getRawValue();
    const password = String(raw.password ?? '').trim();
    const confirmPassword = String(raw.confirmPassword ?? '').trim();

    const invite = isCreate && this.sendUserInvitation();
    if (invite) {
      if (!payload.isActive || !payload.email.trim()) {
        this.userProfileLinkError.set('Pour envoyer une invitation, le compte doit être actif et avoir une adresse e-mail.');
        return;
      }
    } else if (isCreate && !password) {
      this.userProfileLinkError.set('Le mot de passe est obligatoire pour créer un compte.');
      return;
    }

    if (!invite && (password || confirmPassword)) {
      if (!password || !confirmPassword) {
        this.userProfileLinkError.set('Pour changer le mot de passe, saisissez-le deux fois\u00a0: mot de passe et confirmation.');
        return;
      }

      if (password !== confirmPassword) {
        this.userProfileLinkError.set('Les deux mots de passe saisis ne sont pas identiques.');
        return;
      }
    }

    // Son propre mot de passe ou sa propre adresse e-mail se changent dans « Mon profil », qui redemande
    // le mot de passe actuel (le serveur l'exige aussi ici).
    const editedUser = isCreate ? undefined : this.users().find((item) => item.id === userId);
    if (editedUser && editedUser.username === this.auth.username()
      && (password || payload.email.trim().toLowerCase() !== String(editedUser.email ?? '').trim().toLowerCase())) {
      this.userProfileLinkError.set('Pour changer votre propre mot de passe ou votre adresse e-mail, passez par « Mon profil »\u00a0: votre mot de passe actuel y est demandé.');
      return;
    }

    if (isCreate) {
      this.isCreatingUserAccount.set(true);
    } else {
      this.isSavingUserAccount.set(true);
    }

    try {
      if (isCreate) {
        const created = await this.api.createUserAccount(invite ? { ...payload, password: '', sendInvitation: true } : payload);
        const createdUser = created.user;
        this.users.update((items) => [...items, createdUser].sort((a, b) => a.username.localeCompare(b.username)));
        this.selectUserForProfileLink(createdUser.id);
        if (!invite) {
          this.userProfileLinkSuccess.set('Compte utilisateur créé.');
        } else if (created.invitationSent) {
          this.userProfileLinkSuccess.set(`Compte créé. Une invitation valable 72 heures a été envoyée à ${payload.email.trim()}.`);
        } else {
          this.userProfileLinkError.set('Compte créé, mais l’invitation n’a pas pu être envoyée. Utilisez « Réinitialiser le mot de passe » pour lui donner un mot de passe temporaire.');
        }
        this.closeUserModal(true);
      } else {
        await this.api.updateUserAccount(userId, payload);

        const profileLabel = this.profiles().find((profile) => profile.id === payload.profileId)?.label ?? null;
        const cabinetName = payload.officeId
          ? this.offices().find((office) => office.id === payload.officeId)?.name ?? ''
          : '';
        this.users.update((items) =>
          items
            .map((item) =>
              item.id === userId
                ? {
                    ...item,
                    ...payload,
                    role: payload.role ?? item.role,
                    cabinetName,
                    profileLabel
                  }
                : item
            )
            .sort((a, b) => a.username.localeCompare(b.username))
        );

        this.userForm.controls.password.setValue('');
        this.userForm.controls.confirmPassword.setValue('');
        this.userSignatureValue.set(payload.signatureText);
        this.selectedUserSignatureFileName.set('');
        this.userProfileLinkSuccess.set('Compte utilisateur mis à jour.');
        this.closeUserModal(true);
      }
    } catch {
      this.userProfileLinkError.set('Le compte n\'a pas pu être enregistré. Vérifiez votre connexion puis réessayez.');
    } finally {
      this.isCreatingUserAccount.set(false);
      this.isSavingUserAccount.set(false);
    }
  }

  async createProfile(): Promise<void> {
    if (this.profileForm.invalid) {
      this.profileForm.markAllAsTouched();
      this.focusFirstInvalidField();
      return;
    }

    this.profileFormError.set('');
    const raw = this.profileForm.getRawValue();
    const label = raw.label.trim();
    const description = raw.description.trim();

    if (!label) {
      this.profileFormError.set('Le nom du profil est obligatoire.');
      return;
    }

    const exists = this.profiles().some((profile) => profile.label.toLowerCase() === label.toLowerCase());
    if (exists) {
      this.profileFormError.set('Un profil avec ce nom existe déjà.');
      return;
    }

    this.isCreatingProfile.set(true);
    try {
      const profile = await this.api.createAccessProfile(label, description);
      const normalizedProfile = this.normalizeProfile(profile);

      this.profiles.update((items) => [...items, normalizedProfile]);
      this.selectedProfileId.set(normalizedProfile.id);
      this.profileForm.reset({ label: '', description: '' });
      this.isCreateProfileModalOpen.set(false);
    } catch {
      this.profileFormError.set('Le profil n\'a pas pu être créé. Vérifiez votre connexion puis réessayez.');
    } finally {
      this.isCreatingProfile.set(false);
    }
  }

  openCreateProfileModal(): void {
    this.profileFormError.set('');
    this.profileForm.reset({ label: '', description: '' });
    this.isCreateProfileModalOpen.set(true);
  }

  closeCreateProfileModal(): void {
    if (this.isCreatingProfile()) {
      return;
    }

    if (this.profileForm.dirty && !globalThis.confirm('Fermer sans enregistrer\u00a0?\n\nCe que vous avez saisi sera perdu.')) {
      return;
    }

    this.profileFormError.set('');
    this.isCreateProfileModalOpen.set(false);
  }

  selectProfile(profileId: string): void {
    this.selectedProfileId.set(profileId);
  }

  updateCurrentUserProfileId(profileId: string): void {
    this.currentUserProfileId.set(profileId || this.superAdminId);
  }

  isSuperAdminSelected(): boolean {
    return this.selectedProfile().id === this.superAdminId;
  }

  isPermissionEnabled(domainId: AccessDomainId, permissionId: string): boolean {
    return Boolean(this.selectedProfile().rights[domainId]?.[permissionId]);
  }

  isDomainFullyEnabled(domain: AccessDomain): boolean {
    return domain.permissions.every((permission) => this.isPermissionEnabled(domain.id, permission.id));
  }

  setDomainAll(domain: AccessDomain, enabled: boolean): void {
    if (this.isSuperAdminSelected()) {
      return;
    }

    this.profiles.update((items) =>
      items.map((profile) => {
        if (profile.id !== this.selectedProfile().id) {
          return profile;
        }

        const currentDomain = profile.rights[domain.id] ?? {};
        const nextDomain = { ...currentDomain };

        for (const permission of domain.permissions) {
          nextDomain[permission.id] = enabled;
        }

        return {
          ...profile,
          rights: {
            ...profile.rights,
            [domain.id]: nextDomain
          }
        };
      })
    );

    this.schedulePersistSelectedProfileRights();
  }

  setPermission(domainId: AccessDomainId, permissionId: string, enabled: boolean): void {
    if (this.isSuperAdminSelected()) {
      return;
    }

    this.profiles.update((items) =>
      items.map((profile) => {
        if (profile.id !== this.selectedProfile().id) {
          return profile;
        }

        const currentDomain = profile.rights[domainId] ?? {};
        return {
          ...profile,
          rights: {
            ...profile.rights,
            [domainId]: {
              ...currentDomain,
              [permissionId]: enabled
            }
          }
        };
      })
    );

    this.schedulePersistSelectedProfileRights();
  }

  async saveCurrentUserProfile(): Promise<void> {
    this.profileLinkError.set('');
    this.profileLinkSuccess.set('');

    const profileId = this.currentUserProfileId();
    if (!profileId) {
      this.profileLinkError.set('Veuillez sélectionner un profil.');
      return;
    }

    this.isSavingCurrentUserProfile.set(true);
    try {
      await this.api.updateCurrentUserAccessProfile(profileId);
      this.currentUser.update((user) =>
        user
          ? {
              ...user,
              profileId,
              profileLabel: this.profiles().find((profile) => profile.id === profileId)?.label ?? null
            }
          : user
      );
      this.profileLinkSuccess.set('Profil du compte mis à jour.');
    } catch {
      this.profileLinkError.set('Impossible de mettre à jour le profil du compte.');
    } finally {
      this.isSavingCurrentUserProfile.set(false);
    }
  }

  private buildRights(defaultValue: boolean): Record<AccessDomainId, Record<string, boolean>> {
    return this.accessDomains.reduce((acc, domain) => {
      const permissions = domain.permissions.reduce((permissionMap, permission) => {
        permissionMap[permission.id] = defaultValue;
        return permissionMap;
      }, {} as Record<string, boolean>);

      acc[domain.id] = permissions;
      return acc;
    }, {} as Record<AccessDomainId, Record<string, boolean>>);
  }

  private normalizeProfile(profile: {
    id: string;
    label: string;
    description: string;
    immutable?: boolean;
    rights: Record<string, Record<string, boolean>>;
  }): AccessProfile {
    const baseRights = this.buildRights(false);

    for (const domain of this.accessDomains) {
      for (const permission of domain.permissions) {
        baseRights[domain.id][permission.id] = Boolean(profile.rights?.[domain.id]?.[permission.id]);
      }
    }

    return {
      id: profile.id,
      label: profile.label,
      description: profile.description,
      immutable: Boolean(profile.immutable),
      rights: baseRights
    };
  }

  private schedulePersistSelectedProfileRights(): void {
    if (this.rightsPersistTimer) {
      clearTimeout(this.rightsPersistTimer);
    }

    this.rightsPersistTimer = setTimeout(() => {
      void this.persistSelectedProfileRights();
    }, 180);
  }

  private async persistSelectedProfileRights(): Promise<void> {
    const profile = this.selectedProfile();
    if (!profile || profile.immutable) {
      return;
    }

    this.rightsSaveError.set('');
    this.isSavingRights.set(true);
    try {
      await this.api.updateAccessProfileRights(profile.id, { rights: profile.rights });
    } catch {
      this.rightsSaveError.set('Ce changement de droit n\'a pas pu être enregistré. Vérifiez votre connexion puis réessayez.');
    } finally {
      this.isSavingRights.set(false);
    }
  }

  private async loadAccessProfiles(): Promise<void> {
    this.isProfilesLoading.set(true);
    this.profileFormError.set('');
    try {
      const profiles = await this.api.getAccessProfiles();
      if (!profiles.length) {
        return;
      }

      this.profiles.set(profiles.map((profile) => this.normalizeProfile(profile)));

      const currentSelected = this.selectedProfileId();
      const stillExists = profiles.some((profile) => profile.id === currentSelected);
      if (!stillExists) {
        this.selectedProfileId.set(profiles[0].id);
      }
    } catch {
      this.profileFormError.set('Impossible de charger les profils depuis le serveur.');
    } finally {
      this.isProfilesLoading.set(false);
    }
  }

  private async loadCurrentUser(): Promise<void> {
    try {
      const user = await this.api.me();
      this.currentUser.set(user);
      const profileId = user.profileId;

      if (profileId) {
        this.currentUserProfileId.set(profileId);
      }
    } catch {
      this.profileLinkError.set('Impossible de récupérer le compte utilisateur courant.');
    }
  }

  private async loadUsers(): Promise<void> {
    this.isUsersLoading.set(true);
    this.userProfileLinkError.set('');
    try {
      const users = await this.api.getUsers();
      this.users.set(users);

      const firstUser = users[0] ?? null;
      if (firstUser) {
        this.selectUserForProfileLink(firstUser.id);
      } else {
        this.startCreateUserAccount();
      }
    } catch {
      this.userProfileLinkError.set('Impossible de charger les utilisateurs.');
    } finally {
      this.isUsersLoading.set(false);
    }
  }

  private async loadAuditLogs(): Promise<void> {
    this.isAuditLogsLoading.set(true);
    this.auditLogsError.set('');

    try {
      const logs = await this.api.getAuditLogs(this.selectedAuditLogLimit());
      this.auditLogs.set(logs);
    } catch {
      this.auditLogsError.set('Impossible de charger les logs d\'audit.');
    } finally {
      this.isAuditLogsLoading.set(false);
    }
  }

  private async loadSetupSecurityLogs(): Promise<void> {
    this.isSetupSecurityLogsLoading.set(true);
    this.setupSecurityLogsError.set('');

    try {
      const logs = await this.api.getSetupSecurityAuditLogs(
        this.selectedAuditLogLimit(),
        this.selectedSetupSecurityEvent()
      );
      this.setupSecurityLogs.set(logs);
    } catch {
      this.setupSecurityLogsError.set('Les incidents de sécurité n\'ont pas pu être chargés. Cliquez sur « Actualiser les incidents ».');
    } finally {
      this.isSetupSecurityLogsLoading.set(false);
    }
  }

  private async loadAgendaSettings(): Promise<void> {
    this.isAgendaSettingsLoading.set(true);
    this.agendaSettingsError.set('');

    try {
      const payload = await this.api.getAgendaSettings();
      this.applyAgendaSettings(payload);
    } catch {
      this.agendaSettingsError.set('Les réglages de l\'agenda n\'ont pas pu être chargés. Rechargez la page.');
    } finally {
      this.isAgendaSettingsLoading.set(false);
    }
  }

  private initializeInlineOfficeAgendaForm(): void {
    const officeId = this.editingOfficeId();
    if (!officeId) {
      return;
    }

    const office = this.offices().find((item) => item.id === officeId);
    const currentOfficeCalendar = this.officeCalendars()[0] ?? null;
    const visibility: 'all' | 'selected' = currentOfficeCalendar?.visibility === 'selected' ? 'selected' : 'all';

    this.editingLocalCalendarTempKey.set(currentOfficeCalendar?.tempKey ?? null);
    this.localCalendarModalOfficeId.set(officeId);
    this.localCalendarForm.reset({
      name: currentOfficeCalendar?.name?.trim() || `Agenda principal - ${office?.name ?? 'Cabinet'}`,
      description: currentOfficeCalendar?.description?.trim() || '',
      colorHex: currentOfficeCalendar?.colorHex || '#4d92d1',
      visibility
    });
    this.localCalendarModalSelectedUserIds.set(currentOfficeCalendar ? [...currentOfficeCalendar.visibleUserIds] : []);
    this.agendaSettingsError.set('');
    this.agendaSettingsSuccess.set('');
  }

  private applyAgendaSettings(payload: AgendaSettingsPayload): void {
    this.agendaSettingsForm.reset({
      lunchStartHour: payload.settings.lunchStartHour,
      lunchEndHour: payload.settings.lunchEndHour,
      defaultSessionDurationMinutes: payload.settings.defaultSessionDurationMinutes,
      slotDurationMinutes: payload.settings.slotDurationMinutes,
      displayHeight: payload.settings.displayHeight,
      autoConsultationType: payload.settings.autoConsultationType
    });

    this.localCalendars.set(
      payload.localCalendars.map((calendar, index) => ({
        ...calendar,
        displayOrder: index + 1,
        tempKey: this.createTempKey('cal')
      }))
    );
  }

  private buildAgendaSettingsPayload(): AgendaSettingsPayload {
    const raw = this.agendaSettingsForm.getRawValue();

    return {
      settings: {
        lunchStartHour: Number(raw.lunchStartHour),
        lunchEndHour: Number(raw.lunchEndHour),
        defaultSessionDurationMinutes: Number(raw.defaultSessionDurationMinutes),
        slotDurationMinutes: Number(raw.slotDurationMinutes),
        displayHeight: Number(raw.displayHeight),
        autoConsultationType: raw.autoConsultationType,
        showWeekend: false,
        showPatientSex: true,
        showPatientMobilePhone: true,
        showPatientLandlinePhone: false,
        showAppointmentComment: true,
        patientRemarksDisplay: 'hidden',
        appointmentColorMode: 'calendar'
      },
      localCalendars: this.localCalendars().map((calendar, index) => ({
        id: calendar.id,
        name: calendar.name.trim(),
        description: calendar.description.trim(),
        colorHex: calendar.colorHex.trim() || '#4d92d1',
        visibility: calendar.visibility,
        visibleUserIds: calendar.visibility === 'selected' ? [...new Set(calendar.visibleUserIds)] : [],
        visibleUsernames: [],
        officeId: Number(calendar.officeId),
        displayOrder: index + 1
      }))
    };
  }

  private buildUserAccountPayload(): UserAccountPayload {
    const raw = this.userForm.getRawValue();
    const officeIds = [...new Set(this.selectedUserOfficeIds()
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id) && id > 0))];

    return {
      isActive: raw.isActive,
      profileId: raw.profileId.trim(),
      role: raw.role.trim(),
      officeId: officeIds.length > 0 ? officeIds[0] : null,
      officeIds,
      username: raw.username.trim(),
      password: raw.password.trim(),
      lastName: raw.lastName.trim(),
      firstName: raw.firstName.trim(),
      email: raw.email.trim(),
      mobilePhone: raw.mobilePhone.trim(),
      country: raw.country.trim() || 'France',
      siret: raw.siret.trim(),
      adeliCode: raw.adeliCode.trim(),
      rppsCode: raw.rppsCode.trim(),
      apeNafCode: raw.apeNafCode.trim(),
      nameSuffixText: raw.nameSuffixText.trim(),
      letterHeader: raw.letterHeader.trim(),
      letterFooter: raw.letterFooter.trim(),
      signatureText: raw.signatureText.trim(),
      colorHex: raw.colorHex.trim() || '#4d92d1',
      bankName: raw.bankName.trim(),
      iban: raw.iban.trim(),
      defaultAgendaView: raw.defaultAgendaView.trim() || 'Semaine',
      defaultYearsForStatistics: Number(raw.defaultYearsForStatistics) || 5,
      invoiceMentions: raw.invoiceMentions.trim(),
      includeFreeConsultations: raw.includeFreeConsultations,
      showConsultationHour: raw.showConsultationHour
    };
  }

  private captureUserModalBaseline(): void {
    const baseline = this.buildUserAccountPayload();
    this.userModalBaselinePayload.set({ ...baseline, officeIds: [...baseline.officeIds] });
    this.userModalBaselineOfficeIds.set([...baseline.officeIds]);
  }

  private getUserModalTabFields(tabId: UserModalTabId): Array<Exclude<keyof UserAccountPayload, 'officeIds'>> {
    switch (tabId) {
      case 'identity':
        return ['username', 'password', 'lastName', 'firstName', 'email', 'mobilePhone', 'country'];
      case 'professional':
        return ['siret', 'nameSuffixText', 'adeliCode', 'rppsCode', 'apeNafCode', 'letterHeader', 'letterFooter', 'signatureText', 'colorHex'];
      case 'billing':
        return ['bankName', 'iban', 'invoiceMentions'];
      case 'preferences':
        return ['defaultAgendaView', 'defaultYearsForStatistics', 'includeFreeConsultations', 'showConsultationHour'];
      case 'application-rights':
        return ['isActive', 'profileId', 'role'];
      case 'cabinet-rights':
        return [];
      default:
        return [];
    }
  }

  private areJsonValuesEqual(left: unknown, right: unknown): boolean {
    return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
  }

  private areNumberListsEqual(left: number[], right: number[]): boolean {
    const normalizedLeft = [...new Set(left.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0))]
      .sort((a, b) => a - b);
    const normalizedRight = [...new Set(right.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0))]
      .sort((a, b) => a - b);

    return this.areJsonValuesEqual(normalizedLeft, normalizedRight);
  }

  private readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => {
        const result = reader.result;
        if (typeof result === 'string') {
          resolve(result);
          return;
        }

        reject(new Error('INVALID_FILE_RESULT'));
      };

      reader.onerror = () => reject(reader.error ?? new Error('FILE_READ_ERROR'));
      reader.readAsDataURL(file);
    });
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  private extractChangedFields(metadata: Record<string, unknown>): string[] {
    const rawChanges = metadata['changes'];
    if (!Array.isArray(rawChanges)) {
      return [];
    }

    return rawChanges
      .map((change) => {
        if (!this.isRecord(change)) {
          return '';
        }

        const field = change['field'];
        return typeof field === 'string' ? field.trim() : '';
      })
      .filter((field) => field.length > 0);
  }

  private stringifyAuditValue(value: unknown): string {
    if (value === null || value === undefined) {
      return '-';
    }

    if (typeof value === 'string') {
      return value;
    }

    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }

    if (Array.isArray(value)) {
      return `${value.length} element(s)`;
    }

    if (this.isRecord(value)) {
      return '{...}';
    }

    return String(value);
  }

  readonly reorderAnnouncement = signal('');

  /**
   * Alternative clavier au glisser-déposer des listes (tarifs, moyens de paiement,
   * motifs) : Alt + flèche haut/bas déplace la ligne où se trouve le curseur.
   */
  moveRowWithKeyboard(
    event: Event,
    list: 'service-types' | 'payment-methods' | 'reasons',
    tempKey: string,
    direction: -1 | 1,
    profileTempKey?: string
  ): void {
    event.preventDefault();

    let position = 0;
    let total = 0;
    const move = <T extends { tempKey: string }>(items: T[]): T[] => {
      const index = items.findIndex((item) => item.tempKey === tempKey);
      const neighbour = items[index + direction];
      total = items.length;
      position = index + 1;
      if (index < 0 || !neighbour) {
        return items;
      }
      position = index + direction + 1;
      return this.moveByTempKey(items, tempKey, neighbour.tempKey);
    };

    if (list === 'service-types') {
      this.serviceTypes.update((items) => move(items));
    } else if (list === 'payment-methods') {
      this.paymentMethods.update((items) => move(items));
    } else {
      this.consultationProfiles.update((profiles) =>
        profiles.map((profile) =>
          profile.tempKey === profileTempKey ? { ...profile, reasons: move(profile.reasons) } : profile
        )
      );
    }

    this.reorderAnnouncement.set(`Ligne déplacée\u00a0: position ${position} sur ${total}.`);

    // La ligne change de place dans la page : on rend le curseur au champ en cours.
    const target = event.target;
    if (target instanceof HTMLElement) {
      setTimeout(() => target.focus());
    }
  }

  private moveByTempKey<T extends { tempKey: string }>(items: T[], draggedTempKey: string, targetTempKey: string): T[] {
    const sourceIndex = items.findIndex((item) => item.tempKey === draggedTempKey);
    const targetIndex = items.findIndex((item) => item.tempKey === targetTempKey);

    if (sourceIndex < 0 || targetIndex < 0) {
      return items;
    }

    const next = [...items];
    const [moved] = next.splice(sourceIndex, 1);
    next.splice(targetIndex, 0, moved);
    return next;
  }

  private createTempKey(prefix: string): string {
    const randomPart = Math.random().toString(36).slice(2, 10);
    return `${prefix}-${Date.now()}-${randomPart}`;
  }

  // Offices Management

  async loadOffices(): Promise<void> {
    if (!this.canReadOfficeSettings()) {
      this.offices.set([]);
      this.officesError.set('Vous n\'avez pas le droit de consulter les réglages des cabinets.');
      return;
    }

    this.isOfficesLoading.set(true);
    this.officesError.set('');

    try {
      const offices = await this.api.getOffices();
      this.offices.set(offices);
      const currentTargetOfficeId = this.dataImportTargetOfficeId();
      const hasCurrentTargetOffice = offices.some((office) => office.id === currentTargetOfficeId);
      if (!hasCurrentTargetOffice) {
        this.dataImportTargetOfficeId.set(offices[0]?.id ?? null);
      }

      if (offices.length > 0 && this.serviceTypes().length === 0 && this.paymentMethods().length === 0) {
        const firstOffice = offices[0];
        this.serviceTypes.set(
          firstOffice.serviceTypes.map((item, index) => ({
            ...item,
            displayOrder: index + 1,
            tempKey: this.createTempKey('srv')
          }))
        );
        this.paymentMethods.set(
          firstOffice.paymentMethods.map((item, index) => ({
            ...item,
            displayOrder: index + 1,
            tempKey: this.createTempKey('pay')
          }))
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Les cabinets n\'ont pas pu être chargés. Rechargez la page.';
      this.officesError.set(message);
      console.error('Error loading offices:', err);
    } finally {
      this.isOfficesLoading.set(false);
    }
  }

  openOfficeModal(officeId?: number): void {
    if (officeId && !this.canUpdateOffice(officeId)) {
      return;
    }

    if (!officeId && !this.canCreateOffice()) {
      return;
    }

    this.officesError.set('');
    this.officesSuccess.set('');
    this.editingOfficeId.set(officeId ?? null);
    if (officeId) {
      this.navOfficeId.set(officeId);
    }
    this.officeModalTab.set('general');
    this.officeCreateStep.set(1);

    if (!this.isAgendaSettingsLoading() && this.localCalendars().length === 0) {
      void this.loadAgendaSettings();
    }

    if (this.users().length === 0 && !this.isUsersLoading()) {
      void this.loadUsers();
    }

    if (officeId) {
      this.stopOfficeDraftAutosave();
      const office = this.offices().find((o) => o.id === officeId);
      if (office) {
        const openingHours = this.ensureOfficeOpeningHours(office.openingHours);
        this.officeOpeningHoursDraft.set(openingHours);
        this.serviceTypes.set(
          office.serviceTypes.map((item, index) => ({
            ...item,
            displayOrder: index + 1,
            tempKey: this.createTempKey('srv')
          }))
        );
        this.paymentMethods.set(
          office.paymentMethods.map((item, index) => ({
            ...item,
            displayOrder: index + 1,
            tempKey: this.createTempKey('pay')
          }))
        );
        this.consultationProfiles.set(this.toEditableConsultationProfiles(office.consultationProfiles));
        this.officeUserDelegations.set(this.toEditableOfficeUserDelegations(office.officeUserDelegations));
        this.patientLetterTemplates.set(Array.isArray(office.patientLetterTemplates) ? office.patientLetterTemplates.map(t => ({ title: t.title || '', content: t.content || '' })) : []);
        this.activePatientLetterIndex.set(0);
        this.activeLetterSubTab.set('payment-reminder');
        this.officeForm.reset({
          name: office.name,
          defaultSessionDurationMinutes: office.defaultSessionDurationMinutes,
          country: office.country || 'France',
          devise: office.devise || 'EUR',
          invoiceNumberFormat: office.invoiceNumberFormat,
          numberingConfiguration: office.numberingConfiguration,
          alwaysShowSocialSecurityAndMutuelle: office.alwaysShowSocialSecurityAndMutuelle,
          hideVatMention: office.hideVatMention,
          addressLine1: office.addressLine1 || '',
          addressLine2: office.addressLine2 || '',
          postalCode: office.postalCode || '',
          city: office.city || '',
          phoneMobile: office.phoneMobile || '',
          phoneLandline: office.phoneLandline || '',
          phoneFax: office.phoneFax || '',
          email: office.email || '',
          website: office.website || '',
          vatNumber: office.vatNumber || '',
          logoData: office.logoData || '',
          paymentReminderLetterTitle: office.paymentReminderLetterTemplate?.title || DEFAULT_PAYMENT_REMINDER_LETTER_TITLE,
          paymentReminderLetterContent: office.paymentReminderLetterTemplate?.content || DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT,
          openingHoursJson: JSON.stringify(openingHours)
        });
      }
    } else {
      this.officeDraftSaveState.set('idle');
      this.lastOfficeDraftSavedAt.set(null);
      const openingHours = this.createDefaultOfficeOpeningHours();
      this.officeOpeningHoursDraft.set(openingHours);
      this.serviceTypes.set([]);
      this.paymentMethods.set(this.createDefaultPaymentMethods());
      this.consultationProfiles.set([]);
      this.officeUserDelegations.set([]);
      this.officeForm.reset({
        name: '',
        defaultSessionDurationMinutes: 60,
        country: 'France',
        devise: 'EUR',
        invoiceNumberFormat: 'AAAA-XXXXXX',
        numberingConfiguration: 'Numérotation globale au cabinet',
        alwaysShowSocialSecurityAndMutuelle: false,
        hideVatMention: false,
        addressLine1: '',
        addressLine2: '',
        postalCode: '',
        city: '',
        phoneMobile: '',
        phoneLandline: '',
        phoneFax: '',
        email: '',
        website: '',
        vatNumber: '',
        logoData: '',
        paymentReminderLetterTitle: DEFAULT_PAYMENT_REMINDER_LETTER_TITLE,
        paymentReminderLetterContent: DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT,
        openingHoursJson: JSON.stringify(openingHours)
      });

      this.patientLetterTemplates.set([]);
      this.activePatientLetterIndex.set(0);
      this.activeLetterSubTab.set('payment-reminder');
      void this.loadOfficeDraft();
      this.startOfficeDraftAutosave();
    }

    this.localCalendarForm.markAsPristine();
    this.officeFormBaseline = officeId ? this.buildOfficeFormSnapshot() : null;
    this.isOfficeModalOpen.set(true);
  }

  setOfficeConfigTarget(value: string): void {
    const parsed = Number(value);
    this.officeConfigTargetId.set(Number.isInteger(parsed) && parsed > 0 ? parsed : null);
  }

  openMovedOfficeConfiguration(tabId: 'consultation-reasons' | 'patient-letters'): void {
    const targetOfficeId = this.officeConfigTargetId() ?? this.offices()[0]?.id ?? null;

    if (!targetOfficeId) {
      this.officesError.set('Aucun cabinet disponible. Ajoutez d\'abord un cabinet.');
      return;
    }

    this.openOfficeModal(targetOfficeId);
    this.selectOfficeModalTab(tabId);
  }

  closeOfficeModal(forceClose = false): void {
    // En création, la saisie est gardée en brouillon et retrouvée à la réouverture : rien n'est perdu.
    // En modification, on compare avec l'état à l'ouverture avant de fermer.
    if (!forceClose && this.editingOfficeId() && this.hasOfficeFormUnsavedChanges()) {
      const confirmed = globalThis.confirm('Fermer sans enregistrer\u00a0?\n\nLes modifications de ce cabinet seront perdues.');
      if (!confirmed) {
        return;
      }
    }

    if (!this.editingOfficeId()) {
      void this.persistOfficeDraft();
    }

    this.officeFormBaseline = null;
    this.localCalendarForm.markAsPristine();
    this.officeDelegationForm.markAsPristine();
    this.serviceTypeForm.markAsPristine();

    this.stopOfficeDraftAutosave();
    this.isOfficeModalOpen.set(false);
    this.isOfficeDelegationModalOpen.set(false);
    this.officeDelegationModalError.set('');
    this.editingOfficeDelegationTempKey.set(null);
    this.editingOfficeId.set(null);
    this.officeModalTab.set('general');
    this.officeCreateStep.set(1);
  }

  selectOfficeModalTab(tabId: OfficeModalTabId): void {
    this.officeModalTab.set(tabId);

    if (tabId === 'agendas' && this.editingOfficeId()) {
      this.initializeInlineOfficeAgendaForm();
    }
  }

  async saveInlineOfficeAgenda(): Promise<void> {
    const officeId = this.editingOfficeId();
    if (!officeId) {
      this.agendaSettingsError.set('Enregistrez d\'abord le cabinet avant de configurer son agenda.');
      return;
    }

    this.localCalendarModalOfficeId.set(officeId);
    const currentOfficeCalendar = this.officeCalendars()[0] ?? null;
    this.editingLocalCalendarTempKey.set(currentOfficeCalendar?.tempKey ?? null);

    await this.saveLocalCalendarModal();
  }

  addConsultationProfile(): void {
    this.consultationProfiles.update((profiles) => {
      const nextIndex = profiles.length + 1;
      return [
        ...profiles,
        {
          tempKey: this.createTempKey('profile'),
          id: this.createTempKey('profile-id'),
          name: `Profil ${nextIndex}`,
          reasons: [],
          serviceTempKey: ''
        }
      ];
    });
  }

  addOfficeUserDelegation(): void {
    const profileOptions = this.officeDelegationProfileOptions();
    const availableUsers = this.officeDelegationAvailableUserOptions();
    this.editingOfficeDelegationTempKey.set(null);

    this.officeDelegationForm.reset({
      userId: availableUsers[0]?.id ?? 0,
      profileId: profileOptions[0]?.id ?? this.superAdminId
    });
    this.officeDelegationModalError.set('');
    this.isOfficeDelegationModalOpen.set(true);
  }

  closeOfficeDelegationModal(forceClose = false): void {
    if (!forceClose && this.officeDelegationForm.dirty && !globalThis.confirm('Fermer sans enregistrer\u00a0?\n\nCe que vous avez saisi sera perdu.')) {
      return;
    }

    this.isOfficeDelegationModalOpen.set(false);
    this.officeDelegationModalError.set('');
    this.editingOfficeDelegationTempKey.set(null);
  }

  editOfficeUserDelegation(tempKey: string): void {
    const delegation = this.officeUserDelegations().find((item) => item.tempKey === tempKey);
    if (!delegation) {
      return;
    }

    this.editingOfficeDelegationTempKey.set(tempKey);
    this.officeDelegationForm.reset({
      userId: Number(delegation.userId) || 0,
      profileId: String(delegation.profileId ?? '').trim() || this.superAdminId
    });
    this.officeDelegationModalError.set('');
    this.isOfficeDelegationModalOpen.set(true);
  }

  saveOfficeDelegationFromModal(): void {
    if (this.officeDelegationForm.invalid) {
      this.officeDelegationForm.markAllAsTouched();
      this.officeDelegationModalError.set('Choisissez un utilisateur et un profil d\'accès.');
      this.focusFirstInvalidField();
      return;
    }

    const raw = this.officeDelegationForm.getRawValue();
    const userId = Number(raw.userId);
    const profileId = String(raw.profileId ?? '').trim();

    if (!Number.isInteger(userId) || userId <= 0 || !profileId) {
      this.officeDelegationModalError.set('Choisissez un utilisateur et un profil d\'accès dans les listes.');
      return;
    }

    const editingTempKey = this.editingOfficeDelegationTempKey();
    if (editingTempKey) {
      this.officeUserDelegations.update((items) =>
        items.map((item) =>
          item.tempKey === editingTempKey
            ? { ...item, userId, profileId }
            : item
        )
      );

      this.closeOfficeDelegationModal(true);
      return;
    }

    const alreadyExists = this.officeUserDelegations().some((item) => Number(item.userId) === userId);
    if (alreadyExists) {
      this.officeDelegationModalError.set('Cet utilisateur a déjà des droits dans ce cabinet. Modifiez sa ligne dans la liste.');
      return;
    }

    this.officeUserDelegations.update((items) => [
      ...items,
      {
        tempKey: this.createTempKey('delegation'),
        userId,
        profileId
      }
    ]);

    this.closeOfficeDelegationModal(true);
  }

  removeOfficeUserDelegation(tempKey: string): void {
    const target = this.officeUserDelegations().find((item) => item.tempKey === tempKey);
    if (target) {
      const confirmation = globalThis.confirm(
        `Retirer ${this.getOfficeDelegationUserLabel(target)} de ce cabinet\u00a0?\n\n`
        + 'Cette personne n\'aura plus accès à ce cabinet une fois le cabinet enregistré. '
        + 'Son compte n\'est pas supprimé et vous pourrez la rajouter.'
      );
      if (!confirmation) {
        return;
      }
    }

    this.officeUserDelegations.update((items) => items.filter((item) => item.tempKey !== tempKey));
  }

  async exportOfficeDelegations(): Promise<void> {
    const officeId = this.editingOfficeId();
    if (!officeId) {
      return;
    }

    this.isExportingDelegations.set(true);
    try {
      const blob = await this.api.exportOfficeDelegations(officeId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      anchor.href = url;
      anchor.download = `delegations-cabinet-${officeId}-${stamp}.csv`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch {
      // silently ignore export errors — no error state needed for this action
    } finally {
      this.isExportingDelegations.set(false);
    }
  }

  getOfficeDelegationUserLabel(delegation: EditableOfficeUserDelegation): string {
    const userId = Number(delegation.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return 'Utilisateur non defini';
    }

    const userOption = this.officeDelegationUserOptions().find((option) => option.id === userId);
    return userOption?.label ?? `Utilisateur #${userId} (introuvable)`;
  }

  getOfficeDelegationProfileLabel(delegation: EditableOfficeUserDelegation): string {
    const profileId = String(delegation.profileId ?? '').trim();
    if (!profileId) {
      return 'Profil non defini';
    }

    const profileOption = this.officeDelegationProfileOptions().find((option) => option.id === profileId);
    return profileOption?.label ?? `Profil ${profileId} (archivé)`;
  }

  removeConsultationProfile(profileTempKey: string): void {
    const target = this.consultationProfiles().find((profile) => profile.tempKey === profileTempKey);
    if (target && target.reasons.length > 0) {
      const confirmation = globalThis.confirm(
        `Supprimer le profil « ${target.name || 'sans nom'} » et ses ${target.reasons.length} motif(s) de consultation\u00a0?`
      );
      if (!confirmation) {
        return;
      }
    }

    this.consultationProfiles.update((profiles) => profiles.filter((profile) => profile.tempKey !== profileTempKey));
  }

  updateConsultationProfileService(profileTempKey: string, serviceTempKey: string): void {
    this.consultationProfiles.update((profiles) =>
      profiles.map((profile) =>
        profile.tempKey === profileTempKey ? { ...profile, serviceTempKey } : profile
      )
    );
  }

  updateConsultationProfileName(profileTempKey: string, value: string): void {
    this.consultationProfiles.update((profiles) =>
      profiles.map((profile) =>
        profile.tempKey === profileTempKey
          ? { ...profile, name: value }
          : profile
      )
    );
  }

  addConsultationReason(profileTempKey: string): void {
    this.consultationProfiles.update((profiles) =>
      profiles.map((profile) => {
        if (profile.tempKey !== profileTempKey) {
          return profile;
        }

        return {
          ...profile,
          reasons: [
            ...profile.reasons,
            {
              tempKey: this.createTempKey('reason'),
              label: `Motif ${profile.reasons.length + 1}`
            }
          ]
        };
      })
    );
  }

  removeConsultationReason(profileTempKey: string, reasonTempKey: string): void {
    // Un motif tout juste ajouté et jamais renommé se retire sans question.
    const target = this.consultationProfiles()
      .find((profile) => profile.tempKey === profileTempKey)
      ?.reasons.find((reason) => reason.tempKey === reasonTempKey);
    const targetLabel = String(target?.label ?? '').trim();
    if (target && targetLabel && !/^Motif \d+$/.test(targetLabel)) {
      const confirmation = globalThis.confirm(
        `Supprimer le motif de consultation « ${targetLabel} »\u00a0?\n\n`
        + 'Il ne sera plus proposé dans les consultations une fois le cabinet enregistré. '
        + 'Les consultations déjà enregistrées ne sont pas modifiées.'
      );
      if (!confirmation) {
        return;
      }
    }

    this.consultationProfiles.update((profiles) =>
      profiles.map((profile) => {
        if (profile.tempKey !== profileTempKey) {
          return profile;
        }

        return {
          ...profile,
          reasons: profile.reasons.filter((reason) => reason.tempKey !== reasonTempKey)
        };
      })
    );
  }

  updateConsultationReasonLabel(profileTempKey: string, reasonTempKey: string, value: string): void {
    this.consultationProfiles.update((profiles) =>
      profiles.map((profile) => {
        if (profile.tempKey !== profileTempKey) {
          return profile;
        }

        return {
          ...profile,
          reasons: profile.reasons.map((reason) =>
            reason.tempKey === reasonTempKey
              ? { ...reason, label: value }
              : reason
          )
        };
      })
    );
  }

  onConsultationReasonDragStart(event: DragEvent, profileTempKey: string, reasonTempKey: string): void {
    if (!event.dataTransfer) {
      return;
    }

    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', `${profileTempKey}|${reasonTempKey}`);
  }

  onConsultationReasonDragOver(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
  }

  onConsultationReasonDrop(event: DragEvent, profileTempKey: string, targetReasonTempKey: string): void {
    event.preventDefault();

    const payload = event.dataTransfer?.getData('text/plain') ?? '';
    const [sourceProfileTempKey, sourceReasonTempKey] = payload.split('|');
    if (!sourceProfileTempKey || !sourceReasonTempKey || sourceProfileTempKey !== profileTempKey) {
      return;
    }

    this.consultationProfiles.update((profiles) =>
      profiles.map((profile) => {
        if (profile.tempKey !== profileTempKey) {
          return profile;
        }

        return {
          ...profile,
          reasons: this.moveByTempKey(profile.reasons, sourceReasonTempKey, targetReasonTempKey)
        };
      })
    );
  }

  addServiceTypeRow(): void {
    this.serviceTypes.update((items) => [
      ...items,
      {
        id: 0,
        label: `Nouvelle prestation ${items.length + 1}`,
        amountHt: 0,
        vatRate: 0,
        displayOrder: items.length + 1,
        tempKey: this.createTempKey('srv')
      }
    ]);
  }

  invoiceTemplateBlockValue(blockId: InvoiceTemplateBlockId, field: 'x' | 'y' | 'w'): number {
    return this.invoiceTemplateLayout()[blockId][field];
  }

  updateInvoiceTemplateBlock(blockId: InvoiceTemplateBlockId, field: 'x' | 'y' | 'w', value: string): void {
    const nextValue = this.clampInvoiceTemplateValue(field, Number(value));

    const nextLayout: InvoiceTemplateLayout = {
      ...this.invoiceTemplateLayout(),
      [blockId]: {
        ...this.invoiceTemplateLayout()[blockId],
        [field]: nextValue
      }
    };

    const block = nextLayout[blockId];
    if (block.x + block.w > 100) {
      block.x = Math.max(0, 100 - block.w);
    }

    this.invoiceTemplateLayout.set(nextLayout);
    this.officeForm.patchValue({
      invoiceTemplateLayoutJson: this.stringifyInvoiceTemplateLayout(nextLayout)
    });
  }

  onInvoiceTemplateDragStart(event: DragEvent, blockId: InvoiceTemplateBlockId): void {
    const target = event.currentTarget as HTMLElement | null;
    const preview = target?.parentElement as HTMLElement | null;
    if (!target || !preview) {
      return;
    }

    const targetRect = target.getBoundingClientRect();
    const pointerX = Number.isFinite(event.clientX) ? event.clientX : targetRect.left;
    const pointerY = Number.isFinite(event.clientY) ? event.clientY : targetRect.top;

    this.invoiceTemplateDragOffset = {
      x: Math.max(0, pointerX - targetRect.left),
      y: Math.max(0, pointerY - targetRect.top)
    };
    this.draggedInvoiceTemplateBlockId.set(blockId);

    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', blockId);
      event.dataTransfer.setData('application/x-osteo-invoice-block', blockId);
    }
  }

  onInvoiceTemplateDragEnd(): void {
    this.draggedInvoiceTemplateBlockId.set(null);
    this.invoiceTemplateDragOffset = null;
  }

  onInvoiceTemplatePreviewDragOver(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
  }

  onInvoiceTemplatePreviewDrop(event: DragEvent): void {
    event.preventDefault();

    const preview = event.currentTarget as HTMLElement | null;
    if (!preview) {
      this.onInvoiceTemplateDragEnd();
      return;
    }

    const fromTransfer =
      event.dataTransfer?.getData('application/x-osteo-invoice-block')
      || event.dataTransfer?.getData('text/plain')
      || '';
    const blockId = this.toInvoiceTemplateBlockId(fromTransfer) ?? this.draggedInvoiceTemplateBlockId();
    if (!blockId) {
      this.onInvoiceTemplateDragEnd();
      return;
    }

    const previewRect = preview.getBoundingClientRect();
    if (previewRect.width <= 0 || previewRect.height <= 0) {
      this.onInvoiceTemplateDragEnd();
      return;
    }

    const offset = this.invoiceTemplateDragOffset ?? { x: 0, y: 0 };
    const rawLeft = event.clientX - previewRect.left - offset.x;
    const rawTop = event.clientY - previewRect.top - offset.y;

    const nextX = (rawLeft / previewRect.width) * 100;
    const nextY = (rawTop / previewRect.height) * 100;
    this.setInvoiceTemplateBlockPosition(blockId, nextX, nextY);
    this.onInvoiceTemplateDragEnd();
  }

  /**
   * Alternative clavier au glisser-déposer : les flèches déplacent le bloc de
   * 1 % (5 % avec Maj). La nouvelle position est annoncée aux lecteurs d'écran.
   */
  onInvoiceTemplateBlockKeydown(event: KeyboardEvent, blockId: InvoiceTemplateBlockId): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.selectInvoiceTemplateBlock(blockId);
      return;
    }

    const step = event.shiftKey ? 5 : 1;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step]
    };
    const move = moves[event.key];
    if (!move || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }

    event.preventDefault();
    this.selectInvoiceTemplateBlock(blockId);
    const current = this.invoiceTemplateLayout()[blockId];
    this.setInvoiceTemplateBlockPosition(blockId, current.x + move[0], current.y + move[1]);

    const moved = this.invoiceTemplateLayout()[blockId];
    const label = moved.customLabel || this.invoiceTemplateBlockOptions.find((item) => item.key === blockId)?.label || blockId;
    this.invoiceTemplateMoveAnnouncement.set(
      `Bloc ${label}\u00a0: ${moved.x}\u00a0% depuis la gauche, ${moved.y}\u00a0% depuis le haut.`
    );
  }

  selectInvoiceTemplateBlock(blockId: InvoiceTemplateBlockId | null): void {
    this.selectedInvoiceTemplateBlockId.set(blockId);
  }

  toggleInvoiceTemplateBlockVisible(blockId: InvoiceTemplateBlockId): void {
    const layout = this.invoiceTemplateLayout();
    const nextLayout: InvoiceTemplateLayout = {
      ...layout,
      [blockId]: { ...layout[blockId], visible: !layout[blockId].visible }
    };
    this.invoiceTemplateLayout.set(nextLayout);
    this.officeForm.patchValue({ invoiceTemplateLayoutJson: this.stringifyInvoiceTemplateLayout(nextLayout) });
  }

  updateInvoiceTemplateBlockStyle(
    blockId: InvoiceTemplateBlockId,
    field: 'fontSize' | 'color' | 'borderStyle' | 'customLabel' | 'content',
    value: string
  ): void {
    const layout = this.invoiceTemplateLayout();
    let parsed: string | number = value;
    if (field === 'fontSize') {
      parsed = this.clampInvoiceTemplateValue('fontSize', Number(value));
    } else if (field === 'customLabel' || field === 'content') {
      parsed = value.slice(0, field === 'content' ? 5000 : 80);
    }
    const nextLayout: InvoiceTemplateLayout = {
      ...layout,
      [blockId]: { ...layout[blockId], [field]: parsed }
    };
    this.invoiceTemplateLayout.set(nextLayout);
    this.officeForm.patchValue({ invoiceTemplateLayoutJson: this.stringifyInvoiceTemplateLayout(nextLayout) });
  }

  updateInvoiceTemplateGlobalSetting<K extends keyof InvoiceTemplateGlobalSettings>(
    key: K,
    value: string
  ): void {
    const layout = this.invoiceTemplateLayout();
    const parsed: InvoiceTemplateGlobalSettings[K] = key === 'showPageNumber'
      ? (value === 'true') as InvoiceTemplateGlobalSettings[K]
      : value as InvoiceTemplateGlobalSettings[K];
    const nextLayout: InvoiceTemplateLayout = {
      ...layout,
      _global: { ...layout._global, [key]: parsed }
    };
    this.invoiceTemplateLayout.set(nextLayout);
    this.officeForm.patchValue({ invoiceTemplateLayoutJson: this.stringifyInvoiceTemplateLayout(nextLayout) });
  }

  resetInvoiceTemplateLayout(): void {
    const confirmation = globalThis.confirm(
      'Remettre la mise en page de facture d\'origine\u00a0?\n\n'
      + 'Tous les blocs reprendront leur place de départ et vos réglages actuels seront perdus. '
      + 'Vos factures ne changent pas tant que le cabinet n\'est pas enregistré.'
    );
    if (!confirmation) {
      return;
    }

    const def = this.createDefaultInvoiceTemplateLayout();
    this.invoiceTemplateLayout.set(def);
    this.selectedInvoiceTemplateBlockId.set(null);
    this.officeForm.patchValue({ invoiceTemplateLayoutJson: this.stringifyInvoiceTemplateLayout(def) });
  }

  async previewInvoiceTemplatePdf(): Promise<void> {
    const JsPdf = await this.loadJsPdf();
    const layout = this.invoiceTemplateLayout();
    const pdf = this.buildSampleInvoicePdf(layout, JsPdf);
    const blob = pdf.output('blob');
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  insertMentionsVariable(token: string, textareaEl: HTMLTextAreaElement | null): void {
    if (!textareaEl) {
      return;
    }
    const start = textareaEl.selectionStart ?? textareaEl.value.length;
    const end = textareaEl.selectionEnd ?? start;
    const current = textareaEl.value;
    const next = current.slice(0, start) + token + current.slice(end);
    this.updateInvoiceTemplateBlockStyle('mentions', 'content', next);
    textareaEl.value = next;
    const cursor = start + token.length;
    setTimeout(() => {
      textareaEl.setSelectionRange(cursor, cursor);
      textareaEl.focus();
    });
  }

  invoiceTemplateBlockSampleContent(blockId: InvoiceTemplateBlockId): string {
    const map: Record<InvoiceTemplateBlockId, string> = {
      logo: '[ Logo cabinet ]',
      practitioner: 'Dr. Martin Dupont\n12 rue des Ostéopathes\n75001 Paris\nRPPS: 10001234567',
      patient: 'Mme. Sophie Lefort\n5 av. du Parc\n69000 Lyon\nNN: 2 85 12 69 001 012 34',
      invoiceMeta: 'Facture N° DEMO-001\nDate: 01/01/2025\nÉchéance: 01/01/2025',
      lineItems: 'Consultation ostéopathique  1  60,00 €\nBilan postural              1  20,00 €',
      totals: 'Total HT: 80,00 €\nTVA (0%): 0,00 €\nTotal TTC: 80,00 €',
      payment: 'Payé par CB\nDate: 01/01/2025\nMontant: 80,00 €',
      mentions: 'Non remboursé par la Sécurité Sociale.\nConservez ce document à des fins fiscales.',
      signature: '____________________\nSignature'
    };
    return map[blockId] ?? blockId;
  }

  async saveOffice(): Promise<void> {
    const editId = this.editingOfficeId();
    if (editId && !this.canUpdateOffice(editId)) {
      this.officesError.set('Vous n\'avez pas le droit de modifier ce cabinet.');
      return;
    }

    if (!editId && !this.canCreateOffice()) {
      this.officesError.set('Vous n\'avez pas le droit de créer un cabinet.');
      return;
    }

    if (this.officeForm.invalid) {
      this.officeForm.markAllAsTouched();
      // Le bouton reste actif : on explique ce qui bloque et on mène au champ concerné.
      const controls = this.officeForm.controls;
      const invalidTab: OfficeModalTabId | null =
        controls.name.invalid || controls.defaultSessionDurationMinutes.invalid || controls.country.invalid || controls.devise.invalid
          ? 'general'
          : controls.addressLine1.invalid || controls.addressLine2.invalid || controls.postalCode.invalid || controls.city.invalid
            || controls.phoneMobile.invalid || controls.phoneLandline.invalid || controls.phoneFax.invalid
            || controls.email.invalid || controls.website.invalid
            ? 'contact-details'
            : controls.invoiceNumberFormat.invalid || controls.numberingConfiguration.invalid || controls.vatNumber.invalid
              ? 'billing'
              : controls.paymentReminderLetterTitle.invalid || controls.paymentReminderLetterContent.invalid
                ? 'patient-letters'
                : null;
      if (editId && invalidTab) {
        this.selectOfficeModalTab(invalidTab);
      }
      this.officesError.set('Le cabinet n\'a pas été enregistré\u00a0: un champ est vide ou incorrect (nom du cabinet, adresse email…). Corrigez-le puis réessayez.');
      this.focusFirstInvalidField();
      return;
    }

    const payload = this.buildOfficePayload();
    const normalizedPayload = editId
      ? payload
      : {
        ...payload,
        hideVatMention: false,
        vatNumber: '',
        serviceTypes: payload.serviceTypes.map((item) => ({ ...item, vatRate: 0 }))
      };
    const hasInvalidServiceType = normalizedPayload.serviceTypes.some((item) => !item.label.trim());
    const hasInvalidPaymentMethod = normalizedPayload.paymentMethods.some((item) => !item.label.trim());
    if (hasInvalidServiceType || hasInvalidPaymentMethod) {
      this.officesError.set('Chaque prestation et chaque moyen de paiement doit avoir un nom (rubrique « Factures et paiements »).');
      return;
    }

    if (editId) {
      this.isUpdatingOffice.set(editId);
    } else {
      this.isCreatingOffice.set(true);
    }

    this.officesError.set('');
    this.officesSuccess.set('');

    try {
      if (editId) {
        const updated = await this.api.updateOffice(editId, normalizedPayload);
        const offices = this.offices().map((o) => (o.id === editId ? updated : o));
        this.offices.set(offices);
      } else {
        const created = await this.api.createOffice(normalizedPayload);
        this.offices.set([...this.offices(), created]);
        try {
          await this.api.deleteNewOfficeDraft();
        } catch {
          // Non-blocking cleanup.
        }
        this.officeDraftSaveState.set('idle');
        this.lastOfficeDraftSavedAt.set(null);
      }

      if (editId) {
        // Le cabinet reste ouvert, rechargé avec ce que le serveur a enregistré.
        this.reloadOfficeEditor(editId);
      } else {
        this.closeOfficeModal(true);
      }
      this.officesSuccess.set(editId ? 'Cabinet enregistré.' : 'Cabinet créé. Cliquez dessus pour régler son agenda et ses utilisateurs.');

      setTimeout(() => {
        this.officesSuccess.set('');
      }, 3000);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Le cabinet n\'a pas pu être enregistré. Vérifiez votre connexion puis réessayez.';
      this.officesError.set(message);
      console.error('Error saving office:', err);
    } finally {
      this.isCreatingOffice.set(false);
      this.isUpdatingOffice.set(null);
    }
  }

  private isOfficeCreateStepValid(step: OfficeCreateStep): boolean {
    if (step === 1) {
      const raw = this.officeForm.getRawValue();
      return raw.name.trim().length > 0 && Number(raw.defaultSessionDurationMinutes) > 0;
    }

    if (step === 3) {
      const raw = this.officeForm.getRawValue();
      const hasValidNumbering = String(raw.invoiceNumberFormat || '').trim().length > 0
        && String(raw.numberingConfiguration || '').trim().length > 0;
      if (!hasValidNumbering) {
        return false;
      }

      const hasInvalidServiceType = this.serviceTypes().some((item) => !item.label.trim());
      const hasInvalidPaymentMethod = this.paymentMethods().some((item) => !item.label.trim());
      return !hasInvalidServiceType && !hasInvalidPaymentMethod;
    }

    return true;
  }

  private markOfficeCreateStepTouched(step: OfficeCreateStep): void {
    if (step === 1) {
      this.officeForm.controls.name.markAsTouched();
      this.officeForm.controls.defaultSessionDurationMinutes.markAsTouched();
    }

    if (step === 3) {
      this.officeForm.controls.invoiceNumberFormat.markAsTouched();
      this.officeForm.controls.numberingConfiguration.markAsTouched();
    }
  }

  private startOfficeDraftAutosave(): void {
    this.stopOfficeDraftAutosave();

    this.officeDraftStatusTimer = setInterval(() => {
      this.officeDraftStatusNowTick.set(Date.now());
    }, 5_000);

    this.officeDraftAutosaveTimer = setInterval(() => {
      if (!this.isOfficeModalOpen() || this.editingOfficeId()) {
        return;
      }

      void this.persistOfficeDraft();
    }, 8_000);
  }

  private stopOfficeDraftAutosave(): void {
    if (this.officeDraftAutosaveTimer !== null) {
      clearInterval(this.officeDraftAutosaveTimer);
      this.officeDraftAutosaveTimer = null;
    }

    if (this.officeDraftStatusTimer !== null) {
      clearInterval(this.officeDraftStatusTimer);
      this.officeDraftStatusTimer = null;
    }
  }

  private async loadOfficeDraft(): Promise<void> {
    try {
      const draft = await this.api.getNewOfficeDraft();
      if (!draft) {
        return;
      }

      this.applyOfficeDraft(draft);

      const updatedAtMs = Number(new Date(String(draft.updatedAt ?? '').replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, '$1T$2Z')));
      if (Number.isFinite(updatedAtMs) && updatedAtMs > 0) {
        this.lastOfficeDraftSavedAt.set(updatedAtMs);
      }
      this.officeDraftSaveState.set('saved');
    } catch {
      // Non-blocking draft restore.
    }
  }

  private applyOfficeDraft(draft: NewOfficeDraft): void {
    const payload = draft.payload;
    const safeStep = draft.step >= 1 && draft.step <= 6 ? (draft.step as OfficeCreateStep) : 1;

    const openingHours = this.ensureOfficeOpeningHours(payload.openingHours);
    this.officeOpeningHoursDraft.set(openingHours);
    this.officeCreateStep.set(safeStep);

    this.officeForm.patchValue({
      name: String(payload.name ?? ''),
      defaultSessionDurationMinutes: Number(payload.defaultSessionDurationMinutes ?? 60) || 60,
      country: String(payload.country ?? 'France') || 'France',
      devise: payload.devise ?? 'EUR',
      invoiceNumberFormat: payload.invoiceNumberFormat ?? 'AAAA-XXXXXX',
      numberingConfiguration: payload.numberingConfiguration ?? 'Numérotation globale au cabinet',
      alwaysShowSocialSecurityAndMutuelle: Boolean(payload.alwaysShowSocialSecurityAndMutuelle),
      hideVatMention: false,
      addressLine1: String(payload.addressLine1 ?? ''),
      addressLine2: String(payload.addressLine2 ?? ''),
      postalCode: String(payload.postalCode ?? ''),
      city: String(payload.city ?? ''),
      phoneMobile: String(payload.phoneMobile ?? ''),
      phoneLandline: String(payload.phoneLandline ?? ''),
      phoneFax: String(payload.phoneFax ?? ''),
      email: String(payload.email ?? ''),
      website: String(payload.website ?? ''),
      vatNumber: '',
      logoData: String(payload.logoData ?? ''),
      paymentReminderLetterTitle: String(payload.paymentReminderLetterTemplate?.title ?? ''),
      paymentReminderLetterContent: String(payload.paymentReminderLetterTemplate?.content ?? ''),
      openingHoursJson: JSON.stringify(openingHours)
    });

    this.serviceTypes.set(
      Array.isArray(payload.serviceTypes)
        ? payload.serviceTypes.map((item, index) => ({
          id: Number(item?.id) || 0,
          label: String(item?.label ?? ''),
          amountHt: Number(item?.amountHt) || 0,
          vatRate: 0,
          displayOrder: index + 1,
          isChild: item?.isChild === true,
          tempKey: this.createTempKey('srv')
        }))
        : []
    );

    this.paymentMethods.set(
      Array.isArray(payload.paymentMethods)
        ? (() => {
          const mapped = payload.paymentMethods.map((item, index) => ({
            id: Number(item?.id) || 0,
            systemKey: (item as { systemKey?: 'cb' | 'especes' | 'cheque' | null })?.systemKey ?? null,
            isSystem: Boolean((item as { isSystem?: boolean })?.isSystem),
            label: String(item?.label ?? ''),
            isActive: Boolean(item?.isActive),
            displayOrder: index + 1,
            tempKey: this.createTempKey('pay')
          }));
          return mapped.length > 0 ? mapped : this.createDefaultPaymentMethods();
        })()
        : this.createDefaultPaymentMethods()
    );

    this.consultationProfiles.set(this.toEditableConsultationProfiles(payload.consultationProfiles));
    this.officeUserDelegations.set(this.toEditableOfficeUserDelegations(payload.officeUserDelegations));
  }

  private buildOfficeDraftPayload(): CreateOfficePayload {
    const payload = this.buildOfficePayload();
    return {
      ...payload,
      hideVatMention: false,
      vatNumber: '',
      serviceTypes: payload.serviceTypes.map((item) => ({ ...item, vatRate: 0 }))
    };
  }

  private async persistOfficeDraft(): Promise<void> {
    if (this.editingOfficeId() || !this.isOfficeModalOpen()) {
      return;
    }

    if (this.isPersistingOfficeDraft) {
      this.pendingOfficeDraftSave = true;
      return;
    }

    this.isPersistingOfficeDraft = true;
    this.officeDraftSaveState.set('saving');

    try {
      await this.api.saveNewOfficeDraft(this.officeCreateStep(), this.buildOfficeDraftPayload());
      this.lastOfficeDraftSavedAt.set(Date.now());
      this.officeDraftSaveState.set('saved');
    } catch {
      this.officeDraftSaveState.set('error');
    } finally {
      this.isPersistingOfficeDraft = false;
      if (this.pendingOfficeDraftSave) {
        this.pendingOfficeDraftSave = false;
        void this.persistOfficeDraft();
      }
    }
  }

  async deleteOffice(officeId: number): Promise<void> {
    if (!this.canDeleteOffice()) {
      this.officesError.set('Vous n\'avez pas le droit de supprimer un cabinet.');
      return;
    }

    const officeName = this.offices().find((office) => office.id === officeId)?.name ?? '';
    const confirmation = globalThis.confirm(
      `Supprimer le cabinet ${officeName ? `« ${officeName} » ` : ''}?\n\n`
      + 'Le cabinet et ses réglages (horaires, tarifs, agenda, lettres types) seront supprimés. Cette action est définitive.'
    );
    if (!confirmation) {
      return;
    }

    this.isDeletingOffice.set(officeId);
    this.officesError.set('');
    this.officesSuccess.set('');

    try {
      await this.api.deleteOffice(officeId);
      this.offices.set(this.offices().filter((o) => o.id !== officeId));
      this.officesSuccess.set('Cabinet supprimé.');

      setTimeout(() => {
        this.officesSuccess.set('');
      }, 3000);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Le cabinet n\'a pas pu être supprimé. Vérifiez votre connexion puis réessayez.';
      this.officesError.set(message);
      console.error('Error deleting office:', err);
    } finally {
      this.isDeletingOffice.set(null);
    }
  }

  async reorderOffices(officeIds: number[]): Promise<void> {
    if (!this.canReorderOffices()) {
      this.officesError.set('Vous n\'avez pas le droit de changer l\'ordre des cabinets.');
      return;
    }

    try {
      const offices = await this.api.reorderOffices(officeIds);
      this.offices.set(offices);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'L\'ordre des cabinets n\'a pas pu être enregistré. Réessayez.';
      this.officesError.set(message);
      console.error('Error reordering offices:', err);
    }
  }

  onOfficeLogoSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];

    if (!file) {
      return;
    }

    // Max 2MB
    if (file.size > 2 * 1024 * 1024) {
      this.officesError.set('Ce logo est trop lourd (2 Mo maximum). Choisissez une image plus légère.');
      return;
    }

    const reader = new FileReader();
    reader.onload = (e: ProgressEvent<FileReader>) => {
      const result = e.target?.result;
      if (typeof result === 'string') {
        this.officeForm.patchValue({ logoData: result });
      }
    };

    reader.readAsDataURL(file);
  }

  officeDayLabel(day: OfficeWeekDay): string {
    const labels: Record<OfficeWeekDay, string> = {
      monday: 'Lundi',
      tuesday: 'Mardi',
      wednesday: 'Mercredi',
      thursday: 'Jeudi',
      friday: 'Vendredi',
      saturday: 'Samedi',
      sunday: 'Dimanche'
    };

    return labels[day];
  }

  addOfficeOpeningRange(day: OfficeWeekDay): void {
    const draft = this.officeOpeningHoursDraft();
    const dayRanges = draft[day] ?? [];
    const nextRanges = [...dayRanges, { start: '09:00', end: '12:00' }];
    const next = { ...draft, [day]: nextRanges };
    this.officeOpeningHoursDraft.set(next);
    this.officeForm.patchValue({ openingHoursJson: JSON.stringify(next) });
  }

  removeOfficeOpeningRange(day: OfficeWeekDay, index: number): void {
    const draft = this.officeOpeningHoursDraft();
    const dayRanges = draft[day] ?? [];

    if (index < 0 || index >= dayRanges.length) {
      return;
    }

    // Une plage déjà enregistrée pour ce cabinet demande confirmation ; une plage tout juste ajoutée, non.
    const range = dayRanges[index];
    const editingOfficeId = this.editingOfficeId();
    const savedRanges = editingOfficeId
      ? this.offices().find((office) => office.id === editingOfficeId)?.openingHours?.[day] ?? []
      : [];
    if (savedRanges.some((saved) => saved.start === range.start && saved.end === range.end)) {
      const confirmation = globalThis.confirm(
        `Supprimer la plage d'ouverture du ${this.officeDayLabel(day).toLowerCase()}, de ${range.start} à ${range.end}\u00a0?\n\n`
        + 'Elle disparaîtra des horaires du cabinet une fois le cabinet enregistré. Vous pourrez la recréer ensuite.'
      );
      if (!confirmation) {
        return;
      }
    }

    const nextRanges = dayRanges.filter((_, rangeIndex) => rangeIndex !== index);
    const next = { ...draft, [day]: nextRanges };
    this.officeOpeningHoursDraft.set(next);
    this.officeForm.patchValue({ openingHoursJson: JSON.stringify(next) });
  }

  updateOfficeOpeningRange(day: OfficeWeekDay, index: number, field: 'start' | 'end', value: string): void {
    const draft = this.officeOpeningHoursDraft();
    const dayRanges = draft[day] ?? [];

    if (index < 0 || index >= dayRanges.length) {
      return;
    }

    const nextRanges = dayRanges.map((range, rangeIndex) => {
      if (rangeIndex !== index) {
        return range;
      }

      return {
        ...range,
        [field]: value
      };
    });

    const next = { ...draft, [day]: nextRanges };
    this.officeOpeningHoursDraft.set(next);
    this.officeForm.patchValue({ openingHoursJson: JSON.stringify(next) });
  }

  isOpeningRangeInvalid(start: string, end: string): boolean {
    if (!start || !end) return false;
    return end <= start;
  }

  insertOfficeLetterVariable(controlName: OfficeLetterControlName, token: string, elementId: string): void {
    const control = this.officeForm.controls[controlName];
    const currentValue = String(control.value ?? '');
    const element = document.getElementById(elementId) as HTMLInputElement | HTMLTextAreaElement | null;

    if (element && typeof element.selectionStart === 'number' && typeof element.selectionEnd === 'number') {
      const start = element.selectionStart;
      const end = element.selectionEnd;
      const nextValue = `${currentValue.slice(0, start)}${token}${currentValue.slice(end)}`;
      control.setValue(nextValue);

      setTimeout(() => {
        element.focus();
        const nextCaret = start + token.length;
        element.setSelectionRange(nextCaret, nextCaret);
      });
      return;
    }

    const separator = currentValue.length > 0 && !currentValue.endsWith(' ') ? ' ' : '';
    control.setValue(`${currentValue}${separator}${token}`);
  }

  insertPatientLetterVariable(token: string, field: 'title' | 'content', elementId: string): void {
    const index = this.activePatientLetterIndex();
    const current = this.patientLetterTemplates()[index];
    if (!current) return;

    const element = document.getElementById(elementId) as HTMLInputElement | HTMLTextAreaElement | null;
    const currentValue = field === 'title' ? current.title : current.content;

    let nextValue: string;
    if (element && typeof element.selectionStart === 'number' && typeof element.selectionEnd === 'number') {
      const start = element.selectionStart;
      const end = element.selectionEnd;
      nextValue = `${currentValue.slice(0, start)}${token}${currentValue.slice(end)}`;
      this.updatePatientLetterTemplate(index, field, nextValue);
      setTimeout(() => {
        element.focus();
        const nextCaret = start + token.length;
        element.setSelectionRange(nextCaret, nextCaret);
      });
    } else {
      const separator = currentValue.length > 0 && !currentValue.endsWith(' ') ? ' ' : '';
      nextValue = `${currentValue}${separator}${token}`;
      this.updatePatientLetterTemplate(index, field, nextValue);
    }
  }

  updatePatientLetterTemplate(index: number, field: 'title' | 'content', value: string): void {
    const templates = this.patientLetterTemplates().slice();
    if (index < 0 || index >= templates.length) return;
    templates[index] = { ...templates[index], [field]: value };
    this.patientLetterTemplates.set(templates);
  }

  addPatientLetterTemplate(): void {
    const templates = this.patientLetterTemplates().slice();
    templates.push({ title: '', content: '' });
    this.patientLetterTemplates.set(templates);
    this.activePatientLetterIndex.set(templates.length - 1);
  }

  removePatientLetterTemplate(index: number): void {
    const letter = this.patientLetterTemplates()[index];
    if (letter && (letter.title || letter.content)) {
      const confirmation = globalThis.confirm(
        `Supprimer la lettre « ${letter.title || 'sans titre'} »\u00a0?\n\nSon texte sera perdu une fois le cabinet enregistré.`
      );
      if (!confirmation) {
        return;
      }
    }

    const templates = this.patientLetterTemplates().slice();
    templates.splice(index, 1);
    this.patientLetterTemplates.set(templates);
    const newIndex = Math.max(0, Math.min(index, templates.length - 1));
    this.activePatientLetterIndex.set(templates.length > 0 ? newIndex : 0);
  }

  officeOpeningHoursSummary(hours?: OfficeOpeningHours): string {
    const openingHours = this.ensureOfficeOpeningHours(hours);
    const daysWithRanges = this.officeWeekDays.filter((day) => openingHours[day].length > 0);

    if (daysWithRanges.length === 0) {
      return 'Aucun horaire défini';
    }

    return daysWithRanges
      .map((day) => {
        const ranges = openingHours[day]
          .map((range) => `${range.start}-${range.end}`)
          .join(', ');
        return `${this.officeDayLabel(day)}: ${ranges}`;
      })
      .join(' | ');
  }

  /**
   * Photographie de tout ce que la fenêtre du cabinet permet de modifier.
   * Toutes les sources sont listées ici, et seulement ici.
   */
  private buildOfficeFormSnapshot(): string {
    return JSON.stringify({
      form: this.officeForm.getRawValue(),
      openingHours: this.officeOpeningHoursDraft(),
      serviceTypes: this.serviceTypes(),
      paymentMethods: this.paymentMethods(),
      consultationProfiles: this.consultationProfiles(),
      officeUserDelegations: this.officeUserDelegations(),
      patientLetterTemplates: this.patientLetterTemplates(),
      invoiceTemplateLayout: this.invoiceTemplateLayout()
    });
  }

  hasOfficeFormUnsavedChanges(): boolean {
    if (this.officeFormBaseline !== null && this.officeFormBaseline !== this.buildOfficeFormSnapshot()) {
      return true;
    }
    // L'onglet « Agenda » a son propre bouton d'enregistrement.
    return this.localCalendarForm.dirty;
  }

  private buildOfficePayload(): CreateOfficePayload {
    const raw = this.officeForm.getRawValue();
    return {
      name: raw.name.trim(),
      defaultSessionDurationMinutes: Number(raw.defaultSessionDurationMinutes) || 60,
      country: raw.country.trim(),
      devise: raw.devise as 'EUR' | 'USD' | 'CHF' | 'GBP' | 'CAD',
      invoiceNumberFormat: raw.invoiceNumberFormat,
      numberingConfiguration: raw.numberingConfiguration,
      alwaysShowSocialSecurityAndMutuelle: raw.alwaysShowSocialSecurityAndMutuelle,
      hideVatMention: raw.hideVatMention,
      addressLine1: raw.addressLine1.trim(),
      addressLine2: raw.addressLine2.trim(),
      postalCode: raw.postalCode.trim(),
      city: raw.city.trim(),
      phoneMobile: raw.phoneMobile.trim(),
      phoneLandline: raw.phoneLandline.trim(),
      phoneFax: raw.phoneFax.trim(),
      email: raw.email.trim(),
      website: raw.website.trim(),
      vatNumber: raw.vatNumber.trim(),
      logoData: raw.logoData.trim(),
      paymentReminderLetterTemplate: {
        title: String(raw.paymentReminderLetterTitle ?? '').trim(),
        content: String(raw.paymentReminderLetterContent ?? '').trim()
      },
      patientLetterTemplates: this.patientLetterTemplates(),
      openingHours: this.officeOpeningHoursDraft(),
      consultationProfiles: this.toOfficeConsultationProfiles(),
      officeUserDelegations: this.toOfficeUserDelegationsPayload(),
      serviceTypes: this.serviceTypes().map((item, index) => ({
        id: typeof item.id === 'number' && item.id > 0 ? item.id : null,
        label: item.label.trim(),
        amountHt: Number(item.amountHt) || 0,
        vatRate: Number(item.vatRate) || 0,
        displayOrder: index + 1,
        isChild: item.isChild === true
      })),
      paymentMethods: this.paymentMethods().map((item, index) => ({
        id: typeof item.id === 'number' && item.id > 0 ? item.id : null,
        label: item.label.trim(),
        isActive: item.isActive,
        displayOrder: index + 1
      }))
    };
  }

  private createDefaultInvoiceTemplateLayout(): InvoiceTemplateLayout {
    const block = (x: number, y: number, w: number): InvoiceTemplateBlockLayout => ({
      x, y, w, visible: true, fontSize: 10, color: '#000000', borderStyle: 'none'
    });
    return {
      logo: block(4, 4, 24),
      practitioner: block(30, 4, 32),
      patient: block(64, 4, 32),
      invoiceMeta: block(64, 20, 32),
      lineItems: block(4, 32, 92),
      totals: block(56, 74, 40),
      payment: block(4, 74, 50),
      mentions: block(4, 86, 92),
      signature: block(60, 92, 36),
      _global: {
        primaryColor: '#4d92d1',
        fontFamily: 'helvetica',
        showPageNumber: false,
        footerText: ''
      }
    };
  }

  private createDefaultPaymentMethods(): EditablePaymentMethod[] {
    return [
      {
        id: 0,
        systemKey: 'cb',
        isSystem: true,
        label: 'Carte bleu (CB)',
        isActive: true,
        displayOrder: 1,
        tempKey: this.createTempKey('pay')
      },
      {
        id: 0,
        systemKey: 'especes',
        isSystem: true,
        label: 'Espèces',
        isActive: true,
        displayOrder: 2,
        tempKey: this.createTempKey('pay')
      },
      {
        id: 0,
        systemKey: 'cheque',
        isSystem: true,
        label: 'Chèque',
        isActive: true,
        displayOrder: 3,
        tempKey: this.createTempKey('pay')
      }
    ];
  }

  private parseInvoiceTemplateLayout(rawValue: string | undefined | null): InvoiceTemplateLayout {
    const fallback = this.createDefaultInvoiceTemplateLayout();
    if (!rawValue || !String(rawValue).trim()) {
      return fallback;
    }

    try {
      const parsed = JSON.parse(rawValue) as Partial<Record<string, unknown>>;
      const next: InvoiceTemplateLayout = this.createDefaultInvoiceTemplateLayout();

      for (const option of this.invoiceTemplateBlockOptions) {
        const candidate = parsed?.[option.key] as Partial<InvoiceTemplateBlockLayout> | undefined;
        if (!candidate || typeof candidate !== 'object') {
          continue;
        }

        const fallbackBlock = fallback[option.key];
        next[option.key] = {
          x: this.clampInvoiceTemplateValue('x', Number(candidate.x)),
          y: this.clampInvoiceTemplateValue('y', Number(candidate.y)),
          w: this.clampInvoiceTemplateValue('w', Number(candidate.w)),
          visible: candidate.visible !== false,
          fontSize: this.clampInvoiceTemplateValue('fontSize', Number(candidate.fontSize) || fallbackBlock.fontSize),
          color: this.isValidHexColor(candidate.color) ? String(candidate.color) : '#000000',
          borderStyle: (['none', 'line', 'box'] as const).includes(candidate.borderStyle as 'none')
            ? candidate.borderStyle as 'none' | 'line' | 'box'
            : 'none',
          ...(typeof candidate.customLabel === 'string' ? { customLabel: candidate.customLabel.slice(0, 80) } : {}),
          ...(typeof candidate.content === 'string' ? { content: candidate.content.slice(0, 5000) } : {})
        };

        if (next[option.key].x + next[option.key].w > 100) {
          next[option.key].x = Math.max(0, 100 - next[option.key].w);
        }
      }

      const globalCandidate = parsed?.['_global'] as Partial<InvoiceTemplateGlobalSettings> | undefined;
      if (globalCandidate && typeof globalCandidate === 'object') {
        next._global = {
          primaryColor: this.isValidHexColor(globalCandidate.primaryColor) ? String(globalCandidate.primaryColor) : '#4d92d1',
          fontFamily: (['helvetica', 'courier', 'times'] as const).includes(globalCandidate.fontFamily as 'helvetica')
            ? globalCandidate.fontFamily as 'helvetica' | 'courier' | 'times'
            : 'helvetica',
          showPageNumber: Boolean(globalCandidate.showPageNumber),
          footerText: String(globalCandidate.footerText ?? '').slice(0, 200)
        };
      }

      return next;
    } catch {
      return fallback;
    }
  }

  private isValidHexColor(color: unknown): boolean {
    return typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color);
  }

  private stringifyInvoiceTemplateLayout(layout: InvoiceTemplateLayout): string {
    return JSON.stringify(layout);
  }

  private clampInvoiceTemplateValue(field: 'x' | 'y' | 'w' | 'fontSize', value: number): number {
    if (field === 'fontSize') {
      return !Number.isFinite(value) ? 10 : Math.min(14, Math.max(9, Math.round(value)));
    }
    const min = field === 'w' ? 20 : 0;
    const max = field === 'w' ? 96 : 96;
    if (!Number.isFinite(value)) {
      return field === 'w' ? 24 : 0;
    }
    return Math.min(max, Math.max(min, Math.round(value)));
  }

  private setInvoiceTemplateBlockPosition(blockId: InvoiceTemplateBlockId, nextX: number, nextY: number): void {
    const nextLayout: InvoiceTemplateLayout = {
      ...this.invoiceTemplateLayout(),
      [blockId]: {
        ...this.invoiceTemplateLayout()[blockId],
        x: this.clampInvoiceTemplateValue('x', nextX),
        y: this.clampInvoiceTemplateValue('y', nextY)
      }
    };

    const block = nextLayout[blockId];
    if (block.x + block.w > 100) {
      block.x = Math.max(0, 100 - block.w);
    }

    this.invoiceTemplateLayout.set(nextLayout);
    this.officeForm.patchValue({
      invoiceTemplateLayoutJson: this.stringifyInvoiceTemplateLayout(nextLayout)
    });
  }

  private toInvoiceTemplateBlockId(raw: string): InvoiceTemplateBlockId | null {
    const normalized = String(raw ?? '').trim();
    return this.invoiceTemplateBlockOptions.some((item) => item.key === normalized as InvoiceTemplateBlockId)
      ? (normalized as InvoiceTemplateBlockId)
      : null;
  }

  private async loadJsPdf(): Promise<typeof import('jspdf').jsPDF> {
    const module = await import('jspdf');
    return module.jsPDF;
  }

  private buildSampleInvoicePdf(layout: InvoiceTemplateLayout, JsPdf: typeof import('jspdf').jsPDF) {
    const PAGE_W = 210;
    const PAGE_H = 297;
    const pdf = new JsPdf({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    const fontFamily = layout._global.fontFamily;
    const primaryHex = layout._global.primaryColor;
    const pr = parseInt(primaryHex.slice(1, 3), 16);
    const pg = parseInt(primaryHex.slice(3, 5), 16);
    const pb = parseInt(primaryHex.slice(5, 7), 16);

    const blockOrder = this.invoiceTemplateBlockOptions
      .filter((opt) => layout[opt.key].visible)
      .sort((a, b) => layout[a.key].y - layout[b.key].y);

    for (const opt of blockOrder) {
      const block = layout[opt.key];
      const x = (block.x / 100) * PAGE_W;
      const y = (block.y / 100) * PAGE_H;
      const w = (block.w / 100) * PAGE_W;
      const cr = parseInt(block.color.slice(1, 3), 16);
      const cg = parseInt(block.color.slice(3, 5), 16);
      const cb = parseInt(block.color.slice(5, 7), 16);

      pdf.setFont(fontFamily, 'normal');
      pdf.setFontSize(block.fontSize);
      pdf.setTextColor(cr, cg, cb);

      if (block.borderStyle === 'line') {
        pdf.setDrawColor(pr, pg, pb);
        pdf.line(x, y - 1, x + w, y - 1);
      } else if (block.borderStyle === 'box') {
        pdf.setDrawColor(pr, pg, pb);
        pdf.rect(x, y - 1, w, block.fontSize * 0.5 + 3);
      }

      if (block.customLabel) {
        pdf.setFont(fontFamily, 'bold');
        pdf.setFontSize(block.fontSize - 1);
        pdf.text(block.customLabel, x, y);
        pdf.setFont(fontFamily, 'normal');
        pdf.setFontSize(block.fontSize);
      }

      const contentText = block.content
        || this.invoiceTemplateBlockSampleContent(opt.key);
      const lines = pdf.splitTextToSize(contentText, w) as string[];
      const textY = block.customLabel ? y + block.fontSize * 0.4 : y;
      pdf.text(lines, x, textY);
    }

    if (layout._global.footerText) {
      const footerY = PAGE_H - 8;
      pdf.setFont(fontFamily, 'normal');
      pdf.setFontSize(8);
      pdf.setTextColor(120, 120, 120);
      const footerLines = pdf.splitTextToSize(layout._global.footerText, PAGE_W - 28) as string[];
      pdf.text(footerLines, 14, footerY);
    }

    if (layout._global.showPageNumber) {
      pdf.setFont(fontFamily, 'normal');
      pdf.setFontSize(8);
      pdf.setTextColor(120, 120, 120);
      pdf.text('Page 1 / 1', PAGE_W - 25, PAGE_H - 5);
    }

    return pdf;
  }

  private toEditableConsultationProfiles(profiles: OfficeConsultationProfile[] | undefined): EditableConsultationProfile[] {
    if (!Array.isArray(profiles)) {
      return [];
    }

    // Les prestations du cabinet sont chargées avant ses profils : le libellé enregistré
    // est converti en tempKey de la ligne correspondante.
    const serviceTypes = this.serviceTypes();
    return profiles.map((profile, profileIndex) => ({
      tempKey: this.createTempKey('profile'),
      id: String(profile?.id ?? '').trim() || this.createTempKey('profile-id'),
      name: String(profile?.name ?? '').trim() || `Profil ${profileIndex + 1}`,
      serviceTempKey: serviceTypes.find((item) => item.label.trim() === String(profile?.serviceLabel ?? '').trim() && item.label.trim())?.tempKey ?? '',
      reasons: Array.isArray(profile?.reasons)
        ? profile.reasons.map((reason, reasonIndex) => ({
          tempKey: this.createTempKey('reason'),
          label: String(reason ?? '').trim() || `Motif ${reasonIndex + 1}`
        }))
        : []
    }));
  }

  private toOfficeConsultationProfiles(): OfficeConsultationProfile[] {
    const serviceTypes = this.serviceTypes();
    return this.consultationProfiles()
      .map((profile, profileIndex) => ({
        id: profile.id,
        name: profile.name.trim() || `Profil ${profileIndex + 1}`,
        // Prestation supprimée entre-temps : le lien retombe à « aucune ».
        serviceLabel: serviceTypes.find((item) => item.tempKey === profile.serviceTempKey)?.label.trim() ?? '',
        reasons: profile.reasons
          .map((reason) => reason.label.trim())
          .filter((reason) => reason.length > 0),
        displayOrder: profileIndex + 1
      }))
      .filter((profile) => profile.name.length > 0);
  }

  private toEditableOfficeUserDelegations(
    delegations: Array<{ userId: number; profileId: string }> | undefined
  ): EditableOfficeUserDelegation[] {
    if (!Array.isArray(delegations)) {
      return [];
    }

    const editableDelegations: EditableOfficeUserDelegation[] = [];
    for (const delegation of delegations) {
      const userId = Number(delegation?.userId);
      const profileId = String(delegation?.profileId ?? '').trim();
      if (!Number.isInteger(userId) || userId <= 0 || !profileId) {
        continue;
      }

      editableDelegations.push({
        tempKey: this.createTempKey('delegation'),
        userId,
        profileId
      });
    }

    return editableDelegations;
  }

  private toOfficeUserDelegationsPayload(): Array<{ userId: number; profileId: string }> {
    const seenUsers = new Set<number>();

    return this.officeUserDelegations()
      .map((item) => {
        const userId = Number(item.userId);
        const profileId = String(item.profileId ?? '').trim();
        if (!Number.isInteger(userId) || userId <= 0 || !profileId) {
          return null;
        }

        if (seenUsers.has(userId)) {
          return null;
        }

        seenUsers.add(userId);
        return { userId, profileId };
      })
      .filter((item): item is { userId: number; profileId: string } => item !== null);
  }

  private createDefaultOfficeOpeningHours(): OfficeOpeningHours {
    return {
      monday: [],
      tuesday: [],
      wednesday: [],
      thursday: [],
      friday: [],
      saturday: [],
      sunday: []
    };
  }

  private ensureOfficeOpeningHours(openingHours?: OfficeOpeningHours): OfficeOpeningHours {
    const defaults = this.createDefaultOfficeOpeningHours();

    if (!openingHours) {
      return defaults;
    }

    for (const day of this.officeWeekDays) {
      const ranges = openingHours[day];
      defaults[day] = Array.isArray(ranges)
        ? ranges
          .map((range) => ({
            start: typeof range?.start === 'string' ? range.start : '09:00',
            end: typeof range?.end === 'string' ? range.end : '12:00'
          }))
          .filter((range) => range.start && range.end)
        : [];
    }

    return defaults;
  }

  onWebosteoOfficeChange(value: string): void {
    const id = Number(value);
    this.webosteoTargetOfficeId.set(Number.isInteger(id) && id > 0 ? id : null);
    this.webosteoImportResult.set(null);
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    void this.loadReconciliation();
  }

  /** Ce qui reste à rapprocher après une reprise WebOsteo, pour le cabinet choisi. */
  async loadReconciliation(): Promise<void> {
    const officeId = this.webosteoTargetOfficeId();
    this.reconciliationError.set('');
    if (!officeId) {
      this.reconciliation.set(null);
      return;
    }
    try {
      const data = await this.api.getWebosteoReconciliation(officeId);
      if (this.webosteoTargetOfficeId() === officeId) this.reconciliation.set(data);
    } catch {
      this.reconciliation.set(null);
      this.reconciliationError.set('Impossible de charger les éléments à rapprocher.');
    }
  }

  openReconciliation(): void {
    this.reconciliationMessage.set('');
    this.isReconciliationOpen.set(true);
  }

  async onReconciliationClosed(result: WebosteoReconciliationResult | null): Promise<void> {
    this.isReconciliationOpen.set(false);
    if (!result) return;
    this.reconciliationMessage.set(
      `${result.named} nom(s) de famille enregistré(s), ${result.consultations} séance(s), ${result.appointments} rendez-vous, `
      + `${result.invoices} facture(s) et ${result.documents} document(s) rattachés.`
    );
    await this.loadReconciliation();
  }

  openWebosteoImportConfirm(): void {
    const officeId = this.webosteoTargetOfficeId();
    if (!officeId) {
      this.dataManagementError.set('Sélectionnez un cabinet cible pour l\'import.');
      return;
    }
    if (!this.selectedWebosteoFileBase64()) {
      this.dataManagementError.set('Choisissez d\'abord la sauvegarde WebOsteo à importer (.bck ou .data).');
      return;
    }
    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    // Compléter n'efface rien : pas de confirmation de remplacement.
    if (this.webosteoImportMode() === 'complete') {
      void this.runWebosteoImport();
      return;
    }
    this.webosteoImportConfirmOpen.set(true);
  }

  closeWebosteoImportConfirm(): void {
    this.webosteoImportConfirmOpen.set(false);
  }

  async onWebosteoFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.item(0) ?? null;

    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.webosteoImportResult.set(null);

    if (!file) {
      this.selectedWebosteoFileName.set('');
      this.selectedWebosteoFileBase64.set('');
      return;
    }

    const ext = file.name.toLowerCase();
    if (!(ext.endsWith('.bck') || ext.endsWith('.data') || ext.endsWith('.sqlite') || ext.endsWith('.db'))) {
      this.dataManagementError.set('Format invalide. Utilisez un fichier .bck (archive WebOsteo) ou .data/.sqlite.');
      this.selectedWebosteoFileName.set('');
      this.selectedWebosteoFileBase64.set('');
      if (input) input.value = '';
      return;
    }

    const MAX_WEBOSTEO_FILE_BYTES = 150 * 1024 * 1024;
    if (file.size > MAX_WEBOSTEO_FILE_BYTES) {
      this.dataManagementError.set(`Fichier trop volumineux (${(file.size / 1024 / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 })}\u00a0Mo). La taille maximale est de 150\u00a0Mo.`);
      this.selectedWebosteoFileName.set('');
      this.selectedWebosteoFileBase64.set('');
      if (input) input.value = '';
      return;
    }

    this.selectedWebosteoFileName.set(file.name);

    try {
      const contentBase64 = await this.readFileAsBase64(file);
      this.selectedWebosteoFileBase64.set(contentBase64);
      this.dataManagementSuccess.set('Fichier WebOsteo prêt pour import.');
    } catch {
      this.selectedWebosteoFileBase64.set('');
      this.dataManagementError.set('Impossible de lire le fichier sélectionné.');
    }
  }

  async onWebosteoListingSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.item(0) ?? null;

    this.dataManagementError.set('');

    if (!file) {
      this.selectedListingFileName.set('');
      this.selectedListingFileBase64.set('');
      return;
    }

    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      this.dataManagementError.set('L\'export « liste patients » doit être un fichier Excel (.xlsx).');
      this.selectedListingFileName.set('');
      this.selectedListingFileBase64.set('');
      if (input) input.value = '';
      return;
    }

    const MAX_LISTING_BYTES = 50 * 1024 * 1024;
    if (file.size > MAX_LISTING_BYTES) {
      this.dataManagementError.set(`Export trop volumineux (${(file.size / 1024 / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 })}\u00a0Mo). La taille maximale est de 50\u00a0Mo.`);
      this.selectedListingFileName.set('');
      this.selectedListingFileBase64.set('');
      if (input) input.value = '';
      return;
    }

    this.selectedListingFileName.set(file.name);
    try {
      this.selectedListingFileBase64.set(await this.readFileAsBase64(file));
    } catch {
      this.selectedListingFileBase64.set('');
      this.selectedListingFileName.set('');
      this.dataManagementError.set('Impossible de lire l\'export « liste patients ».');
    }
  }

  /**
   * Fiche d'information RGPD du cabinet ouvert, avec les coordonnées saisies (même non
   * enregistrées). « print » l'ouvre dans un onglet qui lance l'impression, sinon téléchargement.
   */
  async generatePrivacyNotice(mode: 'print' | 'download'): Promise<void> {
    if (this.isBuildingPrivacyNotice()) return;
    // Onglet ouvert avant toute attente, sinon le navigateur le bloque comme une fenêtre surgissante.
    const printWindow = mode === 'print' ? window.open('about:blank', '_blank') : null;
    this.isBuildingPrivacyNotice.set(true);
    this.privacyNoticeError.set('');
    try {
      const saved = this.offices().find((office) => office.id === this.editingOfficeId()) ?? null;
      const office = { ...saved, ...this.officeForm.getRawValue() } as Office;
      const profile = await this.api.getMyUserProfile().catch(() => null);
      const config = this.config.config();
      const blob = this.pdfBuilder.buildOfficePrivacyNoticePdfBlob(office, profile, {
        years: config?.patient_retention_years ?? 10,
        minorUntilAge: config?.patient_retention_minor_until_age ?? 28
      }, { autoPrint: mode === 'print' });
      const url = URL.createObjectURL(blob);
      if (mode === 'print') {
        if (printWindow) printWindow.location.href = url;
        else window.open(url, '_blank');
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'fiche_rgpd_cabinet.pdf';
        link.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      if (printWindow && !printWindow.closed) printWindow.close();
      this.privacyNoticeError.set('La fiche RGPD n\'a pas pu être générée. Réessayez.');
    } finally {
      this.isBuildingPrivacyNotice.set(false);
    }
  }

  async runWebosteoImport(): Promise<void> {
    this.webosteoImportConfirmOpen.set(false);

    const officeId = this.webosteoTargetOfficeId();
    if (!officeId) {
      this.dataManagementError.set('Sélectionnez un cabinet cible pour l\'import.');
      return;
    }

    const fileName = this.selectedWebosteoFileName();
    const contentBase64 = this.selectedWebosteoFileBase64();
    if (!fileName || !contentBase64) {
      this.dataManagementError.set('Choisissez d\'abord la sauvegarde WebOsteo à importer (.bck ou .data).');
      return;
    }

    if (this.isImportingWebosteo()) {
      return;
    }

    this.dataManagementError.set('');
    this.dataManagementSuccess.set('');
    this.webosteoImportResult.set(null);
    this.isImportingWebosteo.set(true);

    try {
      const listingBase64 = this.selectedListingFileBase64() || undefined;
      const listingFileName = listingBase64 ? this.selectedListingFileName() : undefined;
      // La modale de confirmation vient de s'afficher et l'utilisateur a validé :
      // on confirme le remplacement, sinon le serveur refuse un cabinet peuplé (409).
      const mode = this.webosteoImportMode();
      const result = await this.api.importWebosteoData({ officeId, fileName, contentBase64, listingBase64, listingFileName, mode, confirmReplace: mode === 'replace' });
      this.webosteoImportResult.set(result);
      void this.loadReconciliation();
      const listingNote = result.listing
        ? ` Identité en clair posée sur ${result.listing.matched}/${result.listing.total} fiche(s) via l'export.`
        : '';
      this.dataManagementSuccess.set(
        `${mode === 'complete' ? `Complément WebOsteo terminé: ${result.updatedPatients} fiche(s) complétée(s), ` : 'Import WebOsteo terminé: '}${result.importedPatients} patient(s), ${result.importedConsultations} consultation(s), ${result.importedAppointments} rendez-vous, ${result.importedInvoices} facture(s), ${result.importedContacts} contact(s), ${result.importedDeposits} remise(s), ${result.importedExpenses} dépense(s), ${result.importedSettings} paramètre(s) du cabinet, ${result.updatedRelatedPeople} lien(s) de parenté.${listingNote}`
      );
    } catch (error) {
      if (error instanceof HttpErrorResponse) {
        const apiMessage = (error.error?.message ?? '').trim();
        this.dataManagementError.set(apiMessage || 'Echec de l\'import WebOsteo. Vérifiez le fichier sélectionné.');
      } else {
        this.dataManagementError.set('Echec de l\'import WebOsteo. Vérifiez le fichier sélectionné.');
      }
    } finally {
      this.isImportingWebosteo.set(false);
    }
  }

  objectEntries(obj: Record<string, string>): [string, string][] {
    return Object.entries(obj);
  }
}