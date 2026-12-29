import { ChangeDetectionStrategy, Component, ElementRef, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ConfigService } from '../../core/config.service';
import { SetupService } from '../../core/setup.service';
import { webosteoUploadSizeError } from '../../core/webosteo-upload-size';
import {
  BackupRestoreTempPassword,
  CreateSetupOfficePayload,
  OfficeConsultationProfile,
  OfficeOpeningHours,
  OfficeWeekDay,
  PaymentMethodSetting,
  ServiceTypeSetting
} from '../../core/api.types';

type OfficeCreateStep = 1 | 2 | 3 | 4 | 5 | 6;
type SetupFlowMode = 'code' | 'welcome' | 'create' | 'restore' | 'webosteo-done';

type EditableServiceType = ServiceTypeSetting & { tempKey: string };
type EditablePaymentMethod = PaymentMethodSetting & { tempKey: string };
type EditableConsultationReason = { tempKey: string; label: string };
type EditableConsultationProfile = {
  tempKey: string;
  id: string;
  name: string;
  reasons: EditableConsultationReason[];
};

const DEFAULT_PAYMENT_REMINDER_LETTER_TITLE = 'Relance de règlement';
const DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT = `{$CIVILITE},

Suite à la consultation ostéopathique du {$DATECONSULTATION}, il apparaît que la somme de {$MONTANTCONSULTATION} {$DEVISE} n'a pas été réglée à ce jour. Si ceci n'est pas une erreur de ma part, je vous prie de bien vouloir régulariser cette situation par retour de courrier.

Je vous remercie par avance, et vous prie d'agréer mes sincères salutations.`;

@Component({
  selector: 'app-installation-page',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './installation.page.html',
  styleUrl: './installation.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class InstallationPage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly config = inject(ConfigService);
  private readonly router = inject(Router);
  private readonly setupService = inject(SetupService);
  private readonly fb = inject(FormBuilder);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  private readonly adminPasswordPattern = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9])\S{12,256}$/;

  readonly officeForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    adminPassword: ['', [Validators.required, Validators.minLength(12), Validators.maxLength(256)]],
    adminPasswordConfirmation: ['', [Validators.required, Validators.maxLength(256)]],
    defaultSessionDurationMinutes: [60, [Validators.required, Validators.min(15), Validators.max(90)]],
    country: ['France', [Validators.required, Validators.maxLength(80)]],
    devise: ['EUR' as 'EUR' | 'USD' | 'CHF' | 'GBP' | 'CAD', [Validators.required]],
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
    addressLine1: ['', [Validators.maxLength(200)]],
    addressLine2: ['', [Validators.maxLength(200)]],
    postalCode: ['', [Validators.maxLength(20)]],
    city: ['', [Validators.maxLength(100)]],
    phoneMobile: ['', [Validators.maxLength(30)]],
    phoneLandline: ['', [Validators.maxLength(30)]],
    phoneFax: ['', [Validators.maxLength(30)]],
    email: ['', [Validators.email, Validators.maxLength(200)]],
    website: ['', [Validators.maxLength(200)]],
    logoData: [''],
    openingHoursJson: [''],
    encryptionKey: ['', [Validators.maxLength(64)]]
  });

  readonly flowMode = signal<SetupFlowMode>('code');
  /** Code d'installation affiché par le serveur : demandé d'abord, puis joint à chaque demande de l'assistant. */
  readonly setupCode = signal('');
  readonly isCheckingCode = signal(false);
  readonly step = signal<OfficeCreateStep>(1);
  /** Installation depuis une sauvegarde WebOsteo : seule l'étape 1 est demandée, le reste vient de la sauvegarde. */
  readonly fromWebOsteo = signal(false);
  private webosteoBackup: File | null = null;
  private webosteoListing: File | null = null;
  /** Cabinet déjà créé par un premier essai : un nouvel essai ne refait que la reprise. */
  private webosteoOfficeId: number | null = null;
  readonly isCreating = signal(false);
  readonly isInstallingDemo = signal(false);
  /** Restauration au premier démarrage : fichier choisi, phrase de passe, résultat (mots de passe temporaires). */
  readonly restoreFile = signal<File | null>(null);
  readonly restorePassphrase = signal('');
  readonly isRestoring = signal(false);
  readonly restoreDragOver = signal(false);
  readonly restoreTempPasswords = signal<BackupRestoreTempPassword[]>([]);
  /** Comptes repris de WebOsteo et leur mot de passe temporaire, affichés une seule fois. */
  readonly webosteoTempPasswords = signal<Array<{ username: string; tempPassword: string }>>([]);
  private webosteoNextUrl = '/';
  readonly restoreDone = signal(false);
  readonly error = signal('');
  readonly encryptionKeyCopied = signal(false);
  /** Vrai apres une tentative de passage a l'etape suivante avec un libelle vide (etape 3). */
  readonly showLabelErrors = signal(false);
  /** Annonce lue par les lecteurs d'ecran apres un deplacement de motif au clavier. */
  readonly reorderAnnouncement = signal('');

  readonly hasEncryptionKey = this.setupService.hasEncryptionKey;

  readonly serviceTypes = signal<EditableServiceType[]>([]);
  readonly paymentMethods = signal<EditablePaymentMethod[]>(this.createDefaultPaymentMethods());
  readonly consultationProfiles = signal<EditableConsultationProfile[]>([]);
  readonly officeOpeningHoursDraft = signal<OfficeOpeningHours>(this.createDefaultOfficeOpeningHours());

  readonly countryOptions = ['France', 'Belgique', 'Suisse', 'Luxembourg', 'Canada'];
  readonly generalDeviseOptions = ['EUR', 'USD', 'CHF', 'GBP', 'CAD'];
  readonly invoiceNumberFormatOptions: Array<{ value: CreateSetupOfficePayload['invoiceNumberFormat']; label: string }> = [
    { value: 'AAAA-XXXXXX', label: 'Compteur continu annuel (AAAA-XXXXXX)' },
    { value: 'AAAAMM-XXXXXX', label: 'Compteur continu mensuel (AAAAMM-XXXXXX)' },
    { value: 'AAAAMMJJ-XXXXXX', label: 'Compteur continu journalier (AAAAMMJJ-XXXXXX)' },
    { value: 'AAAAMM-XXXX : RAZ mensuelle (déconseillé)', label: 'Remise à zéro mensuelle (AAAAMM-XXXX)' },
    { value: 'AAAA-XXXX : RAZ annuel', label: 'Remise à zéro annuelle (AAAA-XXXX)' }
  ];
  readonly numberingConfigurationOptions = [
    'Numérotation globale au cabinet',
    'Numérotation par praticien'
  ] as const;
  readonly officeWeekDays: OfficeWeekDay[] = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

  async submitSetupCode(): Promise<void> {
    if (this.isCheckingCode()) {
      return;
    }
    const code = this.setupCode().trim();
    if (!/^[\x20-\x7e]+$/.test(code)) {
      this.error.set('Saisissez le code d\'installation affiché par le serveur.');
      return;
    }
    this.isCheckingCode.set(true);
    this.error.set('');
    try {
      await this.api.checkSetupCode(code);
      this.setupCode.set(code);
      this.flowMode.set('welcome');
      this.focusStepHeading();
    } catch (err) {
      this.error.set(this.serverErrorMessage(err, 'Le code n\'a pas pu être vérifié. Le serveur est-il démarré ?'));
    } finally {
      this.isCheckingCode.set(false);
    }
  }

  startNewInstallation(): void {
    this.error.set('');
    if (!this.hasEncryptionKey()) {
      this.generateEncryptionKey();
    }
    this.flowMode.set('create');
    this.step.set(1);
    this.fromWebOsteo.set(false);
  }

  startWebOsteoInstallation(): void {
    this.startNewInstallation();
    this.fromWebOsteo.set(true);
  }

  onWebosteoFileSelected(event: Event, kind: 'backup' | 'listing'): void {
    const file = (event.target as HTMLInputElement).files?.item(0) ?? null;
    if (kind === 'backup') {
      this.webosteoBackup = file;
    } else {
      this.webosteoListing = file;
    }
  }

  async installFromWebOsteo(): Promise<void> {
    if (!this.isStepValid(1)) {
      this.markStepTouched(1);
      return;
    }
    const backup = this.webosteoBackup;
    if (!backup) {
      this.error.set('Choisissez la sauvegarde WebOsteo à reprendre (fichier .bck).');
      return;
    }
    const sizeError = webosteoUploadSizeError({ backup, listing: this.webosteoListing }, this.config.config()?.large_body_limit_bytes);
    if (sizeError) {
      this.error.set(sizeError);
      return;
    }

    this.isCreating.set(true);
    this.error.set('');
    try {
      this.webosteoOfficeId ??= await this.api.createSetupOffice(this.buildPayload(), this.setupCode());
      this.setupService.markComplete();
      // La reprise passe par l'import existant, qui exige un compte connecté.
      if ((await this.auth.login('admin', this.officeForm.controls.adminPassword.value.trim(), false)) !== 'success') {
        throw new Error('la connexion au compte admin a échoué.');
      }
      const listing = this.webosteoListing;
      const result = await this.api.importWebosteoData({
        officeId: this.webosteoOfficeId,
        contentBase64: await this.readFileAsBase64(backup),
        fileName: backup.name,
        ...(listing ? { listingBase64: await this.readFileAsBase64(listing), listingFileName: listing.name } : {})
      });
      // Des noms de famille n'ont pas pu être déchiffrés : direction l'écran où les saisir.
      const nextUrl = result.undecipheredPatients || result.orphanGroups ? '/parametres?section=data-management&onglet=import' : '/';
      const passwords = Object.entries(result.tempPasswords ?? {}).map(([username, tempPassword]) => ({ username, tempPassword }));
      if (passwords.length > 0) {
        // Comme après une restauration : les mots de passe temporaires sont montrés avant de partir.
        this.webosteoTempPasswords.set(passwords);
        this.webosteoNextUrl = nextUrl;
        this.flowMode.set('webosteo-done');
        return;
      }
      await this.router.navigateByUrl(nextUrl);
    } catch (err) {
      this.error.set(this.webosteoOfficeId === null
        ? this.serverErrorMessage(err, 'Erreur lors de la création du cabinet')
        : `Le cabinet est créé, mais la reprise a échoué : ${this.serverErrorMessage(err, err instanceof Error ? err.message : 'erreur inconnue.')} `
          + 'Réessayez ici avec un autre fichier, ou connectez-vous avec le compte admin pour la relancer depuis les réglages.');
    } finally {
      this.isCreating.set(false);
    }
  }

  private readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(new Error('le fichier est illisible.'));
      reader.readAsDataURL(file);
    });
  }

  backToWelcome(): void {
    this.error.set('');
    this.flowMode.set('welcome');
  }

  startRestore(): void {
    this.error.set('');
    this.flowMode.set('restore');
  }

  /** Sauvegarde chiffrée : la phrase de passe choisie à sa création est demandée. */
  restoreNeedsPassphrase(): boolean {
    return this.restoreFile()?.name.toLowerCase().endsWith('.osteobackup') ?? false;
  }

  onRestoreFileSelected(event: Event): void {
    this.setRestoreFile((event.target as HTMLInputElement).files?.item(0) ?? null);
  }

  onRestoreDragOver(event: DragEvent): void {
    event.preventDefault();
    this.restoreDragOver.set(true);
  }

  onRestoreDrop(event: DragEvent): void {
    event.preventDefault();
    this.restoreDragOver.set(false);
    this.setRestoreFile(event.dataTransfer?.files?.item(0) ?? null);
  }

  private setRestoreFile(file: File | null): void {
    this.error.set('');
    if (file && !/\.(osteobackup|zip)$/i.test(file.name)) {
      this.restoreFile.set(null);
      this.error.set('Choisissez une sauvegarde OsteoSoft : un fichier .osteobackup ou .zip.');
      return;
    }
    this.restoreFile.set(file);
  }

  async restoreFromBackup(): Promise<void> {
    const file = this.restoreFile();
    if (!file) {
      this.error.set('Choisissez d\'abord le fichier de sauvegarde à restaurer.');
      return;
    }
    const passphrase = this.restoreNeedsPassphrase() ? this.restorePassphrase() : '';
    if (this.restoreNeedsPassphrase() && passphrase.length < 12) {
      this.error.set('Saisissez la phrase de passe de cette sauvegarde (au moins 12 caractères).');
      return;
    }
    this.isRestoring.set(true);
    this.error.set('');
    try {
      const result = await this.api.restoreSetupBackup(await this.readFileAsBase64(file), passphrase, this.setupCode());
      this.restorePassphrase.set('');
      this.restoreTempPasswords.set(result.tempPasswords ?? []);
      this.restoreDone.set(true);
      this.setupService.markComplete();
    } catch (err) {
      this.error.set(this.serverErrorMessage(err, 'La restauration a échoué. Vérifiez le fichier et la phrase de passe.'));
    } finally {
      this.isRestoring.set(false);
    }
  }

  async continueAfterWebOsteo(): Promise<void> {
    this.webosteoTempPasswords.set([]);
    await this.router.navigateByUrl(this.webosteoNextUrl);
  }

  async goToLogin(): Promise<void> {
    this.restoreTempPasswords.set([]);
    await this.router.navigateByUrl('/login');
  }

  async installDemoInstance(): Promise<void> {
    this.error.set('');
    this.isInstallingDemo.set(true);

    try {
      await this.api.createSetupDemoInstance(this.setupCode());
      this.setupService.markComplete();
      await this.router.navigateByUrl('/login');
    } catch (err) {
      this.error.set(this.serverErrorMessage(err, 'Erreur lors de l\'installation de la demonstration'));
    } finally {
      this.isInstallingDemo.set(false);
    }
  }

  /**
   * Message d'erreur le plus parlant : on privilegie le message renvoye par le
   * serveur (ex. "Configuration initiale autorisee uniquement en local...")
   * plutot qu'un libelle generique, pour rendre les echecs auto-explicatifs.
   */
  private serverErrorMessage(err: unknown, fallback: string): string {
    if (err instanceof HttpErrorResponse) {
      const serverMessage = String(err.error?.message ?? '').trim();
      if (serverMessage) {
        return serverMessage;
      }
    }
    return fallback;
  }

  previousStep(): void {
    const current = this.step();
    if (current <= 1) {
      return;
    }
    this.step.set((current - 1) as OfficeCreateStep);
    this.focusStepHeading();
  }

  nextStep(): void {
    const current = this.step();
    if (!this.isStepValid(current)) {
      this.markStepTouched(current);
      this.focusFirstInvalidField(current);
      return;
    }
    if (current >= 6) {
      return;
    }
    this.error.set('');
    this.showLabelErrors.set(false);
    this.step.set((current + 1) as OfficeCreateStep);
    this.focusStepHeading();
  }

  /** Touche Entree ou bouton principal : etape suivante, puis creation a la derniere etape. */
  submitWizard(): void {
    if (this.fromWebOsteo()) {
      if (!this.isCreating()) {
        void this.installFromWebOsteo();
      }
      return;
    }
    if (this.step() < 6) {
      this.nextStep();
      return;
    }
    if (this.isCreating()) {
      return;
    }
    void this.createOffice();
  }

  stepLabel(): string {
    const labels: Record<OfficeCreateStep, string> = {
      1: 'Identité',
      2: 'Coordonnées',
      3: 'Facturation',
      4: 'Agenda',
      5: 'Référentiels',
      6: 'Validation'
    };
    return labels[this.step()];
  }

  adminPasswordIsStrong(): boolean {
    return this.isAdminPasswordStrong(this.officeForm.controls.adminPassword.value);
  }

  /** Place le focus sur le titre de la nouvelle etape (clavier et lecteurs d'ecran). */
  private focusStepHeading(): void {
    setTimeout(() => {
      this.host.nativeElement.querySelector<HTMLElement>('h2[tabindex="-1"]')?.focus();
    });
  }

  /** Apres un passage d'etape refuse, amene le focus sur le premier champ a corriger. */
  private focusFirstInvalidField(step: OfficeCreateStep): void {
    let selector = '';
    if (step === 1) {
      const raw = this.officeForm.getRawValue();
      if (raw.name.trim().length === 0) {
        selector = '#setup-name';
      } else if (!this.isAdminPasswordStrong(raw.adminPassword)) {
        selector = '#setup-admin-password';
      } else if (raw.adminPassword.trim() !== raw.adminPasswordConfirmation.trim()) {
        selector = '#setup-admin-password-confirmation';
      } else if (!this.hasEncryptionKey() && !this.isValidEncryptionKey(raw.encryptionKey)) {
        selector = '#setup-encryption-key';
      }
    } else if (step === 3) {
      const emptyLabel = [...this.serviceTypes(), ...this.paymentMethods()].find((item) => !item.label.trim());
      if (emptyLabel) {
        selector = `[data-setup-label="${emptyLabel.tempKey}"]`;
      }
    }
    if (!selector) {
      return;
    }
    setTimeout(() => {
      const field = this.host.nativeElement.querySelector<HTMLElement>(selector);
      // Le champ peut se trouver dans un volet replie de l'accordeon : on l'ouvre d'abord.
      const pane = field?.closest('.accordion-collapse');
      if (pane && !pane.classList.contains('show')) {
        pane.classList.add('show');
        const toggle = this.host.nativeElement.querySelector<HTMLElement>(`[data-bs-target="#${pane.id}"]`);
        toggle?.classList.remove('collapsed');
        toggle?.setAttribute('aria-expanded', 'true');
      }
      field?.focus();
    });
  }

  isStepValid(step: OfficeCreateStep): boolean {
    if (step === 1) {
      const raw = this.officeForm.getRawValue();
      const isEncryptionKeyValid = this.hasEncryptionKey() || this.isValidEncryptionKey(raw.encryptionKey);
      return (
        raw.name.trim().length > 0
        && Number(raw.defaultSessionDurationMinutes) > 0
        && this.isAdminPasswordStrong(raw.adminPassword)
        && raw.adminPassword.trim() === raw.adminPasswordConfirmation.trim()
        && isEncryptionKeyValid
      );
    }
    if (step === 3) {
      const hasInvalidServiceType = this.serviceTypes().some((item) => !item.label.trim());
      const hasInvalidPaymentMethod = this.paymentMethods().some((item) => !item.label.trim());
      return !hasInvalidServiceType && !hasInvalidPaymentMethod;
    }
    return true;
  }

  markStepTouched(step: OfficeCreateStep): void {
    if (step === 1) {
      this.officeForm.controls.name.markAsTouched();
      this.officeForm.controls.adminPassword.markAsTouched();
      this.officeForm.controls.adminPasswordConfirmation.markAsTouched();
      this.officeForm.controls.defaultSessionDurationMinutes.markAsTouched();
      this.officeForm.controls.encryptionKey.markAsTouched();
      if (!this.hasEncryptionKey() && !this.isValidEncryptionKey(this.officeForm.controls.encryptionKey.value)) {
        this.error.set('Renseignez un mot de passe admin robuste, confirmez-le, et générez une clé de chiffrement.');
      } else {
        this.error.set('Renseignez un mot de passe admin robuste et confirmez-le.');
      }
    }
    if (step === 3) {
      this.showLabelErrors.set(true);
      this.error.set('Les libellés des prestations et moyens de paiement sont obligatoires.');
    }
  }

  adminPasswordHasLowercase(): boolean {
    return /[a-z]/.test(this.officeForm.controls.adminPassword.value);
  }

  adminPasswordHasUppercase(): boolean {
    return /[A-Z]/.test(this.officeForm.controls.adminPassword.value);
  }

  adminPasswordHasDigit(): boolean {
    return /\d/.test(this.officeForm.controls.adminPassword.value);
  }

  adminPasswordHasSpecialCharacter(): boolean {
    return /[^A-Za-z0-9]/.test(this.officeForm.controls.adminPassword.value);
  }

  adminPasswordHasMinLength(): boolean {
    return this.officeForm.controls.adminPassword.value.length >= 12;
  }

  adminPasswordMatchesConfirmation(): boolean {
    return this.officeForm.controls.adminPassword.value === this.officeForm.controls.adminPasswordConfirmation.value;
  }

  generateEncryptionKey(): void {
    const bytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(bytes);
    const base64 = btoa(String.fromCharCode(...bytes));
    this.officeForm.patchValue({ encryptionKey: base64 });
    this.encryptionKeyCopied.set(false);
  }

  async copyEncryptionKey(): Promise<void> {
    const key = this.officeForm.controls.encryptionKey.value;
    if (!key) {
      return;
    }
    try {
      await navigator.clipboard.writeText(key);
      this.encryptionKeyCopied.set(true);
      setTimeout(() => this.encryptionKeyCopied.set(false), 2000);
    } catch {
      // Clipboard access may be denied in some environments
    }
  }

  encryptionKeyIsValid(): boolean {
    return this.isValidEncryptionKey(this.officeForm.controls.encryptionKey.value);
  }

  onOfficeLogoSelected(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.item(0) ?? null;
    if (!file) {
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      this.error.set('Le logo ne doit pas dépasser 2\u00a0Mo.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      this.officeForm.patchValue({ logoData: reader.result as string });
    };
    reader.readAsDataURL(file);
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

  removeServiceType(tempKey: string): void {
    this.serviceTypes.update((items) => items.filter((item) => item.tempKey !== tempKey));
  }

  updateServiceTypeLabel(tempKey: string, value: string): void {
    this.serviceTypes.update((items) =>
      items.map((item) => (item.tempKey === tempKey ? { ...item, label: value } : item))
    );
  }

  updateServiceTypeAmount(tempKey: string, value: string): void {
    const parsed = Number(value);
    this.serviceTypes.update((items) =>
      items.map((item) => (item.tempKey === tempKey ? { ...item, amountHt: Number.isFinite(parsed) ? parsed : 0 } : item))
    );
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

  removePaymentMethod(tempKey: string): void {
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
    const nextRanges = [...(draft[day] ?? []), { start: '09:00', end: '12:00' }];
    this.officeOpeningHoursDraft.set({ ...draft, [day]: nextRanges });
  }

  removeOfficeOpeningRange(day: OfficeWeekDay, index: number): void {
    const draft = this.officeOpeningHoursDraft();
    const dayRanges = draft[day] ?? [];
    if (index < 0 || index >= dayRanges.length) {
      return;
    }
    this.officeOpeningHoursDraft.set({ ...draft, [day]: dayRanges.filter((_, i) => i !== index) });
  }

  updateOfficeOpeningRange(day: OfficeWeekDay, index: number, field: 'start' | 'end', value: string): void {
    const draft = this.officeOpeningHoursDraft();
    const dayRanges = draft[day] ?? [];
    if (index < 0 || index >= dayRanges.length) {
      return;
    }
    const nextRanges = dayRanges.map((range, i) => (i === index ? { ...range, [field]: value } : range));
    this.officeOpeningHoursDraft.set({ ...draft, [day]: nextRanges });
  }

  addConsultationProfile(): void {
    this.consultationProfiles.update((profiles) => [
      ...profiles,
      {
        tempKey: this.createTempKey('profile'),
        id: this.createTempKey('profile-id'),
        name: `Profil ${profiles.length + 1}`,
        reasons: []
      }
    ]);
  }

  removeConsultationProfile(profileTempKey: string): void {
    const target = this.consultationProfiles().find((profile) => profile.tempKey === profileTempKey);
    if (target && target.reasons.length > 0) {
      const confirmed = window.confirm(
        `Supprimer le profil « ${target.name || 'sans nom'} » et ses ${target.reasons.length} motif(s) de consultation ?\n\n`
        + 'Pour les retrouver, il faudra les saisir à nouveau.'
      );
      if (!confirmed) {
        return;
      }
    }

    this.consultationProfiles.update((profiles) =>
      profiles.filter((profile) => profile.tempKey !== profileTempKey)
    );
  }

  updateConsultationProfileName(profileTempKey: string, value: string): void {
    this.consultationProfiles.update((profiles) =>
      profiles.map((profile) =>
        profile.tempKey === profileTempKey ? { ...profile, name: value } : profile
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
            { tempKey: this.createTempKey('reason'), label: `Motif ${profile.reasons.length + 1}` }
          ]
        };
      })
    );
  }

  removeConsultationReason(profileTempKey: string, reasonTempKey: string): void {
    this.consultationProfiles.update((profiles) =>
      profiles.map((profile) => {
        if (profile.tempKey !== profileTempKey) {
          return profile;
        }
        return { ...profile, reasons: profile.reasons.filter((r) => r.tempKey !== reasonTempKey) };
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
          reasons: profile.reasons.map((r) =>
            r.tempKey === reasonTempKey ? { ...r, label: value } : r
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
        const items = profile.reasons;
        const fromIndex = items.findIndex((r) => r.tempKey === sourceReasonTempKey);
        const toIndex = items.findIndex((r) => r.tempKey === targetReasonTempKey);
        if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) {
          return profile;
        }
        const next = [...items];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        return { ...profile, reasons: next };
      })
    );
  }

  /** Alternative clavier au glisser-deposer : fleches haut/bas sur la poignee d'un motif. */
  onConsultationReasonGripKeydown(event: KeyboardEvent, profileTempKey: string, reasonTempKey: string): void {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
      return;
    }
    event.preventDefault();
    const profile = this.consultationProfiles().find((item) => item.tempKey === profileTempKey);
    if (!profile) {
      return;
    }
    const fromIndex = profile.reasons.findIndex((r) => r.tempKey === reasonTempKey);
    const toIndex = fromIndex + (event.key === 'ArrowUp' ? -1 : 1);
    if (fromIndex === -1 || toIndex < 0 || toIndex >= profile.reasons.length) {
      return;
    }
    const next = [...profile.reasons];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    this.consultationProfiles.update((profiles) =>
      profiles.map((item) => (item.tempKey === profileTempKey ? { ...item, reasons: next } : item))
    );
    this.reorderAnnouncement.set(
      `Motif ${moved.label || 'sans nom'} déplacé en position ${toIndex + 1} sur ${next.length}.`
    );
    // Le deplacement du noeud peut faire perdre le focus : on le remet sur la poignee.
    setTimeout(() => {
      this.host.nativeElement.querySelector<HTMLElement>(`[data-reason-grip="${reasonTempKey}"]`)?.focus();
    });
  }

  async createOffice(): Promise<void> {
    if (!this.isStepValid(6) || this.officeForm.controls.name.value.trim().length === 0) {
      this.error.set('Renseignez les informations obligatoires, dont un mot de passe admin robuste.');
      return;
    }

    const hasInvalidServiceType = this.serviceTypes().some((item) => !item.label.trim());
    const hasInvalidPaymentMethod = this.paymentMethods().some((item) => !item.label.trim());
    if (hasInvalidServiceType || hasInvalidPaymentMethod) {
      this.error.set('Les libellés des prestations et moyens de paiement sont obligatoires.');
      return;
    }

    this.isCreating.set(true);
    this.error.set('');

    try {
      await this.api.createSetupOffice(this.buildPayload(), this.setupCode());
      this.setupService.markComplete();
      await this.router.navigateByUrl('/login');
    } catch (err) {
      this.error.set(this.serverErrorMessage(err, 'Erreur lors de la création du cabinet'));
    } finally {
      this.isCreating.set(false);
    }
  }

  private buildPayload(): CreateSetupOfficePayload {
    const raw = this.officeForm.getRawValue();
    const payload: CreateSetupOfficePayload = {
      name: raw.name.trim(),
      adminPassword: raw.adminPassword.trim(),
      defaultSessionDurationMinutes: Number(raw.defaultSessionDurationMinutes) || 60,
      country: raw.country.trim(),
      devise: raw.devise,
      invoiceNumberFormat: raw.invoiceNumberFormat,
      numberingConfiguration: raw.numberingConfiguration,
      alwaysShowSocialSecurityAndMutuelle: raw.alwaysShowSocialSecurityAndMutuelle,
      hideVatMention: false,
      addressLine1: raw.addressLine1.trim(),
      addressLine2: raw.addressLine2.trim(),
      postalCode: raw.postalCode.trim(),
      city: raw.city.trim(),
      phoneMobile: raw.phoneMobile.trim(),
      phoneLandline: raw.phoneLandline.trim(),
      phoneFax: raw.phoneFax.trim(),
      email: raw.email.trim(),
      website: raw.website.trim(),
      vatNumber: '',
      logoData: raw.logoData.trim(),
      paymentReminderLetterTemplate: {
        title: DEFAULT_PAYMENT_REMINDER_LETTER_TITLE,
        content: DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT
      },
      patientLetterTemplates: [],
      openingHours: this.officeOpeningHoursDraft(),
      consultationProfiles: this.toOfficeConsultationProfiles(),
      officeUserDelegations: [],
      serviceTypes: this.serviceTypes().map((item, index) => ({
        id: null,
        label: item.label.trim(),
        amountHt: Number(item.amountHt) || 0,
        vatRate: 0,
        displayOrder: index + 1
      })),
      paymentMethods: this.paymentMethods().map((item, index) => ({
        id: null,
        label: item.label.trim(),
        isActive: item.isActive,
        displayOrder: index + 1
      }))
    };
    if (!this.hasEncryptionKey() && raw.encryptionKey.trim()) {
      payload.encryptionKey = raw.encryptionKey.trim();
    }
    return payload;
  }

  private isAdminPasswordStrong(password: string): boolean {
    return this.adminPasswordPattern.test(String(password ?? '').trim());
  }

  private isValidEncryptionKey(key: string): boolean {
    // Même règle que le serveur : 32 octets en base64, soit 44 caractères finissant par « = ».
    return /^[A-Za-z0-9+/]{43}=$/.test(String(key ?? '').trim());
  }

  private toOfficeConsultationProfiles(): OfficeConsultationProfile[] {
    return this.consultationProfiles()
      .map((profile, index) => ({
        id: profile.id,
        name: profile.name.trim() || `Profil ${index + 1}`,
        reasons: profile.reasons.map((r) => r.label.trim()).filter((r) => r.length > 0),
        displayOrder: index + 1
      }))
      .filter((profile) => profile.name.length > 0);
  }

  private createDefaultOfficeOpeningHours(): OfficeOpeningHours {
    return { monday: [], tuesday: [], wednesday: [], thursday: [], friday: [], saturday: [], sunday: [] };
  }

  private createDefaultPaymentMethods(): EditablePaymentMethod[] {
    return [
      { id: 0, systemKey: 'cb', isSystem: true, label: 'Carte bleue (CB)', isActive: true, displayOrder: 1, tempKey: this.createTempKey('pay') },
      { id: 0, systemKey: 'especes', isSystem: true, label: 'Espèces', isActive: true, displayOrder: 2, tempKey: this.createTempKey('pay') },
      { id: 0, systemKey: 'cheque', isSystem: true, label: 'Chèque', isActive: true, displayOrder: 3, tempKey: this.createTempKey('pay') }
    ];
  }

  private createTempKey(prefix: string): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}
