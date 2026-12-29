import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';

import { ApiService } from '../../core/api.service';
import { apiErrorMessage } from '../../core/system-update.service';
import type { PatientDetail, PatientDuplicate, PatientDuplicateGroup, UpdatePatientPayload } from '../../core/api.types';

type MergeField = keyof UpdatePatientPayload & keyof PatientDetail;

/**
 * Champs repris lors d'une fusion. Les textes longs sont mis bout à bout (séparés par `join`) plutôt
 * que choisis. Les antécédents n'y sont pas : le serveur les déplace en lignes, sans doublon.
 */
const MERGE_FIELDS: Array<{ key: MergeField; label: string; long?: number; join?: string }> = [
  { key: 'lastName', label: 'Nom' },
  { key: 'firstName', label: 'Prénom' },
  { key: 'sex', label: 'Sexe' },
  { key: 'birthDate', label: 'Date de naissance' },
  { key: 'mobilePhone', label: 'Téléphone portable' },
  { key: 'landlinePhone', label: 'Téléphone fixe' },
  { key: 'email', label: 'E-mail' },
  { key: 'address1', label: 'Adresse' },
  { key: 'address2', label: 'Complément d’adresse' },
  { key: 'postalCode', label: 'Code postal' },
  { key: 'city', label: 'Ville' },
  { key: 'country', label: 'Pays' },
  { key: 'maritalStatus', label: 'Situation familiale' },
  { key: 'childrenCount', label: 'Nombre d’enfants' },
  { key: 'occupationOrSchool', label: 'Profession ou école' },
  { key: 'hobbies', label: 'Loisirs' },
  { key: 'primaryDoctor', label: 'Médecin traitant' },
  { key: 'socialSecurityNumber', label: 'N° de sécurité sociale' },
  { key: 'insuranceNumber', label: 'Mutuelle' },
  { key: 'referredBy', label: 'Envoyé par' },
  { key: 'manualPreference', label: 'Latéralité' },
  { key: 'generalRemarks', label: 'Remarques générales', long: 5000 },
  { key: 'antecedentRemarks', label: 'Remarques sur les antécédents', long: 5000 },
  { key: 'relatedPeople', label: 'Proches sans fiche', long: 1000, join: ', ' }
];

const isEmpty = (value: unknown): boolean => value == null || value === 0 || value === 'Non renseigne' || String(value).trim() === '';

type Conflict = { key: MergeField; label: string; options: Array<{ patientId: number; value: string }> };

/** Fusion en cours sur un groupe : fiche gardée, fiches retenues, fiches complètes et choix par champ. */
type MergeState = {
  keepId: number;
  included: number[];
  details: PatientDetail[];
  choices: Partial<Record<MergeField, number>>;
  isSaving: boolean;
  error: string;
};

/**
 * Nettoyage des fiches patients en double : les fiches qui semblent décrire la même personne
 * sont montrées côte à côte ; l'utilisateur les laisse telles quelles ou les fusionne.
 */
@Component({
  selector: 'app-patient-duplicates-panel',
  standalone: true,
  imports: [DatePipe, RouterLink],
  templateUrl: './patient-duplicates-panel.html',
  styles: [`
    .dup-table th[scope="row"] { width: 11rem; font-weight: 500; color: var(--bs-secondary-color); }
    .dup-table td, .dup-table th { min-width: 11rem; }
    .dup-differs > * { --bs-table-bg: var(--bs-warning-bg-subtle); }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PatientDuplicatesPanel implements OnInit {
  private readonly api = inject(ApiService);

  readonly groups = signal<PatientDuplicateGroup[]>([]);
  readonly isLoading = signal(false);
  readonly error = signal('');
  readonly success = signal('');
  /** Fusion ouverte, par groupe (clé : numéros des fiches). */
  readonly merges = signal<Record<string, MergeState>>({});

  readonly rows: Array<{ label: string; value: (p: PatientDuplicate) => string }> = [
    { label: 'Nom', value: (p) => p.lastName },
    { label: 'Prénom', value: (p) => p.firstName },
    { label: 'Sexe', value: (p) => p.sex === 'Non renseigne' ? '' : p.sex },
    { label: 'Ville', value: (p) => [p.postalCode, p.city].filter(Boolean).join(' ') },
    { label: 'Téléphone', value: (p) => p.mobilePhone },
    { label: 'E-mail', value: (p) => p.email },
    { label: 'Séances', value: (p) => String(p.consultationCount) },
    { label: 'Dernière visite', value: (p) => p.lastVisit },
    { label: 'Fiche créée le', value: (p) => p.createdAt }
  ];

  ngOnInit(): void {
    void this.load();
  }

  groupKey(group: PatientDuplicateGroup): string {
    return group.patients.map((p) => p.id).join('-');
  }

  differs(group: PatientDuplicateGroup, value: (p: PatientDuplicate) => string): boolean {
    return new Set(group.patients.map((p) => value(p).trim().toLowerCase())).size > 1;
  }

  async load(): Promise<void> {
    this.isLoading.set(true);
    this.error.set('');
    try {
      this.groups.set(await this.api.getPatientDuplicates());
      this.merges.set({});
    } catch (error) {
      this.error.set(apiErrorMessage(error, 'Impossible de rechercher les doublons.'));
    } finally {
      this.isLoading.set(false);
    }
  }

  /** « Laisser tel quel » : le groupe disparaît de la liste jusqu'à la prochaine recherche. */
  leave(group: PatientDuplicateGroup): void {
    this.groups.update((groups) => groups.filter((g) => g !== group));
  }

  async startMerge(group: PatientDuplicateGroup): Promise<void> {
    const key = this.groupKey(group);
    // Fiche gardée proposée : celle qui a le plus de séances, puis la plus ancienne.
    const keep = [...group.patients].sort((a, b) => b.consultationCount - a.consultationCount || a.id - b.id)[0];
    this.setMerge(key, { keepId: keep.id, included: group.patients.map((p) => p.id), details: [], choices: {}, isSaving: true, error: '' });
    try {
      const details = await Promise.all(group.patients.map((p) => this.api.getPatientDetail(p.id)));
      this.patchMerge(key, { details, isSaving: false });
      this.resetChoices(key);
    } catch (error) {
      this.patchMerge(key, { isSaving: false, error: apiErrorMessage(error, 'Impossible d’ouvrir les fiches à fusionner.') });
    }
  }

  cancelMerge(group: PatientDuplicateGroup): void {
    this.merges.update(({ [this.groupKey(group)]: _, ...rest }) => rest);
  }

  setKeep(group: PatientDuplicateGroup, patientId: number): void {
    const key = this.groupKey(group);
    const state = this.merges()[key];
    this.patchMerge(key, { keepId: patientId, included: [...new Set([...state.included, patientId])] });
    this.resetChoices(key);
  }

  toggleIncluded(group: PatientDuplicateGroup, patientId: number, checked: boolean): void {
    const key = this.groupKey(group);
    const state = this.merges()[key];
    this.patchMerge(key, { included: checked ? [...state.included, patientId] : state.included.filter((id) => id !== patientId) });
    this.resetChoices(key);
  }

  choose(group: PatientDuplicateGroup, field: MergeField, patientId: number): void {
    const key = this.groupKey(group);
    this.patchMerge(key, { choices: { ...this.merges()[key].choices, [field]: patientId } });
  }

  /** Fiches retenues, la fiche gardée en premier. */
  private kept(state: MergeState): PatientDetail[] {
    return state.details
      .filter((d) => state.included.includes(d.id))
      .sort((a, b) => Number(b.id === state.keepId) - Number(a.id === state.keepId));
  }

  /** Champs dont les fiches retenues donnent des valeurs différentes. */
  conflicts(state: MergeState): Conflict[] {
    const kept = this.kept(state);
    return MERGE_FIELDS.filter((f) => !f.long).flatMap((field) => {
      const seen = new Set<string>();
      const options = kept
        .filter((d) => !isEmpty(d[field.key]))
        .map((d) => ({ patientId: d.id, value: String(d[field.key]).trim() }))
        .filter((o) => !seen.has(o.value.toLowerCase()) && Boolean(seen.add(o.value.toLowerCase())));
      return options.length > 1 ? [{ key: field.key, label: field.label, options }] : [];
    });
  }

  /** Textes longs qui seront mis bout à bout. */
  joinedTexts(state: MergeState): Array<{ label: string; text: string; tooLong: boolean }> {
    const kept = this.kept(state);
    return MERGE_FIELDS.filter((f) => f.long).flatMap((field) => {
      const text = this.joinText(kept, field);
      const parts = new Set(kept.map((d) => String(d[field.key] ?? '').trim()).filter(Boolean)).size;
      return parts > 1 ? [{ label: field.label, text, tooLong: text.length > (field.long ?? 0) }] : [];
    });
  }

  private joinText(kept: PatientDetail[], field: (typeof MERGE_FIELDS)[number]): string {
    return [...new Set(kept.map((d) => String(d[field.key] ?? '').trim()).filter(Boolean))].join(field.join ?? '\n\n');
  }

  patientName(state: MergeState, patientId: number): string {
    return state.details.find((d) => d.id === patientId)?.fullName ?? '';
  }

  private resetChoices(key: string): void {
    const state = this.merges()[key];
    // Par défaut, la valeur de la fiche gardée ; si elle est vide, la première trouvée.
    const choices = Object.fromEntries(this.conflicts(state).map((c) => [c.key, c.options[0].patientId]));
    this.patchMerge(key, { choices });
  }

  async applyMerge(group: PatientDuplicateGroup): Promise<void> {
    const key = this.groupKey(group);
    const state = this.merges()[key];
    const kept = this.kept(state);
    const mergeIds = kept.filter((d) => d.id !== state.keepId).map((d) => d.id);
    if (mergeIds.length === 0 || this.joinedTexts(state).some((t) => t.tooLong)) return;

    const payload: Record<string, unknown> = {};
    for (const field of MERGE_FIELDS) {
      if (field.long) {
        payload[field.key] = this.joinText(kept, field);
        continue;
      }
      const chosen = state.choices[field.key];
      const source = kept.find((d) => d.id === chosen) ?? kept.find((d) => !isEmpty(d[field.key])) ?? kept[0];
      payload[field.key] = source[field.key];
    }

    this.patchMerge(key, { isSaving: true, error: '' });
    try {
      // D'abord la fiche gardée complétée, puis le rattachement : un échec entre les deux ne perd rien.
      await this.api.updatePatient(state.keepId, payload as UpdatePatientPayload);
      await this.api.mergePatientDuplicates(state.keepId, mergeIds);
      const name = String(payload['lastName'] ?? '') + ' ' + String(payload['firstName'] ?? '');
      this.success.set(`${mergeIds.length + 1} fiches fusionnées dans celle de ${name.trim()}.`);
      this.cancelMerge(group);
      this.groups.update((groups) => groups.filter((g) => g !== group));
    } catch (error) {
      this.patchMerge(key, { isSaving: false, error: apiErrorMessage(error, 'La fusion a échoué : aucune séance n’a été déplacée.') });
    }
  }

  private setMerge(key: string, state: MergeState): void {
    this.merges.update((all) => ({ ...all, [key]: state }));
  }

  private patchMerge(key: string, patch: Partial<MergeState>): void {
    this.merges.update((all) => (all[key] ? { ...all, [key]: { ...all[key], ...patch } } : all));
  }
}
