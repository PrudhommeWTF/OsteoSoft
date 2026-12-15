import { Patient } from './api.types';

/** Proche d'un patient, avec le lien saisi librement (« mère », « conjoint »…). */
export type RelatedPatient = Patient & { relation?: string };

// Un proche s'écrit « NOM Prénom » ou « NOM Prénom (lien) » dans le champ relatedPeople, séparé
// des autres par une virgule (même règle que server/index.mjs).

export function relatedEntryName(entry: string): string {
  return String(entry ?? '').replace(/\s*\([^()]*\)\s*$/, '').trim();
}

export function relatedEntryRelation(entry: string): string {
  return /\(([^()]*)\)\s*$/.exec(String(entry ?? ''))?.[1].trim() ?? '';
}

export function formatRelatedEntry(name: string, relation?: string): string {
  const cleanRelation = String(relation ?? '').replace(/[,()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return cleanRelation ? `${name} (${cleanRelation})` : name;
}

export function formatRelatedPeople(people: RelatedPatient[]): string {
  return people.map((person) => formatRelatedEntry(person.fullName, person.relation)).join(', ');
}
