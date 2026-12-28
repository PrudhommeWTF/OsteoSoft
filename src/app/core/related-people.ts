import { Patient, PatientDetail } from './api.types';

/**
 * Proche d'un patient, avec le lien saisi librement (« mère », « conjoint »…). Un numéro positif
 * est une fiche liée ; un numéro négatif, un proche seulement écrit en texte (homonyme ou personne
 * sans fiche, repris d'avant les liens par fiche), à relier à la main.
 */
export type RelatedPatient = Patient & { relation?: string };

export type RelatedPatientLink = { id: number; relation: string };

// Texte d'ancien format : « NOM Prénom » ou « NOM Prénom (lien) », séparés par une virgule
// (même règle que server/index.mjs).

export function relatedEntryName(entry: string): string {
  return String(entry ?? '').replace(/\s*\([^()]*\)\s*$/, '').trim();
}

export function relatedEntryRelation(entry: string): string {
  return /\(([^()]*)\)\s*$/.exec(String(entry ?? ''))?.[1].trim() ?? '';
}

function formatRelatedEntry(name: string, relation?: string): string {
  const cleanRelation = String(relation ?? '').replace(/[,()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return cleanRelation ? `${name} (${cleanRelation})` : name;
}

const emptyPatient = { phone: '', lastVisit: '', city: '', consultationCount: 0 };

/** Proches d'une fiche : ceux liés par fiche, puis ceux seulement écrits en texte. */
export function relatedPatientsOf(patient: Pick<PatientDetail, 'relatedPatients' | 'relatedPeople'>): RelatedPatient[] {
  const linked = (patient.relatedPatients ?? []).map((person) => ({ ...emptyPatient, ...person }));
  const written = String(patient.relatedPeople ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .map((entry, index) => ({
      ...emptyPatient,
      id: -(index + 1),
      fullName: relatedEntryName(entry),
      relation: relatedEntryRelation(entry),
      sex: 'Non renseigne' as const,
      age: null
    }));
  return [...linked, ...written];
}

/** Proches liés par fiche, à enregistrer. */
export function relatedPatientLinks(people: RelatedPatient[]): RelatedPatientLink[] {
  return people.filter((person) => person.id > 0).map((person) => ({ id: person.id, relation: String(person.relation ?? '').trim() }));
}

/** Proches seulement écrits en texte, à garder tels quels. */
export function unlinkedRelatedText(people: RelatedPatient[]): string {
  return people.filter((person) => person.id <= 0).map((person) => formatRelatedEntry(person.fullName, person.relation)).join(', ');
}
