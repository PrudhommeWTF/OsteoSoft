import { ChangeDetectionStrategy, Component, DestroyRef, OnDestroy, OnInit, computed, effect, inject, signal } from '@angular/core';
import { FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { DateBound } from '../../shared/date-picker/date-picker.component';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { CreatePatientPayload, LocationPair, Office, Patient, PatientDetail, PeoplePickerContact } from '../../core/api.types';
import { BsTooltipDirective } from '../../core/bs-tooltip.directive';
import { PdfBuilderService } from '../../core/pdf-builder.service';
import { DatePickerComponent } from '../../shared/date-picker/date-picker.component';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { RelatedPatient, unlinkedRelatedText } from '../../core/related-people';

type AntecedentPrecision = 'date' | 'month' | 'year';

type WizardStep = 1 | 2 | 3 | 4;

type AntecedentItem = {
  id: number;
  precision: AntecedentPrecision;
  dateDisplay: string;
  sortKey: number;
  category: string;
  description: string;
  important: boolean;
};

const LOCAL_DRAFT_KEY = 'osteosoft:new-patient-draft';

type DraftSaveState = 'idle' | 'saving' | 'saved' | 'error';

type ParentContactField =
  | 'mobilePhone'
  | 'landlinePhone'
  | 'email'
  | 'address1'
  | 'address2'
  | 'postalCode'
  | 'city'
  | 'country';

type ParentPrefillCandidate = {
  id: number;
  fullName: string;
  contacts: Record<ParentContactField, string>;
};

const parentContactFields: ParentContactField[] = [
  'mobilePhone',
  'landlinePhone',
  'email',
  'address1',
  'address2',
  'postalCode',
  'city',
  'country'
];

@Component({
  selector: 'app-patient-create-page',
  imports: [ReactiveFormsModule, BsTooltipDirective, DatePickerComponent, DialogFocusDirective],
  templateUrl: './patient-create.page.html',
  styleUrl: './patient-create.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PatientCreatePage implements OnInit, OnDestroy {
  private readonly destroyRef = inject(DestroyRef);
  private readonly formBuilder = inject(FormBuilder);
  private readonly api = inject(ApiService);
  private readonly authService = inject(AuthService);
  private readonly pdfBuilder = inject(PdfBuilderService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  // Étape demandée par l'URL (?etape=2), lue avant que la synchronisation ne réécrive l'adresse.
  private readonly initialStepFromUrl = Number(this.route.snapshot.queryParamMap.get('etape'));

  readonly currentStep = signal<WizardStep>(1);
  // L'étape affichée vit dans l'URL (?etape=2) : rechargement et bouton Précédent y reviennent.
  // L'étape 1 n'écrit rien, l'adresse reste /patients/nouveau.
  private readonly stepUrlSync = effect(() => {
    const step = this.currentStep();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { etape: step === 1 ? null : step },
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
  });
  /** Étapes affichées dans le fil d'étapes : seule la première est obligatoire. */
  readonly wizardSteps: ReadonlyArray<{ index: WizardStep; label: string; optional: boolean }> = [
    { index: 1, label: 'Identité', optional: false },
    { index: 2, label: 'Coordonnées', optional: true },
    { index: 3, label: 'Autres infos', optional: true },
    { index: 4, label: 'Antécédents', optional: true }
  ];
  /** Passe à vrai dès que l'utilisateur tente d'avancer sans avoir rempli l'étape 1. */
  readonly showStep1Errors = signal(false);
  readonly canStartConsultation = computed(() => this.authService.hasPermission('create-consultation'));
  readonly isSaving = signal(false);
  readonly errorMessage = signal('');
  readonly relatedSearch = signal('');
  readonly relatedSearchResults = signal<Patient[]>([]);
  readonly selectedRelatedPatients = signal<RelatedPatient[]>([]);
  readonly relatedContactCards = signal<ParentPrefillCandidate[]>([]);
  readonly isSearchingRelated = signal(false);
  readonly isParentPrefillModalOpen = signal(false);
  readonly parentPrefillCandidates = signal<ParentPrefillCandidate[]>([]);
  readonly parentPrefillSelections = signal<Record<ParentContactField, string>>(this.createEmptyParentPrefillSelections());
  readonly parentPrefillFields = parentContactFields;
  readonly locationPairs = signal<LocationPair[]>([]);
  readonly postalCodeSuggestions = signal<string[]>([]);
  readonly citySuggestions = signal<string[]>([]);
  readonly showPostalCodeSuggestions = signal(false);
  readonly showCitySuggestions = signal(false);
  readonly antecedentItems = signal<AntecedentItem[]>([]);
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
  readonly draftSaveState = signal<DraftSaveState>('idle');
  readonly lastDraftSavedAt = signal<number | null>(null);
  readonly draftStatusNowTick = signal(Date.now());
  readonly draftToastVisible = signal(false);
  readonly draftToastMessage = signal('');
  readonly primaryDoctorSearch = signal('');
  readonly primaryDoctorSuggestions = signal<PeoplePickerContact[]>([]);
  readonly isSearchingPrimaryDoctor = signal(false);
  // Aucun contact du carnet ne correspond au nom saisi : il y sera ajouté à l'enregistrement.
  readonly primaryDoctorIsNew = signal(false);
  readonly referredBySuggestions = signal<string[]>([]);
  readonly isSearchingReferredBy = signal(false);

  readonly draftStatusText = computed(() => {
    this.draftStatusNowTick();

    const state = this.draftSaveState();
    if (state === 'saving') {
      return 'Enregistrement du brouillon…';
    }
    if (state === 'error') {
      return 'Le brouillon n\'a pas pu être enregistré';
    }

    const savedAt = this.lastDraftSavedAt();
    if (!savedAt) {
      return 'Brouillon enregistré automatiquement';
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

  readonly antecedentCategoryOptions = signal<string[]>([
    'Psychologie',
    'Traitement medical',
    'Hospitalisation',
    'Chirurgie',
    'Allergie',
    'Accident',
    'Pathologie chronique',
    'Antecedent familial'
  ]);

  readonly isDownloadingConsentPdf = signal(false);

  private relatedSearchDebounceId: ReturnType<typeof setTimeout> | null = null;
  private relatedSearchRequestId = 0;
  private primaryDoctorSearchDebounceId: ReturnType<typeof setTimeout> | null = null;
  private primaryDoctorSearchRequestId = 0;
  private referredBySearchDebounceId: ReturnType<typeof setTimeout> | null = null;
  private referredBySearchRequestId = 0;
  private antecedentIdSequence = 1;
  private autosaveTimer: ReturnType<typeof setInterval> | null = null;
  private draftStatusTimer: ReturnType<typeof setInterval> | null = null;
  private draftToastHideTimer: ReturnType<typeof setTimeout> | null = null;
  private draftToastLastShownAt = 0;
  private isPersistingDraft = false;
  /** Filet de sécurité : brouillon enregistré quelques secondes après la dernière saisie. */
  private safetySaveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Vrai une fois la fiche créée ou abandonnée : plus rien à mettre au brouillon. */
  private draftClosed = false;
  private pendingDraftSave = false;
  private pendingManualDraftSave = false;
  private isSynchronizingLocationFields = false;

  readonly form = this.formBuilder.nonNullable.group({
    sex: this.formBuilder.nonNullable.control<'Non renseigne' | 'Femme' | 'Homme'>('Non renseigne'),
    lastName: ['', [Validators.required, Validators.maxLength(100)]],
    firstName: ['', [Validators.required, Validators.maxLength(100)]],
    birthDate: ['', [Validators.required]],
    mobilePhone: ['', [Validators.maxLength(50)]],
    landlinePhone: ['', [Validators.maxLength(50)]],
    email: ['', [Validators.maxLength(150), Validators.email]],
    address1: ['', [Validators.maxLength(150)]],
    address2: ['', [Validators.maxLength(150)]],
    postalCode: ['', [Validators.maxLength(20)]],
    city: ['', [Validators.maxLength(100)]],
    country: ['France', [Validators.maxLength(80)]],
    maritalStatus: this.formBuilder.nonNullable.control<
      'Non renseigne' | 'Celibataire' | 'Marie(e)' | 'Pacse(e)' | 'Divorce(e)' | 'Veuf(ve)'
    >('Non renseigne'),
    childrenCount: this.formBuilder.nonNullable.control(0, [Validators.min(0), Validators.max(50)]),
    occupationOrSchool: ['', [Validators.maxLength(200)]],
    hobbies: ['', [Validators.maxLength(500)]],
    primaryDoctor: ['', [Validators.maxLength(160)]],
    socialSecurityNumber: ['', [Validators.maxLength(32)]],
    insuranceNumber: ['', [Validators.maxLength(120)]],
    referredBy: ['', [Validators.maxLength(160)]],
    manualPreference: this.formBuilder.nonNullable.control<'Non renseigne' | 'Droitier' | 'Gaucher'>('Non renseigne'),
    generalRemarks: ['', [Validators.maxLength(5000)]],
    relatedPeople: ['', [Validators.maxLength(1000)]],
    isDeceased: [false],
    medicalHistory: ['', [Validators.maxLength(5000)]],
    consultationNote: ['', [Validators.maxLength(30000)]],
    consentSigned: [false, [Validators.requiredTrue]]
  });

  /** Reactive snapshot of form values — used in computed signals */
  private readonly formValues = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });

  /** ISO date (yyyy-mm-dd) derived from the birth date form control */
  private readonly birthDateIso = computed(() => this.formValues().birthDate?.trim() ?? '');

  /** Today's date in YYYY-MM-DD format — used as max for the birth date input */
  readonly todayIso = new Date().toISOString().slice(0, 10);

  readonly sexValue = computed(() => this.formValues().sex ?? 'Non renseigne');

  readonly step1Valid = computed(() => {
    const vals = this.formValues();
    return (
      (vals.lastName?.trim().length ?? 0) > 0 &&
      (vals.firstName?.trim().length ?? 0) > 0 &&
      (vals.birthDate?.trim().length ?? 0) > 0 &&
      vals.consentSigned === true
    );
  });

  /** Liste en clair de ce qu'il reste à remplir à l'étape 1 (« le nom, la date de naissance »). */
  readonly step1MissingLabel = computed(() => {
    const vals = this.formValues();
    const missing: string[] = [];
    if (!(vals.lastName?.trim())) missing.push('le nom');
    if (!(vals.firstName?.trim())) missing.push('le prénom');
    if (!(vals.birthDate?.trim())) missing.push('la date de naissance');
    if (vals.consentSigned !== true) missing.push('la case du consentement RGPD');
    return missing.join(', ');
  });

  readonly ageText = computed(() => {
    const birthDate = this.birthDateIso();
    if (!birthDate) return '';
    const birth = new Date(birthDate);
    if (Number.isNaN(birth.getTime())) return '';
    const now = new Date();
    let age = now.getFullYear() - birth.getFullYear();
    const monthDiff = now.getMonth() - birth.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) age -= 1;
    return age >= 0 ? `${age}\u00a0ans` : '';
  });

  readonly isMinorPatient = computed(() => {
    const birthDate = this.birthDateIso();
    const age = this.computeAgeFromIsoDate(birthDate);
    return age !== null && age < 18;
  });

  setSex(value: 'Non renseigne' | 'Femme' | 'Homme'): void {
    this.form.controls.sex.setValue(value);
  }

  onLastNameInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (!input) {
      return;
    }

    const normalized = this.normalizeLastNameInput(input.value);
    if (input.value !== normalized) {
      input.value = normalized;
    }

    if (this.form.controls.lastName.value !== normalized) {
      this.form.controls.lastName.setValue(normalized, { emitEvent: false });
    }
  }

  onFirstNameInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (!input) {
      return;
    }

    const normalized = this.normalizeFirstNameInput(input.value);
    if (input.value !== normalized) {
      input.value = normalized;
    }

    if (this.form.controls.firstName.value !== normalized) {
      this.form.controls.firstName.setValue(normalized, { emitEvent: false });
    }
  }

  onPostalCodeInput(value: string): void {
    this.updateLocationSuggestions(value, this.form.controls.city.value);
    this.syncCityFromPostalCode(value);
    this.showPostalCodeSuggestions.set(Boolean(value.trim()) && this.postalCodeSuggestions().length > 0);
  }

  private normalizeLastNameInput(value: string): string {
    return String(value ?? '').toLocaleUpperCase('fr-FR');
  }

  private normalizeFirstNameInput(value: string): string {
    const lower = String(value ?? '').toLocaleLowerCase('fr-FR');
    return lower.replace(/(^|[\s\-'])([A-Za-zÀ-ÖØ-öø-ÿ])/g, (match, separator: string, letter: string) => {
      return `${separator}${letter.toLocaleUpperCase('fr-FR')}`;
    });
  }

  onCityInput(value: string): void {
    this.updateLocationSuggestions(this.form.controls.postalCode.value, value);
    this.syncPostalCodeFromCity(value);
    this.showCitySuggestions.set(Boolean(value.trim()) && this.citySuggestions().length > 0);
  }

  onPostalCodeFocus(): void {
    const value = this.form.controls.postalCode.value;
    this.updateLocationSuggestions(value, this.form.controls.city.value);
    this.showPostalCodeSuggestions.set(Boolean(value.trim()) && this.postalCodeSuggestions().length > 0);
  }

  onCityFocus(): void {
    const value = this.form.controls.city.value;
    this.updateLocationSuggestions(this.form.controls.postalCode.value, value);
    this.showCitySuggestions.set(Boolean(value.trim()) && this.citySuggestions().length > 0);
  }

  onPostalCodeBlur(event?: FocusEvent): void {
    this.syncCityFromPostalCode(this.form.controls.postalCode.value);
    // Au clavier, le focus passe dans la liste de suggestions : on la laisse ouverte.
    if (this.isFocusMovingToSuggestions(event)) return;
    setTimeout(() => this.showPostalCodeSuggestions.set(false), 120);
  }

  onCityBlur(event?: FocusEvent): void {
    this.syncPostalCodeFromCity(this.form.controls.city.value);
    if (this.isFocusMovingToSuggestions(event)) return;
    setTimeout(() => this.showCitySuggestions.set(false), 120);
  }

  private isFocusMovingToSuggestions(event?: FocusEvent): boolean {
    return Boolean((event?.relatedTarget as HTMLElement | null)?.closest('.autocomplete-list'));
  }

  /** Ferme une liste de suggestions quand le focus clavier la quitte. */
  onSuggestionsFocusOut(event: FocusEvent, kind: 'postalCode' | 'city'): void {
    const list = event.currentTarget as HTMLElement;
    if (list.contains(event.relatedTarget as Node | null)) return;
    if (kind === 'postalCode') {
      this.showPostalCodeSuggestions.set(false);
    } else {
      this.showCitySuggestions.set(false);
    }
  }

  applyPostalCodeSuggestion(postalCode: string): void {
    this.form.controls.postalCode.setValue(postalCode);
    this.syncCityFromPostalCode(postalCode);
    this.showPostalCodeSuggestions.set(false);
  }

  applyCitySuggestion(city: string): void {
    this.form.controls.city.setValue(city);
    this.syncPostalCodeFromCity(city);
    this.showCitySuggestions.set(false);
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
    void this.refreshRelatedContactCards();
  }

  setRelatedRelation(patientId: number, relation: string): void {
    this.selectedRelatedPatients.update((items) => items.map((item) => (item.id === patientId ? { ...item, relation } : item)));
    this.syncRelatedPeopleField();
  }

  removeRelatedPatient(patientId: number): void {
    const person = this.selectedRelatedPatients().find((item) => item.id === patientId);
    if (person && !window.confirm(
      `Retirer ${String(person.fullName ?? '').trim() || 'cette personne'} des proches ?\n\n`
      + 'Seul le lien est retiré : sa fiche n\'est pas supprimée, et vous pourrez la rajouter avec la recherche.'
    )) return;
    this.selectedRelatedPatients.update((items) => items.filter((item) => item.id !== patientId));
    this.syncRelatedPeopleField();
    void this.refreshRelatedContactCards();
  }

  async applyRelatedContactCard(candidateId: number): Promise<void> {
    const candidate = this.relatedContactCards().find((item) => item.id === candidateId);
    if (!candidate) {
      return;
    }

    this.applyParentCandidateCoordinates(candidate, false);
    await this.persistDraft();
  }

  closeParentPrefillModal(): void {
    this.isParentPrefillModalOpen.set(false);
    this.parentPrefillCandidates.set([]);
    this.parentPrefillSelections.set(this.createEmptyParentPrefillSelections());
  }

  getParentPrefillFieldLabel(field: ParentContactField): string {
    const labels: Record<ParentContactField, string> = {
      mobilePhone: 'Telephone portable',
      landlinePhone: 'Telephone fixe',
      email: 'Adresse email',
      address1: 'Adresse',
      address2: 'Complement d\'adresse',
      postalCode: 'Code postal',
      city: 'Ville',
      country: 'Pays'
    };

    return labels[field];
  }

  getParentPrefillOptions(field: ParentContactField): Array<{ value: string; label: string }> {
    const options: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();

    for (const candidate of this.parentPrefillCandidates()) {
      const value = candidate.contacts[field].trim();
      if (!value || seen.has(value)) {
        continue;
      }

      seen.add(value);
      options.push({
        value,
        label: `${candidate.fullName} - ${value}`
      });
    }

    return options;
  }

  getParentPrefillSelection(field: ParentContactField): string {
    return this.parentPrefillSelections()[field] ?? '';
  }

  setParentPrefillSelection(field: ParentContactField, value: string): void {
    this.parentPrefillSelections.update((current) => ({
      ...current,
      [field]: value
    }));
  }

  async applyParentPrefillSelections(): Promise<void> {
    const selections = this.parentPrefillSelections();
    for (const field of parentContactFields) {
      const value = selections[field].trim();
      if (!value) {
        continue;
      }

      this.form.controls[field].setValue(value);
    }

    this.closeParentPrefillModal();
    await this.persistDraft();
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
    const ageText = patient.age === null ? 'Âge inconnu' : `${patient.age}\u00a0ans`;
    const consultationText = `${patient.consultationCount} consultation${patient.consultationCount > 1 ? 's' : ''}`;
    return `${ageText} - ${consultationText}`;
  }

  formatCandidateAddress(candidate: ParentPrefillCandidate): string {
    return [candidate.contacts.address1, candidate.contacts.postalCode, candidate.contacts.city]
      .map((value) => String(value ?? '').trim())
      .filter((value) => value.length > 0)
      .join(' ');
  }

  onPrimaryDoctorSearchChange(value: string): void {
    this.primaryDoctorSearch.set(value);
    this.form.controls.primaryDoctor.setValue(value.trim());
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
    }, 220);
  }

  applyPrimaryDoctorSuggestion(contact: PeoplePickerContact): void {
    this.form.controls.primaryDoctor.setValue(contact.fullName);
    this.primaryDoctorSearch.set(contact.fullName);
    this.primaryDoctorSuggestions.set([]);
    this.primaryDoctorIsNew.set(false);
  }

  onReferredByInput(value: string): void {
    this.form.controls.referredBy.setValue(value);

    if (this.referredBySearchDebounceId !== null) {
      clearTimeout(this.referredBySearchDebounceId);
      this.referredBySearchDebounceId = null;
    }

    const term = value.trim();
    if (term.length < 2) {
      this.referredBySuggestions.set([]);
      this.isSearchingReferredBy.set(false);
      return;
    }

    this.isSearchingReferredBy.set(true);
    this.referredBySearchDebounceId = setTimeout(() => {
      void this.searchReferredBySuggestions(term);
    }, 220);
  }

  applyReferredBySuggestion(value: string): void {
    this.form.controls.referredBy.setValue(value);
    this.referredBySuggestions.set([]);
  }

  openAntecedentModal(): void {
    this.isAntecedentModalOpen.set(true);
    this.antecedentError.set('');
    this.antecedentDatePrecision.set('date');
    this.antecedentDateDisplay.set('');
    this.antecedentDateCtrl.setValue(null, { emitEvent: false });
    this.antecedentCategory.set('');
    this.antecedentDescription.set('');
    this.antecedentImportant.set(false);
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
  }

  setAntecedentDateDisplay(value: string): void {
    this.antecedentDateDisplay.set(value);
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
    const dateDisplay = this.antecedentDateDisplay().trim();
    const category = this.antecedentCategory().trim();
    const description = this.antecedentDescription().trim();

    if (!dateDisplay || !category) {
      this.antecedentError.set('La date et le type d\'antécédent sont obligatoires.');
      this.focusField(dateDisplay ? 'antecedentCategory' : 'antecedentDateInput');
      return;
    }

    const precision = this.antecedentDatePrecision();
    const sortKey = this.buildAntecedentSortKey(precision, dateDisplay);
    if (sortKey === null) {
      this.antecedentError.set('Le format de date est invalide pour la précision choisie.');
      this.focusField('antecedentDateInput');
      return;
    }

    const item: AntecedentItem = {
      id: this.antecedentIdSequence++,
      precision,
      dateDisplay,
      sortKey,
      category,
      description,
      important: this.antecedentImportant()
    };

    this.antecedentItems.update((items) => [...items, item].sort((a, b) => b.sortKey - a.sortKey));
    this.ensureAntecedentOption(category);
    this.syncMedicalHistoryFromAntecedents();
    this.closeAntecedentModal(true);
  }

  removeAntecedent(id: number): void {
    const target = this.antecedentItems().find((item) => item.id === id);
    if (target && !window.confirm(
      `Supprimer l'antécédent « ${target.category} » (${this.getAntecedentDateLabel(target)}) ?\n\n`
      + 'Ce que vous avez saisi pour cet antécédent sera effacé. Cette action est définitive.'
    )) return;
    this.antecedentItems.update((items) => items.filter((item) => item.id !== id));
    this.syncMedicalHistoryFromAntecedents();
  }

  getAntecedentDateLabel(item: AntecedentItem): string {
    if (item.precision === 'month') {
      return `Mois ${item.dateDisplay}`;
    }
    if (item.precision === 'year') {
      return `Année ${item.dateDisplay}`;
    }
    return item.dateDisplay;
  }

  /** Vérifie l'étape 1 ; en cas d'oubli, y ramène l'utilisateur et signale les champs manquants. */
  private ensureStep1Valid(): boolean {
    if (this.step1Valid()) {
      this.showStep1Errors.set(false);
      return true;
    }
    this.form.controls.lastName.markAsTouched();
    this.form.controls.firstName.markAsTouched();
    this.form.controls.birthDate.markAsTouched();
    this.form.controls.consentSigned.markAsTouched();
    this.showStep1Errors.set(true);
    this.currentStep.set(1);
    this.focusFirstInvalidStep1Field();
    return false;
  }

  /** Après un essai manqué, place le curseur dans le premier champ obligatoire encore vide. */
  private focusFirstInvalidStep1Field(): void {
    const vals = this.form.getRawValue();
    const fieldId = !String(vals.lastName ?? '').trim() ? 'lastName'
      : !String(vals.firstName ?? '').trim() ? 'firstName'
      : !String(vals.birthDate ?? '').trim() ? 'birthDate'
      : 'consentSigned';
    this.focusField(fieldId);
  }

  /** Focus sur un champ par son id (ou sur le bouton d'ouverture d'un sélecteur de date). */
  private focusField(fieldId: string): void {
    setTimeout(() => {
      const host = document.getElementById(fieldId);
      const target = host?.matches('input, select, textarea, button')
        ? host
        : host?.querySelector<HTMLElement>('button, input');
      target?.focus();
    }, 0);
  }

  /**
   * Touche Entrée dans un champ : « Continuer » (ou validation de la fenêtre ouverte).
   * Jamais d'enregistrement définitif par accident : celui-ci passe par un clic sur son bouton.
   */
  async onFormSubmit(): Promise<void> {
    if (this.isAntecedentModalOpen()) {
      this.addAntecedent();
      return;
    }
    if (this.isParentPrefillModalOpen()) {
      await this.applyParentPrefillSelections();
      return;
    }
    if (this.currentStep() < 4) {
      await this.goNext();
    }
  }

  async goNext(): Promise<void> {
    if (!this.ensureStep1Valid()) {
      return;
    }
    const step = this.currentStep();
    if (step < 4) {
      await this.goToStep((step + 1) as WizardStep);
    }
  }

  async goPrev(): Promise<void> {
    const step = this.currentStep();
    if (step > 1) {
      await this.goToStep((step - 1) as WizardStep);
    }
  }

  /** Accès direct à une étape depuis le fil d'étapes (l'étape 1 doit être remplie pour aller plus loin). */
  async goToStep(step: WizardStep): Promise<void> {
    if (step === this.currentStep()) {
      return;
    }
    if (step > 1 && !this.ensureStep1Valid()) {
      return;
    }
    this.errorMessage.set('');
    this.currentStep.set(step);
    if (step === 2) {
      await this.refreshRelatedContactCards();
    }
    await this.persistDraft();
  }

  ngOnInit(): void {
    void this.loadAntecedentTypes();
    void this.loadLocationPairs();
    void this.loadDraft().then(() => this.applyStepFromUrl());

    this.draftStatusTimer = setInterval(() => {
      this.draftStatusNowTick.set(Date.now());
    }, 1000);

    this.autosaveTimer = setInterval(() => {
      void this.persistDraft({ isAutoSave: true });
    }, 3 * 60 * 1000);

    // Chaque saisie relance un enregistrement du brouillon 3 secondes plus tard.
    this.form.valueChanges.pipe(
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(() => {
      if (this.draftClosed || !this.form.dirty) return;
      if (this.safetySaveTimer !== null) clearTimeout(this.safetySaveTimer);
      this.safetySaveTimer = setTimeout(() => {
        this.safetySaveTimer = null;
        if (!this.draftClosed) void this.persistDraft({ isAutoSave: true });
      }, 3000);
    });

    this.antecedentDateCtrl.valueChanges.pipe(
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((val) => {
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

  /** Cabinet actif (à défaut le premier cabinet), imprimé sur le formulaire de consentement. */
  private resolveActiveOffice(offices: Office[]): Office | null {
    const activeOfficeId = this.authService.activeOfficeId();
    if (Number.isInteger(activeOfficeId) && Number(activeOfficeId) > 0) {
      return offices.find((item) => item.id === Number(activeOfficeId)) ?? offices[0] ?? null;
    }

    return offices[0] ?? null;
  }

  private toFileSlug(value: string): string {
    return String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  ngOnDestroy(): void {
    // On quitte l'assistant avec une saisie pas encore mise au brouillon : on l'enregistre avant de partir.
    if (this.safetySaveTimer !== null) {
      clearTimeout(this.safetySaveTimer);
      this.safetySaveTimer = null;
      if (!this.draftClosed) void this.persistDraft({ isAutoSave: true });
    }

    if (this.relatedSearchDebounceId !== null) {
      clearTimeout(this.relatedSearchDebounceId);
    }

    if (this.autosaveTimer !== null) {
      clearInterval(this.autosaveTimer);
      this.autosaveTimer = null;
    }

    if (this.primaryDoctorSearchDebounceId !== null) {
      clearTimeout(this.primaryDoctorSearchDebounceId);
      this.primaryDoctorSearchDebounceId = null;
    }

    if (this.referredBySearchDebounceId !== null) {
      clearTimeout(this.referredBySearchDebounceId);
      this.referredBySearchDebounceId = null;
    }

    if (this.draftStatusTimer !== null) {
      clearInterval(this.draftStatusTimer);
      this.draftStatusTimer = null;
    }

    this.clearDraftToastTimer();
  }

  async downloadConsentForm(): Promise<void> {
    if (this.isDownloadingConsentPdf()) {
      return;
    }
    this.isDownloadingConsentPdf.set(true);

    try {
      const [profile, offices] = await Promise.all([
        this.api.getMyUserProfile(),
        this.api.getOffices().catch(() => [] as Office[])
      ]);
      const office = this.resolveActiveOffice(offices);

      const patientFirstName = String(this.form.controls.firstName.value ?? '').trim();
      const patientLastName = String(this.form.controls.lastName.value ?? '').trim();
      const patientName = `${patientFirstName} ${patientLastName}`.trim();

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

  /** Soumission au clavier (touche Entrée) : enregistre la fiche sans ouvrir de consultation. */
  /** Rouvre l'étape portée par l'URL, si l'étape 1 (obligatoire) est déjà remplie. */
  private applyStepFromUrl(): void {
    const step = this.initialStepFromUrl;
    if (!Number.isInteger(step) || step < 2 || step > 4 || !this.step1Valid()) {
      return;
    }
    this.currentStep.set(step as WizardStep);
    if (step === 2) {
      void this.refreshRelatedContactCards();
    }
  }

  async submit(): Promise<void> {
    await this.finish(false);
  }

  /**
   * Enregistre la fiche, puis ouvre soit la fiche du patient, soit directement
   * l'écran de consultation (le même que pour toutes les consultations suivantes).
   */
  async finish(startConsultation: boolean): Promise<void> {
    if (this.isSaving() || !this.ensureStep1Valid()) {
      return;
    }
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.errorMessage.set(
        this.form.controls.email.invalid
          ? 'L\'adresse e-mail (étape « Coordonnées ») n\'est pas valide. Corrigez-la ou videz le champ.'
          : 'Un champ est trop long ou mal rempli. Vérifiez votre saisie.'
      );
      if (this.form.controls.email.invalid) {
        this.currentStep.set(2);
        this.focusField('email');
      }
      return;
    }

    this.isSaving.set(true);
    this.errorMessage.set('');

    try {
      const created = await this.api.createPatient({ ...this.buildPatientPayload(), officeId: this.authService.activeOfficeId() });
      this.draftClosed = true;
      this.clearLocalDraft();
      const patientId = created.patient.id;
      if (startConsultation && this.canStartConsultation()) {
        await this.router.navigate(['/patients', patientId, 'consultations', 'nouvelle'], { queryParams: { premiere: 1 } });
      } else {
        await this.router.navigate(['/patients', patientId], { queryParams: { nouveau: 1 } });
      }
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 403) {
        this.errorMessage.set('Votre compte n\'a pas le droit de créer un patient.');
      } else {
        this.errorMessage.set('La fiche n\'a pas pu être enregistrée. Vérifiez votre connexion, puis réessayez.');
      }
      this.isSaving.set(false);
    }
  }

  async cancelCreation(): Promise<void> {
    // Annuler efface le brouillon : on demande confirmation dès qu'il y a quelque chose à perdre.
    const hasEntry = this.form.dirty || this.lastDraftSavedAt() !== null;
    if (hasEntry && !window.confirm('Abandonner cette fiche ?\n\nTout ce que vous avez saisi sera effacé.')) return;
    this.draftClosed = true;
    this.clearLocalDraft();
    try {
      await this.api.deleteNewPatientDraft();
    } catch {
      // Ignore remote cleanup failures; local draft is already cleared.
    }
    await this.router.navigateByUrl('/patients');
  }

  private async searchRelatedPatients(term: string): Promise<void> {
    const requestId = ++this.relatedSearchRequestId;

    try {
      const patients = await this.api.getPatients(term);
      if (requestId !== this.relatedSearchRequestId) {
        return;
      }

      const selectedIds = new Set(this.selectedRelatedPatients().map((item) => item.id));
      this.relatedSearchResults.set(patients.filter((item) => !selectedIds.has(item.id)).slice(0, 8));
    } catch {
      if (requestId !== this.relatedSearchRequestId) {
        return;
      }
      this.relatedSearchResults.set([]);
    } finally {
      if (requestId === this.relatedSearchRequestId) {
        this.isSearchingRelated.set(false);
      }
    }
  }

  private async refreshRelatedContactCards(): Promise<void> {
    const related = this.selectedRelatedPatients();
    if (related.length === 0) {
      this.relatedContactCards.set([]);
      return;
    }

    const candidates = await this.loadParentPrefillCandidates(related);
    const cards = candidates.filter((candidate) =>
      this.parentPrefillFields.some((field) => candidate.contacts[field].trim().length > 0)
    );
    this.relatedContactCards.set(cards);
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

  private async searchReferredBySuggestions(term: string): Promise<void> {
    const requestId = ++this.referredBySearchRequestId;
    try {
      const referrals = await this.api.getPatientReferralSuggestions(term);
      if (requestId !== this.referredBySearchRequestId) {
        return;
      }

      this.referredBySuggestions.set(referrals.slice(0, 8));
    } catch {
      if (requestId !== this.referredBySearchRequestId) {
        return;
      }
      this.referredBySuggestions.set([]);
    } finally {
      if (requestId === this.referredBySearchRequestId) {
        this.isSearchingReferredBy.set(false);
      }
    }
  }

  private syncRelatedPeopleField(): void {
    this.form.controls.relatedPeople.setValue(unlinkedRelatedText(this.selectedRelatedPatients()));
  }

  private async prefillCoordinatesFromRelatedParentsIfNeeded(): Promise<void> {
    if (!this.isMinorPatient() || this.selectedRelatedPatients().length === 0) {
      return;
    }

    const candidates = await this.loadParentPrefillCandidates(this.selectedRelatedPatients());
    if (candidates.length === 0) {
      return;
    }

    if (candidates.length === 1) {
      this.applyParentCandidateCoordinates(candidates[0], true);
      return;
    }

    this.parentPrefillCandidates.set(candidates);
    this.parentPrefillSelections.set(this.buildDefaultParentPrefillSelections(candidates));
    this.isParentPrefillModalOpen.set(true);
  }

  private async loadParentPrefillCandidates(relatedPatients: Patient[]): Promise<ParentPrefillCandidate[]> {
    const candidates: ParentPrefillCandidate[] = [];

    for (const relatedPatient of relatedPatients) {
      try {
        const detail = await this.api.getPatientDetail(relatedPatient.id);
        candidates.push(this.mapParentPrefillCandidate(detail));
      } catch {
        // Ignore unavailable related profile details.
      }
    }

    return candidates;
  }

  private mapParentPrefillCandidate(detail: PatientDetail): ParentPrefillCandidate {
    return {
      id: detail.id,
      fullName: detail.fullName,
      contacts: {
        mobilePhone: String(detail.mobilePhone ?? '').trim(),
        landlinePhone: String(detail.landlinePhone ?? '').trim(),
        email: String(detail.email ?? '').trim(),
        address1: String(detail.address1 ?? '').trim(),
        address2: String(detail.address2 ?? '').trim(),
        postalCode: String(detail.postalCode ?? '').trim(),
        city: String(detail.city ?? '').trim(),
        country: String(detail.country ?? '').trim()
      }
    };
  }

  private applyParentCandidateCoordinates(candidate: ParentPrefillCandidate, onlyIfCurrentFieldEmpty: boolean): void {
    for (const field of parentContactFields) {
      const current = String(this.form.controls[field].value ?? '').trim();
      if (onlyIfCurrentFieldEmpty && current) {
        continue;
      }

      const next = candidate.contacts[field].trim();
      if (!next) {
        continue;
      }

      this.form.controls[field].setValue(next);
    }
  }

  private buildDefaultParentPrefillSelections(candidates: ParentPrefillCandidate[]): Record<ParentContactField, string> {
    const selections = this.createEmptyParentPrefillSelections();

    for (const field of parentContactFields) {
      const fromFirst = candidates[0]?.contacts[field].trim() ?? '';
      if (fromFirst) {
        selections[field] = fromFirst;
        continue;
      }

      const fromAny = candidates.find((candidate) => candidate.contacts[field].trim())?.contacts[field].trim() ?? '';
      selections[field] = fromAny;
    }

    return selections;
  }

  private createEmptyParentPrefillSelections(): Record<ParentContactField, string> {
    return {
      mobilePhone: '',
      landlinePhone: '',
      email: '',
      address1: '',
      address2: '',
      postalCode: '',
      city: '',
      country: ''
    };
  }

  private computeAgeFromIsoDate(isoDate: string): number | null {
    if (!isoDate) {
      return null;
    }

    const birth = new Date(isoDate);
    if (Number.isNaN(birth.getTime())) {
      return null;
    }

    const now = new Date();
    let age = now.getFullYear() - birth.getFullYear();
    const monthDiff = now.getMonth() - birth.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) {
      age -= 1;
    }

    return age >= 0 ? age : null;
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

  private syncMedicalHistoryFromAntecedents(): void {
    const serialized = this.antecedentItems().map((item) => ({
      datePrecision: item.precision,
      date: item.dateDisplay,
      category: item.category,
      description: item.description,
      important: item.important
    }));

    this.form.controls.medicalHistory.setValue(JSON.stringify(serialized));
  }

  private restoreRelatedPatientsFromDraft(payload: unknown): void {
    const people = (payload as { relatedPatients?: RelatedPatient[] } | null)?.relatedPatients;
    const defaults = { phone: '', lastVisit: '', city: '', consultationCount: 0, sex: 'Non renseigne' as const, age: null };
    this.selectedRelatedPatients.set(Array.isArray(people) ? people.filter((person) => person?.id > 0 && person.fullName).map((person) => ({ ...defaults, ...person })) : []);
  }

  private async loadDraft(): Promise<void> {
    let loadedFromApi = false;

    try {
      const draft = await this.api.getNewPatientDraft();
      if (!draft) {
        throw new Error('no-remote-draft');
      }

      loadedFromApi = true;

      const safeStep = draft.step >= 1 && draft.step <= 4 ? draft.step : 1;
      this.currentStep.set(safeStep as WizardStep);
      this.form.patchValue({ ...draft.payload, isDeceased: false, consultationNote: '' });
      this.restoreRelatedPatientsFromDraft(draft.payload);
      this.primaryDoctorSearch.set(String(draft.payload.primaryDoctor ?? ''));
      this.updateLocationSuggestions(
        String(draft.payload.postalCode ?? ''),
        String(draft.payload.city ?? '')
      );

      this.restoreAntecedentsFromMedicalHistory(draft.payload.medicalHistory);

      const updatedAtMs = Number(new Date(String(draft.updatedAt ?? '').replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, '$1T$2Z')));
      if (!Number.isNaN(updatedAtMs)) {
        this.lastDraftSavedAt.set(updatedAtMs);
        this.draftSaveState.set('saved');
      }
    } catch {
      if (!loadedFromApi) {
        this.loadLocalDraft();
      }
    }
  }

  private restoreAntecedentsFromMedicalHistory(raw: string): void {
    const text = String(raw ?? '').trim();
    if (!text) {
      return;
    }

    try {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        return;
      }

      const items: AntecedentItem[] = [];
      for (const entry of parsed) {
        const precision =
          entry?.datePrecision === 'year' || entry?.datePrecision === 'month' || entry?.datePrecision === 'date'
            ? (entry.datePrecision as AntecedentPrecision)
            : 'date';

        const dateDisplay = typeof entry?.date === 'string' ? entry.date.trim() : '';
        const category = typeof entry?.category === 'string' ? entry.category.trim() : '';
        const description = typeof entry?.description === 'string' ? entry.description.trim() : '';
        const important = Boolean(entry?.important);

        if (!dateDisplay || !category) {
          continue;
        }

        const sortKey = this.buildAntecedentSortKey(precision, dateDisplay);
        if (sortKey === null) {
          continue;
        }

        items.push({
          id: this.antecedentIdSequence++,
          precision,
          dateDisplay,
          sortKey,
          category,
          description,
          important
        });

        this.ensureAntecedentOption(category);
      }

      if (items.length) {
        this.antecedentItems.set(items.sort((a, b) => b.sortKey - a.sortKey));
      }
    } catch {
      // Keep legacy text value if not JSON.
    }
  }

  private async persistDraft(options?: { isAutoSave?: boolean; isManualSave?: boolean }): Promise<void> {
    const isAutoSave = options?.isAutoSave === true;
    const isManualSave = options?.isManualSave === true;

    if (this.isPersistingDraft) {
      this.pendingDraftSave = true;
      if (isManualSave) {
        this.pendingManualDraftSave = true;
      }
      return;
    }

    this.isPersistingDraft = true;
    this.draftSaveState.set('saving');
    try {
      const payload = this.buildPatientPayload();
      await this.api.saveNewPatientDraft(this.currentStep(), payload);
      this.saveLocalDraft(this.currentStep(), payload);
      this.lastDraftSavedAt.set(Date.now());
      this.draftSaveState.set('saved');
      if (isManualSave) {
        this.showDraftToast('Brouillon patient sauvegardé', { force: true });
      } else if (isAutoSave) {
        this.showDraftToast('Brouillon patient sauvegardé automatiquement');
      } else {
        this.showDraftToast('Brouillon patient sauvegardé');
      }
    } catch {
      const payload = this.buildPatientPayload();
      const localSaved = this.saveLocalDraft(this.currentStep(), payload);
      if (localSaved) {
        this.lastDraftSavedAt.set(Date.now());
        this.draftSaveState.set('saved');
        if (isManualSave) {
          this.showDraftToast('Brouillon patient sauvegardé', { force: true });
        } else if (isAutoSave) {
          this.showDraftToast('Brouillon patient sauvegardé automatiquement');
        } else {
          this.showDraftToast('Brouillon patient sauvegardé');
        }
      } else {
        this.draftSaveState.set('error');
      }
    } finally {
      this.isPersistingDraft = false;
      if (this.pendingDraftSave) {
        const replayAsManual = this.pendingManualDraftSave;
        this.pendingDraftSave = false;
        this.pendingManualDraftSave = false;
        void this.persistDraft(replayAsManual ? { isManualSave: true } : undefined);
      }
    }
  }

  private showDraftToast(message: string, options?: { force?: boolean }): void {
    const now = Date.now();
    const force = options?.force === true;
    if (!force && now - this.draftToastLastShownAt < 15000) {
      return;
    }

    this.draftToastLastShownAt = now;
    this.draftToastMessage.set(message);
    this.draftToastVisible.set(true);

    this.clearDraftToastTimer();
    this.draftToastHideTimer = setTimeout(() => {
      this.draftToastVisible.set(false);
      this.draftToastHideTimer = null;
    }, 2600);
  }

  private clearDraftToastTimer(): void {
    if (this.draftToastHideTimer !== null) {
      clearTimeout(this.draftToastHideTimer);
      this.draftToastHideTimer = null;
    }
  }

  private loadLocalDraft(): void {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      const raw = window.localStorage.getItem(LOCAL_DRAFT_KEY);
      if (!raw) {
        return;
      }

      const parsed = JSON.parse(raw) as {
        step?: number;
        payload?: Record<string, unknown>;
        updatedAt?: number;
      };

      if (!parsed.payload) {
        return;
      }

      const safeStep = (parsed.step ?? 1) >= 1 && (parsed.step ?? 1) <= 4 ? (parsed.step as number) : 1;
      const payload = parsed.payload as typeof this.form.value;

      this.currentStep.set(safeStep as WizardStep);
      this.form.patchValue({ ...payload, isDeceased: false, consultationNote: '' });
      this.restoreRelatedPatientsFromDraft(parsed.payload);
      this.primaryDoctorSearch.set(String(payload.primaryDoctor ?? ''));
      this.updateLocationSuggestions(String(payload.postalCode ?? ''), String(payload.city ?? ''));

      this.restoreAntecedentsFromMedicalHistory(String(payload.medicalHistory ?? ''));

      if (typeof parsed.updatedAt === 'number') {
        this.lastDraftSavedAt.set(parsed.updatedAt);
        this.draftSaveState.set('saved');
      }
    } catch {
      // Ignore malformed local draft.
    }
  }

  private saveLocalDraft(step: number, payload: object): boolean {
    if (typeof window === 'undefined') {
      return false;
    }

    try {
      // Exclude sensitive PII fields that must not be persisted in plain-text browser storage.
      // socialSecurityNumber (NIR) is a health-linked identifier — never cache it locally.
      const { socialSecurityNumber, ...safePayload } = payload as Record<string, unknown>;
      window.localStorage.setItem(
        LOCAL_DRAFT_KEY,
        JSON.stringify({
          step,
          payload: safePayload,
          updatedAt: Date.now()
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  private clearLocalDraft(): void {
    if (typeof window === 'undefined') {
      return;
    }

    try {
      window.localStorage.removeItem(LOCAL_DRAFT_KEY);
    } catch {
      // Ignore storage failures.
    }
  }

  private buildPatientPayload(): CreatePatientPayload {
    const raw = this.form.getRawValue();

    return {
      ...raw,
      // Fiches entières : le brouillon s'en sert pour réafficher les proches (le serveur ne garde que numéro et lien).
      relatedPatients: this.selectedRelatedPatients().filter((person) => person.id > 0).map((person) => ({ ...person, relation: String(person.relation ?? '').trim() })),
      isDeceased: false,
      consultationNote: ''
    };
  }


  private async loadAntecedentTypes(): Promise<void> {
    try {
      const fromApi = await this.api.getAntecedentTypes();
      if (!fromApi.length) {
        return;
      }

      this.antecedentCategoryOptions.set(
        [...new Set(fromApi.map((item) => item.trim()).filter(Boolean))].sort((a, b) =>
          a.localeCompare(b, 'fr', { sensitivity: 'base' })
        )
      );
    } catch {
      // Keep default options if endpoint fails.
    }
  }

  private ensureAntecedentOption(value: string): void {
    const normalized = value.trim();
    if (!normalized) {
      return;
    }

    this.antecedentCategoryOptions.update((items) => {
      if (items.some((item) => item.localeCompare(normalized, 'fr', { sensitivity: 'base' }) === 0)) {
        return items;
      }

      return [...items, normalized].sort((a, b) =>
        a.localeCompare(b, 'fr', { sensitivity: 'base' })
      );
    });
  }

  private async loadLocationPairs(): Promise<void> {
    try {
      const pairs = await this.api.getPatientLocations();
      this.locationPairs.set(pairs);
      this.updateLocationSuggestions(this.form.controls.postalCode.value, this.form.controls.city.value);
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
      const postal = pair.postalCode.toLowerCase();
      const cityName = pair.city.toLowerCase();
      return (!postalQuery || postal.includes(postalQuery)) && (!cityQuery || cityName.includes(cityQuery));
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

    const currentCity = this.form.controls.city.value.trim().toLowerCase();
    if (exactMatches.some((pair) => pair.city.toLowerCase() === currentCity)) {
      return;
    }

    this.isSynchronizingLocationFields = true;
    this.form.controls.city.setValue(exactMatches[0].city);
    this.isSynchronizingLocationFields = false;
    this.updateLocationSuggestions(this.form.controls.postalCode.value, this.form.controls.city.value);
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

    const currentPostalCode = this.form.controls.postalCode.value.trim().toLowerCase();
    if (exactMatches.some((pair) => pair.postalCode.toLowerCase() === currentPostalCode)) {
      return;
    }

    this.isSynchronizingLocationFields = true;
    this.form.controls.postalCode.setValue(exactMatches[0].postalCode);
    this.isSynchronizingLocationFields = false;
    this.updateLocationSuggestions(this.form.controls.postalCode.value, this.form.controls.city.value);
  }
}
