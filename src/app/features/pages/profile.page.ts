import { ChangeDetectionStrategy, Component, Injector, afterNextRender, inject, input, signal, computed, WritableSignal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { Practitioner, UpdateMyUserProfilePayload, UserAgendaPreferences } from '../../core/api.types';
import { CONSULTATION_BLOCKS, ConsultationBlockId, DEFAULT_BLOCK_ORDER, completeBlockOrder, moveBlock } from './consultation-blocks';
import { ColorFieldComponent } from './color-field.component';
import { SettingRowComponent } from './setting-row.component';
import { SignatureFieldComponent } from './signature-field.component';
import { ThemeMode, ThemeService } from '../../core/theme.service';
import { MfaEnrollResult, MfaStatus } from '../../core/api.types';
import { MfaEnrollComponent, apiMessage } from '../mfa/mfa-enroll.component';
import { RecoveryCodesComponent } from '../mfa/recovery-codes.component';

type ProfileTab =
  | 'identite' | 'pro' | 'documents' | 'banque'
  | 'securite' | 'mfa' | 'sessions'
  | 'agenda' | 'consultation' | 'compta' | 'interface';

type AccountRow = { id: ProfileTab; group: string; label: string; keywords: string; action?: string; ownButtons?: boolean };

/** Lignes de « Mon compte » (l'identifiant est aussi celui de l'adresse : ?rubrique=agenda). */
export const ACCOUNT_ROWS: readonly AccountRow[] = [
  { id: 'identite', group: 'Vous', label: 'Identité', keywords: 'nom prénom e-mail téléphone titre couleur agenda' },
  { id: 'pro', group: 'Vous', label: 'Numéros professionnels', keywords: 'siret adeli rpps ape naf' },
  { id: 'documents', group: 'Vous', label: 'Vos courriers et factures', keywords: 'signature en-tête pied de page mentions prestation par défaut' },
  { id: 'banque', group: 'Vous', label: 'Banque et rétrocession', keywords: 'iban reversement pourcentage remplaçant' },
  { id: 'securite', group: 'Connexion', label: 'Mot de passe', keywords: 'changer sécurité' },
  { id: 'mfa', group: 'Connexion', label: 'Votre double authentification', keywords: 'code téléphone passkey codes de secours sécurité', ownButtons: true, action: 'Ouvrir' },
  { id: 'sessions', group: 'Connexion', label: 'Sessions ouvertes', keywords: 'déconnecter appareils téléphone perdu', ownButtons: true, action: 'Ouvrir' },
  { id: 'agenda', group: 'Affichage', label: 'Votre agenda', keywords: 'vue semaine jour week-end grille hauteur couleur rendez-vous' },
  { id: 'consultation', group: 'Affichage', label: 'Consultations', keywords: 'ordre année enregistrement automatique fiche patient éléments motif principal examen tests techniques remarques schéma corporel dysfonctionnel' },
  { id: 'compta', group: 'Affichage', label: 'Statistiques', keywords: 'années gratuites heure des consultations' },
  { id: 'interface', group: 'Affichage', label: 'Couleurs et remarques', keywords: 'thème sombre clair affichage remarques patient' }
];
const ACCOUNT_GROUPS = [
  { title: 'Vous', summary: 'Identité et documents' },
  { title: 'Connexion', summary: 'Mot de passe et appareils' },
  { title: 'Affichage', summary: 'Agenda, statistiques et couleurs' }
];

// Rubrique où se trouve chaque champ : sert à y ramener l'utilisateur quand une saisie est refusée
const ACCOUNT_CONTROL_TABS: Readonly<Record<string, ProfileTab>> = {
  currentPassword: 'securite',
  password: 'securite',
  passwordConfirmation: 'securite',
  lastName: 'identite',
  firstName: 'identite',
  email: 'identite',
  mobilePhone: 'identite',
  nameSuffixText: 'identite',
  colorHex: 'identite',
  siret: 'pro',
  adeliCode: 'pro',
  rppsCode: 'pro',
  apeNafCode: 'pro',
  bankName: 'banque',
  iban: 'banque',
  retrocessionPercent: 'banque',
  retrocessionUserId: 'banque',
  letterHeader: 'documents',
  letterFooter: 'documents',
  signatureText: 'documents',
  invoiceMentions: 'documents',
  defaultService: 'documents',
  defaultYearsForStatistics: 'compta',
  defaultAgendaView: 'agenda'
};

const PREFERENCES_CONTROL_TABS: Readonly<Record<string, ProfileTab>> = {
  consultationOrder: 'consultation',
  groupConsultationsByYearFrom: 'consultation',
  patientAutoSaveFrequency: 'consultation',
  themeMode: 'interface',
  patientRemarksDisplay: 'interface',
  slotDurationMinutes: 'agenda',
  displayHeight: 'agenda',
  appointmentColorMode: 'agenda'
};

@Component({
  selector: 'app-profile-page',
  imports: [ReactiveFormsModule, ColorFieldComponent, SettingRowComponent, SignatureFieldComponent, MfaEnrollComponent, RecoveryCodesComponent],
  templateUrl: './profile.page.html',
  styleUrls: ['./profile.page.scss', './settings-blocks.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ProfilePage {
  /** Affichée dans les paramètres (« Mon compte ») : le titre de page est porté par le menu. */
  readonly embedded = input(false);
  private readonly api = inject(ApiService);
  readonly authService = inject(AuthService);
  private readonly fb = inject(FormBuilder);
  private readonly themeService = inject(ThemeService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);

  readonly isLoading = signal(false);
  readonly isSaving = signal(false);
  readonly isRevokingSessions = signal(false);
  /** Double authentification : état du compte, codes de secours à montrer une fois, message. */
  readonly mfaStatus = signal<MfaStatus | null>(null);
  readonly mfaRecoveryCodes = signal<string[] | null>(null);
  readonly mfaMessage = signal('');
  readonly mfaBusy = signal(false);
  readonly mfaPassword = signal('');
  readonly sessionsMessage = signal('');
  readonly error = signal('');
  readonly success = signal('');
  readonly openRowId = signal<ProfileTab | null>(null);
  /** Message bref (réglage modifié pas encore enregistré). */
  readonly notice = signal('');
  /** Lu par les lecteurs d'écran quand un élément de la consultation change de place. */
  readonly blockMessage = signal('');
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** Dernières valeurs enregistrées : ce que montrent les lignes, et ce que rend « Annuler ». */
  private readonly savedAccount = signal<ReturnType<typeof this.accountForm.getRawValue> | null>(null);
  private readonly savedPreferences = signal<ReturnType<typeof this.preferencesForm.getRawValue> | null>(null);
  readonly lockedRole = signal('');
  readonly lockedIsActive = signal(true);
  readonly lockedCabinets = signal<string[]>([]);

  readonly countryOptions = ['France', 'Belgique', 'Suisse', 'Luxembourg', 'Canada'] as const;

  readonly yearsForStatisticsOptions = [2, 3, 4, 5, 10] as const;

  readonly patientRemarksDisplayOptions = [
    { value: 'hidden' as const, label: 'Ne pas afficher' },
    { value: 'edit' as const, label: 'Afficher et pouvoir les modifier' },
    { value: 'readonly' as const, label: 'Afficher sans pouvoir les modifier' }
  ];

  readonly appointmentColorModeOptions = [
    { value: 'calendar' as const, label: 'Couleur de l’agenda' },
    { value: 'user' as const, label: 'Couleur du praticien' }
  ];

  readonly themeModeOptions = [
    { value: 'system' as const, label: 'Automatique (comme mon ordinateur)' },
    { value: 'light' as const, label: 'Clair' },
    { value: 'dark' as const, label: 'Sombre (fond foncé)' }
  ];

  readonly agendaViewOptions = ['Mois', 'Semaine', '3 jours', 'Jour'] as const;
  /** Prestations du cabinet, pour choisir celle proposée par défaut à la facturation. */
  readonly serviceOptions = signal<string[]>([]);
  /** Confrères à qui reverser une rétrocession. */
  readonly colleagues = signal<Practitioner[]>([]);
  /** Bénéficiaire repris d'un autre logiciel, sans compte dans OsteoSoft. */
  readonly unknownRetrocessionRecipient = signal('');

  readonly consultationOrderOptions = ['Chronologique', 'Antichronologique'] as const;

  readonly patientAutoSaveOptions = ['Jamais', 'Toutes les 2 minutes', 'Toutes les 5 minutes', 'Toutes les 10 minutes'] as const;

  /** Adresse enregistrée : la changer demande le mot de passe actuel. */
  private loadedEmail = '';

  readonly accountForm = this.fb.nonNullable.group({
    username: ['', [Validators.required, Validators.maxLength(100)]],
    currentPassword: ['', [Validators.maxLength(256)]],
    password: ['', [Validators.maxLength(256)]],
    passwordConfirmation: ['', [Validators.maxLength(256)]],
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
    retrocessionPercent: [0, [Validators.min(0), Validators.max(100)]],
    retrocessionUserId: [null as number | null],
    defaultAgendaView: ['Semaine', [Validators.maxLength(80)]],
    defaultYearsForStatistics: [5, [Validators.required, Validators.min(2), Validators.max(10)]],
    invoiceMentions: ['', [Validators.maxLength(2000)]],
    defaultService: ['Aucune prestation', [Validators.maxLength(120)]],
    includeFreeConsultations: [true],
    showConsultationHour: [true]
  });

  readonly preferencesForm = this.fb.nonNullable.group({
    slotDurationMinutes: [15, [Validators.required, Validators.min(5), Validators.max(50)]],
    displayHeight: [14, [Validators.required, Validators.min(14), Validators.max(35)]],
    themeMode: ['system' as ThemeMode, [Validators.required]],
    pdfDisplayMode: ['browser' as 'browser' | 'download', [Validators.required]],
    consultationOrder: ['Antichronologique' as 'Chronologique' | 'Antichronologique', [Validators.required]],
    groupConsultationsByYearFrom: [3, [Validators.required, Validators.min(0), Validators.max(200)]],
    patientAutoSaveFrequency: [
      'Toutes les 2 minutes' as 'Jamais' | 'Toutes les 2 minutes' | 'Toutes les 5 minutes' | 'Toutes les 10 minutes',
      [Validators.required]
    ],
    showWeekend: [false],
    showPatientSex: [true],
    showPatientMobilePhone: [true],
    showPatientLandlinePhone: [false],
    showAppointmentComment: [true],
    patientRemarksDisplay: ['hidden' as 'hidden' | 'edit' | 'readonly', [Validators.required]],
    appointmentColorMode: ['calendar' as 'calendar' | 'user', [Validators.required]],
    consultationBlockOrder: [[...DEFAULT_BLOCK_ORDER]]
  });

  constructor() {
    // Ligne ouverte reprise depuis l'adresse de la page (?rubrique=agenda)
    const requestedRow = this.route.snapshot.queryParamMap.get('rubrique');
    this.openRowId.set(ACCOUNT_ROWS.find((row) => row.id === requestedRow)?.id ?? null);
    if (this.authService.mustChangePassword()) {
      this.openRowId.set('securite');
    }
    void this.load();
    if (!this.authService.mustChangePassword()) {
      void this.loadMfa();
    }
  }

  async loadMfa(): Promise<void> {
    try {
      this.mfaStatus.set(await this.api.getMfaStatus());
    } catch {
      this.mfaStatus.set(null);
    }
  }

  async onMfaEnrolled(result: MfaEnrollResult): Promise<void> {
    this.mfaRecoveryCodes.set(result.recoveryCodes);
    this.mfaPassword.set('');
    this.mfaMessage.set('Méthode activée. Elle sera demandée à chaque connexion.');
    await this.loadMfa();
  }

  /** Retrait d'une méthode ou nouveaux codes : le mot de passe actuel est redemandé. */
  async mfaSensitive(action: 'remove-totp' | 'regenerate' | number, password: string): Promise<void> {
    if (!password) {
      this.mfaMessage.set('Saisissez votre mot de passe actuel pour confirmer.');
      document.getElementById('mfa-confirm-password')?.focus();
      return;
    }
    this.mfaBusy.set(true);
    this.mfaMessage.set('');
    try {
      if (action === 'regenerate') {
        this.mfaRecoveryCodes.set(await this.api.regenerateRecoveryCodes(password));
        this.mfaMessage.set('Nouveaux codes créés : les anciens ne fonctionnent plus.');
      } else if (action === 'remove-totp') {
        await this.api.removeTotp(password);
        this.mfaMessage.set('Application d’authentification retirée.');
      } else {
        await this.api.removePasskey(action, password);
        this.mfaMessage.set('Passkey supprimée.');
      }
      this.mfaPassword.set('');
      await this.loadMfa();
    } catch (error) {
      this.mfaMessage.set(apiMessage(error, 'L’opération n’a pas abouti. Réessayez.'));
    } finally {
      this.mfaBusy.set(false);
    }
  }

  /** « Déconnecter mes autres sessions » : la session en cours reste ouverte. */
  async revokeOtherSessions(): Promise<void> {
    this.isRevokingSessions.set(true);
    this.sessionsMessage.set('');
    try {
      const { revoked } = await this.api.revokeOtherSessions();
      this.sessionsMessage.set(revoked > 0
        ? `${revoked} autre${revoked > 1 ? 's' : ''} session${revoked > 1 ? 's' : ''} déconnectée${revoked > 1 ? 's' : ''}.`
        : 'Aucune autre session ouverte.');
    } catch {
      this.sessionsMessage.set('Impossible de déconnecter les autres sessions. Réessayez.');
    } finally {
      this.isRevokingSessions.set(false);
    }
  }

  async save(): Promise<void> {
    if (this.accountForm.invalid || this.preferencesForm.invalid) {
      this.accountForm.markAllAsTouched();
      this.preferencesForm.markAllAsTouched();
      // Dire quel champ bloque et dans quelle rubrique le corriger
      this.error.set(
        this.accountForm.controls.email.invalid
          ? 'L’adresse e-mail n’est pas complète (exemple\u00a0: nom@exemple.fr). Corrigez-la dans « Identité » puis enregistrez à nouveau.'
          : 'Un des champs contient une valeur incorrecte ou un texte trop long. Corrigez-le puis enregistrez à nouveau.'
      );
      this.focusFirstInvalidField();
      return;
    }

    if (this.hasPasswordMismatch()) {
      this.error.set('Les deux mots de passe ne sont pas identiques. Retapez-les dans « Mot de passe », ou videz les deux champs pour garder l’actuel.');
      this.accountForm.controls.passwordConfirmation.markAsTouched();
      this.focusField('securite', 'passwordConfirmation');
      return;
    }

    const raw = this.accountForm.getRawValue();
    const emailChanged = raw.email.trim().toLowerCase() !== this.loadedEmail.trim().toLowerCase();
    const passwordChanged = raw.password.trim() !== '';
    if ((emailChanged || passwordChanged) && !raw.currentPassword) {
      this.error.set(emailChanged
        ? 'Pour changer d’adresse e-mail, saisissez votre mot de passe actuel ci-dessous, puis enregistrez.'
        : this.authService.mustChangePassword()
          ? 'Saisissez d’abord votre mot de passe temporaire, celui avec lequel vous venez de vous connecter.'
          : 'Pour changer de mot de passe, saisissez d’abord votre mot de passe actuel.');
      this.focusField('securite', 'currentPassword');
      return;
    }

    if (this.isSaving()) {
      return;
    }

    this.isSaving.set(true);
    this.error.set('');
    this.success.set('');

    try {
      const profilePayload = this.buildProfilePayload();
      await this.api.updateMyUserProfile(profilePayload);
      const preferences = this.preferencesForm.getRawValue();
      const savedPreferences = await this.api.updateMyAgendaPreferences({
        ...preferences,
        // Ordre d'origine : rien à retenir, il suivra celui des prochaines versions.
        consultationBlockOrder: this.isDefaultBlockOrder(preferences.consultationBlockOrder) ? [] : preferences.consultationBlockOrder
      });

      this.resetPreferences(savedPreferences);
      this.themeService.setThemeMode(savedPreferences.themeMode, { persist: true });
      this.accountForm.patchValue({
        currentPassword: '',
        password: '',
        passwordConfirmation: ''
      });
      this.loadedEmail = profilePayload.email;
      this.rememberSaved();

      await this.authService.refreshSession();
      this.collapseRow();
      this.showToast(this.success, 'Votre profil est enregistré.');
    } catch (error) {
      this.error.set(apiMessage(error, 'Votre profil n’a pas pu être enregistré. Vérifiez votre connexion puis réessayez.'));
    } finally {
      this.isSaving.set(false);
    }
  }

  private async load(): Promise<void> {
    this.isLoading.set(true);
    this.error.set('');

    try {
      const [profile, preferences, context] = await Promise.all([
        this.api.getMyUserProfile(),
        this.api.getMyAgendaPreferences().catch(() => null),
        this.api.getConsultationContext().catch(() => null)
      ]);
      // La prestation enregistrée reste proposée même si elle a quitté les tarifs du cabinet.
      this.serviceOptions.set([...new Set([...(context?.serviceTypes ?? []).map((s) => String(s.label ?? '').trim()), String(profile.defaultService ?? '').trim()])]
        .filter((label) => label && label !== 'Aucune prestation'));

      this.colleagues.set((context?.practitioners ?? []).filter((person) => person.id !== profile.id));
      this.unknownRetrocessionRecipient.set(profile.retrocessionUserId == null ? profile.retrocessionRecipient : '');

      this.lockedRole.set(profile.role || 'Inconnu');
      this.lockedIsActive.set(Boolean(profile.isActive));
      this.lockedCabinets.set(
        String(profile.cabinetName ?? '')
          .split(',')
          .map((name) => name.trim())
          .filter((name) => name.length > 0)
      );

      this.loadedEmail = profile.email || '';
      this.accountForm.reset({
        username: profile.username || '',
        password: '',
        passwordConfirmation: '',
        lastName: profile.lastName || '',
        firstName: profile.firstName || '',
        email: profile.email || '',
        currentPassword: '',
        mobilePhone: profile.mobilePhone || '',
        country: profile.country || 'France',
        siret: profile.siret || '',
        adeliCode: profile.adeliCode || '',
        rppsCode: profile.rppsCode || '',
        apeNafCode: profile.apeNafCode || '',
        nameSuffixText: profile.nameSuffixText || '',
        letterHeader: profile.letterHeader || '',
        letterFooter: profile.letterFooter || '',
        signatureText: profile.signatureText || '',
        colorHex: profile.colorHex || '#4d92d1',
        bankName: profile.bankName || '',
        iban: profile.iban || '',
        retrocessionPercent: profile.retrocessionPercent ?? 0,
        retrocessionUserId: profile.retrocessionUserId ?? null,
        defaultAgendaView: profile.defaultAgendaView || 'Semaine',
        defaultYearsForStatistics: profile.defaultYearsForStatistics ?? 5,
        invoiceMentions: profile.invoiceMentions || '',
        defaultService: profile.defaultService || 'Aucune prestation',
        includeFreeConsultations: profile.includeFreeConsultations ?? true,
        showConsultationHour: profile.showConsultationHour ?? true
      });

      if (preferences) {
        this.resetPreferences(preferences);
      }
      this.rememberSaved();
    } catch {
      this.error.set('Votre profil n’a pas pu s’afficher. Rechargez la page\u00a0; si le problème continue, vérifiez votre connexion.');
    } finally {
      this.isLoading.set(false);
    }
  }

  // Libellé affiché uniquement : la valeur envoyée au serveur ne change pas
  consultationOrderLabel(option: 'Chronologique' | 'Antichronologique'): string {
    return option === 'Chronologique' ? 'De la plus ancienne à la plus récente' : 'De la plus récente à la plus ancienne';
  }

  private resetPreferences(preferences: UserAgendaPreferences): void {
    this.preferencesForm.reset({ ...preferences, consultationBlockOrder: completeBlockOrder(preferences.consultationBlockOrder) });
  }

  blockLabel(id: ConsultationBlockId): string {
    return CONSULTATION_BLOCKS.find((block) => block.id === id)?.label ?? id;
  }

  isDefaultBlockOrder(order: readonly ConsultationBlockId[]): boolean {
    return order.join() === DEFAULT_BLOCK_ORDER.join();
  }

  moveConsultationBlock(id: ConsultationBlockId, step: -1 | 1): void {
    const control = this.preferencesForm.controls.consultationBlockOrder;
    const order = moveBlock(control.value, id, step);
    control.setValue(order);
    const position = order.indexOf(id);
    this.blockMessage.set(`${this.blockLabel(id)} : position ${position + 1} sur ${order.length}`);
    // La ligne a bougé : le curseur la suit, sur l'autre bouton si elle est arrivée au bout.
    const direction = position === 0 ? 1 : position === order.length - 1 ? -1 : step;
    afterNextRender(() => document.getElementById(`bloc-${id}-${direction === 1 ? 'descendre' : 'monter'}`)?.focus(), { injector: this.injector });
  }

  resetConsultationBlocks(): void {
    this.preferencesForm.controls.consultationBlockOrder.setValue([...DEFAULT_BLOCK_ORDER]);
    this.blockMessage.set('Ordre d’origine rétabli. Enregistrez pour le garder.');
    // Le bouton cliqué disparaît : le curseur va à la première ligne.
    afterNextRender(() => document.getElementById(`bloc-${DEFAULT_BLOCK_ORDER[0]}-descendre`)?.focus(), { injector: this.injector });
  }

  hasPasswordMismatch(): boolean {
    const password = this.accountForm.controls.password.value.trim();
    const confirmation = this.accountForm.controls.passwordConfirmation.value.trim();

    if (!password && !confirmation) {
      return false;
    }

    return password !== confirmation;
  }

  /** Affichage uniquement : le message n'apparaît qu'après avoir quitté le champ de confirmation. */
  showPasswordMismatch(): boolean {
    return this.hasPasswordMismatch() && this.accountForm.controls.passwordConfirmation.touched;
  }

  readonly groups = computed(() => ACCOUNT_GROUPS.map((group) => ({
    ...group,
    rows: ACCOUNT_ROWS.filter((row) => row.group === group.title && (row.id !== 'mfa' || this.mfaStatus() !== null))
  })));

  /** Valeur enregistrée montrée sur chaque ligne, sans l'ouvrir. */
  readonly rowValues = computed((): Record<ProfileTab, { value: string; missing?: boolean }> => {
    const account = this.savedAccount() ?? this.accountForm.getRawValue();
    const preferences = this.savedPreferences() ?? this.preferencesForm.getRawValue();
    const list = (...parts: string[]) => parts.filter(Boolean).join('\n');
    const name = `${account.firstName} ${account.lastName}`.trim();
    const numbers = list(
      account.siret && `SIRET ${account.siret}`, account.adeliCode && `ADELI ${account.adeliCode}`,
      account.rppsCode && `RPPS ${account.rppsCode}`, account.apeNafCode && `APE ${account.apeNafCode}`
    );
    const recipient = this.colleagues().find((person) => person.id === account.retrocessionUserId);
    const mfa = this.mfaStatus();
    return {
      identite: { value: list(name || account.username, account.nameSuffixText, account.email, account.mobilePhone) },
      pro: account.siret ? { value: numbers } : { value: list('Aucun numéro SIRET : il figure sur vos factures', numbers), missing: true },
      documents: {
        value: list(
          account.signatureText ? 'Signature enregistrée' : 'Aucune signature',
          account.invoiceMentions && 'Mentions ajoutées à vos factures',
          account.defaultService !== 'Aucune prestation' ? `Prestation proposée : ${account.defaultService}` : ''
        )
      },
      banque: {
        value: list(
          account.iban ? `IBAN enregistré${account.bankName ? ` (${account.bankName})` : ''}` : 'Aucun IBAN',
          account.retrocessionPercent > 0
            ? `Rétrocession de ${account.retrocessionPercent} % à ${recipient ? recipient.displayName || recipient.username : this.unknownRetrocessionRecipient() || 'personne'}`
            : 'Aucune rétrocession'
        )
      },
      securite: this.authService.mustChangePassword() ? { value: 'Temporaire : à changer maintenant', missing: true } : { value: 'Défini' },
      mfa: {
        value: mfa?.policy === 'disabled'
          ? 'Désactivée pour ce cabinet'
          : mfa?.enabled ? 'Active' : 'Pas encore activée'
      },
      sessions: { value: 'Fermer vos sessions sur les autres appareils' },
      agenda: { value: `Vue ${account.defaultAgendaView.toLowerCase()}, grille de ${preferences.slotDurationMinutes} min, week-end ${preferences.showWeekend ? 'toujours affiché' : 'selon les horaires du cabinet'}` },
      consultation: {
        value: `${this.consultationOrderLabel(preferences.consultationOrder)}\nEnregistrement automatique de la fiche patient : ${preferences.patientAutoSaveFrequency.toLowerCase()}\nÉléments de la consultation : ${this.isDefaultBlockOrder(preferences.consultationBlockOrder) ? 'ordre d’origine' : 'ordre personnalisé'}`
      },
      compta: { value: `Les ${account.defaultYearsForStatistics} dernières années, ${account.includeFreeConsultations ? 'avec' : 'sans'} les consultations gratuites` },
      interface: { value: this.themeModeOptions.find((option) => option.value === preferences.themeMode)?.label ?? '' }
    };
  });

  /** Ouvre une ligne (recherche des paramètres comprise), ou la referme. */
  toggleRow(id: ProfileTab): void {
    if (this.openRowId() === id) {
      this.closeRow();
    } else {
      this.openRow(id);
    }
  }

  openRow(id: string): void {
    const row = ACCOUNT_ROWS.find((item) => item.id === id);
    if (!row || row.id === this.openRowId()) {
      return;
    }
    if (this.hasUnsavedChanges()) {
      const current = ACCOUNT_ROWS.find((item) => item.id === this.openRowId());
      this.showToast(this.notice, `« ${current?.label} » est modifié. Enregistrez ou annulez d'abord.`);
      return;
    }
    this.error.set('');
    this.setOpenRow(row.id);
    afterNextRender(() => document.getElementById(`reglage-${row.id}`)?.scrollIntoView({ block: 'nearest' }), { injector: this.injector });
  }

  /** Referme la ligne ; une modification en cours n'est abandonnée qu'après confirmation. */
  closeRow(): void {
    if (this.discardChanges()) {
      this.collapseRow();
    }
  }

  /** Quitter la page ou l'onglet : faux si la personne préfère garder ses modifications. */
  confirmLeave(): boolean {
    return this.discardChanges();
  }

  submitRow(): void {
    // Dans la double authentification et les sessions, Entrée ne doit pas enregistrer le profil.
    if (!ACCOUNT_ROWS.find((row) => row.id === this.openRowId())?.ownButtons) {
      void this.save();
    }
  }

  hasUnsavedChanges(): boolean {
    const [account, preferences] = [this.savedAccount(), this.savedPreferences()];
    return !!account && !!preferences
      && (JSON.stringify(account) !== JSON.stringify(this.accountForm.getRawValue())
        || JSON.stringify(preferences) !== JSON.stringify(this.preferencesForm.getRawValue()));
  }

  private discardChanges(): boolean {
    const [account, preferences] = [this.savedAccount(), this.savedPreferences()];
    if (!account || !preferences || !this.hasUnsavedChanges()) {
      return true;
    }
    if (!globalThis.confirm('Annuler les modifications ?\n\nVotre profil retrouvera ses derniers réglages enregistrés.')) {
      return false;
    }
    this.accountForm.reset(account);
    this.preferencesForm.reset(preferences);
    // Le thème choisi était montré en aperçu.
    this.themeService.setThemeMode(preferences.themeMode, { persist: false });
    return true;
  }

  private rememberSaved(): void {
    this.accountForm.markAsPristine();
    this.accountForm.markAsUntouched();
    this.savedAccount.set(this.accountForm.getRawValue());
    this.savedPreferences.set(this.preferencesForm.getRawValue());
  }

  private collapseRow(): void {
    const id = this.openRowId();
    this.error.set('');
    this.setOpenRow(null);
    afterNextRender(() => document.getElementById(`reglage-bouton-${id}`)?.focus(), { injector: this.injector });
  }

  private setOpenRow(id: ProfileTab | null): void {
    this.blockMessage.set('');
    this.openRowId.set(id);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { rubrique: id },
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
  }

  private showToast(target: WritableSignal<string>, message: string): void {
    clearTimeout(this.toastTimer);
    this.success.set('');
    this.notice.set('');
    target.set(message);
    this.toastTimer = setTimeout(() => target.set(''), 5000);
  }

  /** Ouvre la ligne du premier champ refusé et y place le curseur. */
  private focusFirstInvalidField(): void {
    const accountInvalid = Object.entries(this.accountForm.controls).find(([, control]) => control.invalid)?.[0];
    const preferencesInvalid = Object.entries(this.preferencesForm.controls).find(([, control]) => control.invalid)?.[0];
    const name = accountInvalid ?? preferencesInvalid;
    if (!name) {
      return;
    }

    const tab = accountInvalid ? ACCOUNT_CONTROL_TABS[name] : PREFERENCES_CONTROL_TABS[name];
    this.focusField(tab ?? this.openRowId() ?? 'identite', name);
  }

  private focusField(tab: ProfileTab, controlName: string): void {
    if (this.openRowId() !== tab) {
      this.setOpenRow(tab);
    }
    afterNextRender(
      () => document.querySelector<HTMLElement>(`#profile-form [formcontrolname="${controlName}"]`)?.focus(),
      { injector: this.injector }
    );
  }

  onThemeModePreviewChange(value: string): void {
    if (value !== 'system' && value !== 'light' && value !== 'dark') {
      return;
    }

    this.themeService.setThemeMode(value, { persist: false });
  }

  private buildProfilePayload(): UpdateMyUserProfilePayload {
    const raw = this.accountForm.getRawValue();

    return {
      currentPassword: raw.currentPassword,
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
      // Envoyées seulement si elles ont changé : un bénéficiaire repris sans compte garde ainsi son nom.
      ...(this.accountForm.controls.retrocessionPercent.dirty ? { retrocessionPercent: Number(raw.retrocessionPercent) || 0 } : {}),
      ...(this.accountForm.controls.retrocessionUserId.dirty ? { retrocessionUserId: raw.retrocessionUserId } : {}),
      defaultAgendaView: raw.defaultAgendaView.trim() || 'Semaine',
      defaultYearsForStatistics: Number(raw.defaultYearsForStatistics) || 5,
      invoiceMentions: raw.invoiceMentions.trim(),
      defaultService: raw.defaultService.trim() || 'Aucune prestation',
      includeFreeConsultations: raw.includeFreeConsultations,
      showConsultationHour: raw.showConsultationHour
    };
  }
}
