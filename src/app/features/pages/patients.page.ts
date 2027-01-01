import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { OfficeOption, Patient, Practitioner } from '../../core/api.types';
import { loadExcelJs, sanitizeCellValue } from '../../core/xlsx-export.utils';
import { DialogFocusDirective } from '../../core/dialog-focus.directive';
import { DateRangePickerComponent, DateRangeValue } from '../../shared/date-range-picker/date-range-picker.component';
import { DatePickerComponent } from '../../shared/date-picker/date-picker.component';
import { patientInitials } from '../../core/patient-name';

/**
 * Critères de la recherche avancée (repris de WebOsteo), sous les noms des paramètres
 * de GET /api/patients, qui sont aussi ceux de l'adresse de la page.
 */
export const PATIENT_FILTER_KEYS = [
  'sexe', 'ageMin', 'ageMax', 'naissance', 'nom', 'prenom', 'telephone', 'ville', 'cp', 'statut', 'envoyePar', 'medecin',
  'profession', 'loisirs', 'antecedent', 'motif', 'facture', 'praticien', 'consultDu', 'consultAu', 'decede', 'absent', 'nonExcuse', 'impaye'
] as const;
export type PatientFilterKey = (typeof PATIENT_FILTER_KEYS)[number];
export type PatientFilters = Record<PatientFilterKey, string>;
const EMPTY_FILTERS = Object.fromEntries(PATIENT_FILTER_KEYS.map((key) => [key, ''])) as PatientFilters;

type TextFilter = { key: PatientFilterKey; label: string; inputMode?: string };
const TEXT_FILTER_GROUPS: Record<'identity' | 'contact' | 'record' | 'consultation', TextFilter[]> = {
  identity: [{ key: 'nom', label: 'Nom' }, { key: 'prenom', label: 'Prénom' }],
  contact: [{ key: 'telephone', label: 'Téléphone', inputMode: 'tel' }, { key: 'ville', label: 'Ville' }, { key: 'cp', label: 'Code postal', inputMode: 'numeric' }],
  record: [
    { key: 'envoyePar', label: 'Envoyé par' }, { key: 'medecin', label: 'Médecin' }, { key: 'profession', label: 'Profession' },
    { key: 'loisirs', label: 'Loisirs' }, { key: 'antecedent', label: 'Antécédent' }
  ],
  consultation: [{ key: 'motif', label: 'Motif de consultation' }, { key: 'facture', label: 'Numéro de facture' }]
};
const SEX_OPTIONS = [
  { code: 'N', label: 'Indéterminé', icon: 'fa-solid fa-question', colorClass: 'text-secondary' },
  { code: 'F', label: 'Femme', icon: 'fa-solid fa-venus', colorClass: 'text-danger' },
  { code: 'M', label: 'Homme', icon: 'fa-solid fa-mars', colorClass: 'text-primary' }
];
const MARITAL_OPTIONS = [
  { value: 'Celibataire', label: 'Célibataire' }, { value: 'Marie(e)', label: 'Marié(e)' }, { value: 'Pacse(e)', label: 'Pacsé(e)' },
  { value: 'Divorce(e)', label: 'Divorcé(e)' }, { value: 'Veuf(ve)', label: 'Veuf(ve)' }, { value: 'Non renseigne', label: 'Non renseigné' }
];
const SITUATION_FILTERS: TextFilter[] = [
  { key: 'decede', label: 'Patient décédé' }, { key: 'absent', label: 'Ayant manqué un rendez-vous' },
  { key: 'nonExcuse', label: 'Ayant manqué un rendez-vous, sans excuse notée' }, { key: 'impaye', label: 'Paiement en attente' }
];
const AGE_MAX = 120;
const frDate = (iso: string): string => iso.split('-').reverse().join('/');

type PatientSortKey = 'patient' | 'age' | 'derniere' | 'prochain';
const PATIENT_SORT_KEYS: PatientSortKey[] = ['patient', 'age', 'derniere', 'prochain'];
const DEFAULT_SORT: { key: PatientSortKey; desc: boolean } = { key: 'patient', desc: false };
type SortColumn = { key: PatientSortKey; label: string; css: string };

/** Valeur comparable d'une colonne, null si elle manque. La dernière visite arrive en jj/mm/aaaa. */
function sortValue(patient: Patient, key: Exclude<PatientSortKey, 'patient'>): number | string | null {
  if (key === 'age') return patient.age ?? null;
  if (key === 'prochain') return patient.nextAppointment || null;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(patient.lastVisit ?? '');
  return match ? `${match[3]}-${match[2]}-${match[1]}` : null;
}

@Component({
  selector: 'app-patients-page',
  imports: [RouterLink, ReactiveFormsModule, NgTemplateOutlet, DialogFocusDirective, DateRangePickerComponent, DatePickerComponent],
  templateUrl: './patients.page.html',
  styleUrl: './patients.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PatientsPage {
  private readonly api = inject(ApiService);
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private searchUrlTimer: ReturnType<typeof setTimeout> | null = null;

  readonly search = signal('');
  // Recherche avancée : panneau de critères en colonne à droite de la liste.
  readonly isFilterPanelOpen = signal(false);
  readonly filters = signal<PatientFilters>(EMPTY_FILTERS);
  readonly textFilterGroups = TEXT_FILTER_GROUPS;
  readonly sexOptions = SEX_OPTIONS;
  readonly maritalOptions = MARITAL_OPTIONS;
  readonly situationFilters = SITUATION_FILTERS;
  readonly ageMax = AGE_MAX;
  readonly practitioners = signal<Practitioner[]>([]);
  readonly birthDateCtrl = new FormControl<string | null>(null);
  readonly ageRange = computed(() => ({ min: Number(this.filters().ageMin || 0), max: Number(this.filters().ageMax || AGE_MAX) }));
  /** Critères actifs, affichés en étiquettes retirables au-dessus de la liste. */
  readonly activeChips = computed(() => {
    const f = this.filters();
    const chips: Array<{ keys: PatientFilterKey[]; label: string }> = [];
    if (f.sexe) chips.push({ keys: ['sexe'], label: SEX_OPTIONS.filter((o) => f.sexe.split(',').includes(o.code)).map((o) => o.label).join(', ') });
    if (f.ageMin || f.ageMax) chips.push({ keys: ['ageMin', 'ageMax'], label: `De ${f.ageMin || 0} à ${f.ageMax || AGE_MAX} ans` });
    if (f.naissance) chips.push({ keys: ['naissance'], label: `Né(e) le ${frDate(f.naissance)}` });
    for (const filter of Object.values(TEXT_FILTER_GROUPS).flat()) {
      if (f[filter.key]) chips.push({ keys: [filter.key], label: `${filter.label} : ${f[filter.key]}` });
    }
    if (f.statut) chips.push({ keys: ['statut'], label: MARITAL_OPTIONS.find((o) => o.value === f.statut)?.label ?? f.statut });
    if (f.praticien) {
      const practitioner = this.practitioners().find((p) => String(p.id) === f.praticien);
      chips.push({ keys: ['praticien'], label: `Consultation avec ${practitioner?.displayName ?? practitioner?.username ?? 'le praticien choisi'}` });
    }
    if (f.consultDu || f.consultAu) {
      const label = f.consultDu && f.consultAu ? `du ${frDate(f.consultDu)} au ${frDate(f.consultAu)}`
        : f.consultDu ? `depuis le ${frDate(f.consultDu)}` : `jusqu'au ${frDate(f.consultAu)}`;
      chips.push({ keys: ['consultDu', 'consultAu'], label: `Consultation ${label}` });
    }
    for (const filter of SITUATION_FILTERS) if (f[filter.key]) chips.push({ keys: [filter.key], label: filter.label });
    return chips;
  });
  readonly activeFilterCount = computed(() => this.activeChips().length);
  private filterTimer: ReturnType<typeof setTimeout> | null = null;
  private loadRequestId = 0;
  readonly pageSizeOptions = [10, 25, 50, 100];
  readonly pageSize = signal(25);
  readonly currentPage = signal(1);
  /** Tri du tableau : par nom de patient (A → Z) par défaut. */
  readonly sort = signal<{ key: PatientSortKey; desc: boolean }>(DEFAULT_SORT);
  /** Colonnes triables, avant et après la colonne Téléphone. */
  readonly sortColumnsBeforePhone: SortColumn[] = [{ key: 'patient', label: 'Patient·e', css: 'pat-col-patient' }, { key: 'age', label: 'Âge', css: 'pat-col-age' }];
  readonly sortColumnsAfterPhone: SortColumn[] = [{ key: 'derniere', label: 'Dernière visite', css: 'pat-col-visit' }, { key: 'prochain', label: 'Prochain rendez-vous', css: 'pat-col-next' }];
  readonly patients = signal<Patient[]>([]);
  // Affichage uniquement : évite de montrer « aucun patient » pendant le chargement
  readonly isLoading = signal(true);
  readonly selectedOfficeId = signal<number | null>(this.authService.activeOfficeId());
  readonly isAllOfficesOverride = signal(false);
  readonly officeOptions = computed<OfficeOption[]>(() => this.authService.offices());
  readonly canExportPatients = computed(() => this.authService.hasPermission('export-patient-list'));
  readonly canCreatePatient = computed(() => this.authService.hasPermission('create-patient-record'));
  readonly isExportModalOpen = signal(false);
  readonly isExportingPatients = signal(false);
  readonly exportPatientsError = signal('');
  private readonly activeOfficeSyncEffect = effect(() => {
    const activeOfficeId = this.authService.activeOfficeId();
    if (this.isAllOfficesOverride()) {
      return;
    }

    if (this.selectedOfficeId() === activeOfficeId) {
      return;
    }

    this.selectedOfficeId.set(activeOfficeId);
    void this.load();
  });

  constructor() {
    this.restoreFromUrl();
    inject(DestroyRef).onDestroy(() => {
      if (this.searchUrlTimer) clearTimeout(this.searchUrlTimer);
      if (this.filterTimer) clearTimeout(this.filterTimer);
    });
    this.birthDateCtrl.valueChanges.subscribe((value) => this.setFilter('naissance', value ?? ''));
    // Recherche partagée par un lien : le panneau s'ouvre sur ses critères.
    if (this.activeFilterCount() > 0) {
      this.openFilterPanel();
    }
    void this.load();
  }

  /**
   * État partageable dans l'adresse de la page : recherche (q), page, nombre de
   * lignes (parPage) et « tous les cabinets » (cabinet=tous). Un lien copié ou
   * le bouton Retour du navigateur retrouve ainsi la même liste.
   */
  private restoreFromUrl(): void {
    const params = this.route.snapshot.queryParamMap;
    this.search.set(params.get('q') ?? '');

    const size = Number(params.get('parPage'));
    if (this.pageSizeOptions.includes(size)) {
      this.pageSize.set(size);
    }

    const [sortKey, sortDir] = (params.get('tri') ?? '').split('-');
    if (PATIENT_SORT_KEYS.includes(sortKey as PatientSortKey)) {
      this.sort.set({ key: sortKey as PatientSortKey, desc: sortDir === 'desc' });
    }

    const page = Number(params.get('page'));
    if (Number.isInteger(page) && page > 1) {
      this.currentPage.set(page);
    }

    if (params.get('cabinet') === 'tous' && this.authService.offices().length > 1) {
      this.isAllOfficesOverride.set(true);
      this.selectedOfficeId.set(null);
    }

    const filters = { ...EMPTY_FILTERS };
    for (const key of PATIENT_FILTER_KEYS) filters[key] = (params.get(key) ?? '').slice(0, 120);
    this.filters.set(filters);
    this.birthDateCtrl.setValue(filters.naissance || null, { emitEvent: false });
  }

  private syncUrl(): void {
    // Ne jamais interrompre une navigation déjà lancée (clic sur un patient).
    if (this.router.currentNavigation()) {
      return;
    }

    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        q: this.search().trim() || null,
        page: this.currentPage() > 1 ? this.currentPage() : null,
        parPage: this.pageSize() !== 25 ? this.pageSize() : null,
        tri: this.sort().key === DEFAULT_SORT.key && !this.sort().desc ? null : `${this.sort().key}${this.sort().desc ? '-desc' : ''}`,
        cabinet: this.isAllOfficesOverride() ? 'tous' : null,
        ...Object.fromEntries(PATIENT_FILTER_KEYS.map((key) => [key, this.filters()[key] || null]))
      },
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
  }

  // Les critères avancés sont appliqués par le serveur ; la recherche par nom, ici, à la frappe.
  readonly filteredPatients = computed(() => {
    const query = this.search().trim().toLowerCase();
    if (!query) {
      return this.patients();
    }

    return this.patients().filter((patient) => patient.fullName.toLowerCase().includes(query));
  });

  toggleFilterPanel(): void {
    if (this.isFilterPanelOpen()) {
      this.isFilterPanelOpen.set(false);
    } else {
      this.openFilterPanel();
    }
  }

  private openFilterPanel(): void {
    this.isFilterPanelOpen.set(true);
    // Liste des praticiens pour « Ayant une consultation avec » ; sans droit, le critère est masqué.
    if (this.practitioners().length === 0) {
      this.api.getPractitioners().then((list) => this.practitioners.set(list), () => this.practitioners.set([]));
    }
  }

  /** Un critère change : la liste est rechargée après une courte pause, pas à chaque lettre. */
  setFilter(key: PatientFilterKey, value: string): void {
    if (this.filters()[key] === value) return;
    this.filters.update((current) => ({ ...current, [key]: value }));
    this.scheduleFilterReload();
  }

  private scheduleFilterReload(): void {
    this.currentPage.set(1);
    if (this.filterTimer) clearTimeout(this.filterTimer);
    this.filterTimer = setTimeout(() => {
      this.syncUrl();
      void this.load();
    }, 300);
  }

  isSexChecked(code: string): boolean {
    const sexes = this.filters().sexe;
    return !sexes || sexes.split(',').includes(code);
  }

  /** Les trois cases cochées : pas de filtre. La dernière case cochée ne se décoche pas. */
  toggleSex(code: string): void {
    const checked = SEX_OPTIONS.map((o) => o.code).filter((c) => (c === code ? !this.isSexChecked(c) : this.isSexChecked(c)));
    if (checked.length === 0) return;
    this.setFilter('sexe', checked.length === SEX_OPTIONS.length ? '' : checked.join(','));
  }

  /** Curseurs d'âge : chaque borne reste du bon côté de l'autre. */
  setAge(bound: 'min' | 'max', raw: string): void {
    const { min, max } = this.ageRange();
    const value = Math.max(0, Math.min(AGE_MAX, Math.round(Number(raw) || 0)));
    if (bound === 'min') {
      const next = Math.min(value, max);
      this.setFilter('ageMin', next === 0 ? '' : String(next));
    } else {
      const next = Math.max(value, min);
      this.setFilter('ageMax', next === AGE_MAX ? '' : String(next));
    }
  }

  setConsultationRange(range: DateRangeValue): void {
    if (this.filters().consultDu === range.from && this.filters().consultAu === range.to) return;
    this.filters.update((current) => ({ ...current, consultDu: range.from, consultAu: range.to }));
    this.scheduleFilterReload();
  }

  removeChip(keys: PatientFilterKey[]): void {
    this.filters.update((current) => ({ ...current, ...Object.fromEntries(keys.map((key) => [key, ''])) }));
    if (keys.includes('naissance')) this.birthDateCtrl.setValue(null, { emitEvent: false });
    this.scheduleFilterReload();
  }

  resetFilters(): void {
    this.filters.set(EMPTY_FILTERS);
    this.birthDateCtrl.setValue(null, { emitEvent: false });
    this.scheduleFilterReload();
  }

  /** Liste triée ; les valeurs manquantes (âge, visite) restent en fin de liste dans les deux sens. */
  readonly sortedPatients = computed(() => {
    const { key, desc } = this.sort();
    const byName = (a: Patient, b: Patient) => a.fullName.localeCompare(b.fullName, 'fr', { sensitivity: 'base', numeric: true });
    return [...this.filteredPatients()].sort((a, b) => {
      if (key === 'patient') return desc ? byName(b, a) : byName(a, b);
      const va = sortValue(a, key);
      const vb = sortValue(b, key);
      if (va === null || vb === null) return va === vb ? byName(a, b) : va === null ? 1 : -1;
      const order = va < vb ? -1 : va > vb ? 1 : 0;
      return (desc ? -order : order) || byName(a, b);
    });
  });

  /** Clic sur un en-tête : trie par cette colonne, ou inverse l'ordre si elle est déjà triée. */
  toggleSort(key: PatientSortKey): void {
    this.sort.update((current) => ({ key, desc: current.key === key ? !current.desc : false }));
    this.currentPage.set(1);
    this.syncUrl();
  }

  sortIcon(key: PatientSortKey): string {
    const { key: active, desc } = this.sort();
    if (active !== key) return 'fa-solid fa-sort pat-sort-icon';
    return `fa-solid ${desc ? 'fa-sort-down' : 'fa-sort-up'} pat-sort-icon`;
  }

  sortLabel(key: PatientSortKey, label: string): string {
    const { key: active, desc } = this.sort();
    return active === key ? `${label}, trié par ordre ${desc ? 'décroissant' : 'croissant'}. Inverser le tri` : `Trier par ${label.toLowerCase()}`;
  }

  readonly totalPages = computed(() => Math.max(1, Math.ceil(this.filteredPatients().length / this.pageSize())));
  readonly safeCurrentPage = computed(() => Math.min(this.currentPage(), this.totalPages()));

  readonly paginationInfo = computed(() => {
    const total = this.filteredPatients().length;
    const size = this.pageSize();
    const page = this.safeCurrentPage();
    const from = total === 0 ? 0 : (page - 1) * size + 1;
    const to = Math.min(page * size, total);
    return { from, to, total };
  });

  readonly pagedPatients = computed(() => {
    const page = this.safeCurrentPage();
    const size = this.pageSize();
    return this.sortedPatients().slice((page - 1) * size, page * size);
  });

  setPageSize(size: number): void {
    this.pageSize.set(size);
    this.currentPage.set(1);
    this.syncUrl();
  }

  goToPrevPage(): void {
    const page = this.safeCurrentPage();
    if (page > 1) {
      this.currentPage.set(page - 1);
      this.syncUrl();
    }
  }

  goToNextPage(): void {
    const page = this.safeCurrentPage();
    if (page < this.totalPages()) {
      this.currentPage.set(page + 1);
      this.syncUrl();
    }
  }

  onSearch(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    const query = target?.value ?? '';
    this.search.set(query);
    this.currentPage.set(1);
    // Adresse mise à jour après une courte pause, pas à chaque lettre tapée.
    if (this.searchUrlTimer) clearTimeout(this.searchUrlTimer);
    this.searchUrlTimer = setTimeout(() => this.syncUrl(), 300);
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
      this.currentPage.set(1);
      this.syncUrl();
      await this.load();
      return;
    }

    this.isAllOfficesOverride.set(false);
    this.syncUrl();
    if (nextOfficeId === this.selectedOfficeId() && this.authService.activeOfficeId() === nextOfficeId) {
      return;
    }

    if (this.authService.activeOfficeId() === nextOfficeId) {
      this.selectedOfficeId.set(nextOfficeId);
      this.currentPage.set(1);
      await this.load();
      return;
    }

    this.authService.setActiveOfficeId(nextOfficeId);
  }

  getPatientInitials(fullName: string): string {
    return patientInitials(fullName);
  }

  sexIcon(sex: Patient['sex']): string | null {
    if (sex === 'Femme') return 'fa-solid fa-venus';
    if (sex === 'Homme') return 'fa-solid fa-mars';
    return null;
  }

  sexColorClass(sex: Patient['sex']): string {
    if (sex === 'Femme') return 'text-danger';
    if (sex === 'Homme') return 'text-primary';
    return 'text-secondary';
  }

  openExportModal(): void {
    this.exportPatientsError.set('');
    this.isExportModalOpen.set(true);
  }

  closeExportModal(): void {
    this.isExportModalOpen.set(false);
    this.isExportingPatients.set(false);
    this.exportPatientsError.set('');
  }

  async exportPatients(format: 'json' | 'excel'): Promise<void> {
    if (this.isExportingPatients()) {
      return;
    }

    this.isExportingPatients.set(true);
    this.exportPatientsError.set('');

    try {
      const rows = [...this.filteredPatients()].sort((a, b) => a.fullName.localeCompare(b.fullName, 'fr', { sensitivity: 'base' }));
      const exportedAt = new Date().toISOString();
      const fileDate = exportedAt.slice(0, 10);

      if (format === 'json') {
        const payload = {
          meta: {
            kind: 'patients-list-export',
            exportedAt,
            count: rows.length,
            query: this.search().trim()
          },
          patients: rows.map((patient) => ({
            id: patient.id,
            fullName: patient.fullName,
            phone: patient.phone,
            lastVisit: patient.lastVisit,
            sex: patient.sex,
            age: patient.age,
            consultationCount: patient.consultationCount
          }))
        };

        this.downloadBlob(
          new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' }),
          `patients-export-${fileDate}.json`
        );
      } else {
        const ExcelJS = await loadExcelJs();
        const sheetRows = rows.map((patient) => ({
          nom: sanitizeCellValue(patient.fullName),
          telephone: sanitizeCellValue(patient.phone),
          derniereVisite: sanitizeCellValue(patient.lastVisit),
          sexe: sanitizeCellValue(patient.sex),
          age: sanitizeCellValue(patient.age ?? ''),
          nombreConsultations: patient.consultationCount
        }));

        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Patients');
        if (sheetRows.length > 0) {
          worksheet.addRow(Object.keys(sheetRows[0]));
          sheetRows.forEach((row) => worksheet.addRow(Object.values(row)));
        }
        const buffer = await workbook.xlsx.writeBuffer();

        this.downloadBlob(
          new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
          `patients-export-${fileDate}.xlsx`
        );
      }

      this.closeExportModal();
    } catch {
      this.exportPatientsError.set('La liste n’a pas pu être téléchargée. Réessayez dans un instant.');
    } finally {
      this.isExportingPatients.set(false);
    }
  }

  private readonly DAY_NAMES = ['Dim.', 'Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.'];
  private readonly MONTH_NAMES = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

  formatNextAppointment(isoDate: string): string {
    const [y, m, d] = isoDate.split('-').map(Number);
    const appt = new Date(y, m - 1, d);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    if (appt.getTime() === today.getTime()) return 'Aujourd’hui';
    if (appt.getTime() === tomorrow.getTime()) return 'Demain';
    return `${this.DAY_NAMES[appt.getDay()]} ${appt.getDate()} ${this.MONTH_NAMES[appt.getMonth()]}`;
  }

  private downloadBlob(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = globalThis.document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  private async load(): Promise<void> {
    // Seule la dernière réponse compte : une réponse lente ne remplace pas une recherche plus récente.
    const requestId = ++this.loadRequestId;
    this.isLoading.set(true);
    try {
      const patients = await this.api.getPatients('', this.selectedOfficeId(), this.filters());
      if (requestId === this.loadRequestId) this.patients.set(patients);
    } finally {
      if (requestId === this.loadRequestId) this.isLoading.set(false);
    }
  }
}
