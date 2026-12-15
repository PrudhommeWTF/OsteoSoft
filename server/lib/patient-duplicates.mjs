// Détection des fiches patients en double (ou triple…) : même cabinet, même prénom et même date
// de naissance (le pivot), puis nom de famille et ville proches malgré les variantes de frappe.

import { UNDECIPHERED_NAME } from './patients.mjs';

/**
 * Tables dont les lignes suivent simplement la fiche lors d'une fusion (patient_id → fiche gardée).
 * Le test patient-duplicates-tables vérifie que toute table liée à une fiche est ici ou ci-dessous.
 */
export const MERGE_MOVED_TABLES = ['consultations', 'appointments', 'invoices', 'patient_documents', 'patient_payment_credits'];
/** Tables reprises à part par la fusion : antécédents sans doublon, liens de parenté dans les deux sens. */
export const MERGE_SPECIAL_TABLES = ['patient_antecedents', 'patient_relations'];

/**
 * Squelette d'un nom pour comparer des variantes de frappe : sans accents ni casse, sans espaces,
 * tirets ni apostrophes, lettres doublées réduites (« Le Gall » = « LEGAL »), « St » = « Saint ».
 * @param {unknown} value
 */
export function nameSkeleton(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\bste\b/g, 'sainte')
    .replace(/\bst\b/g, 'saint')
    .replace(/[^a-z0-9]/g, '')
    .replace(/(.)\1+/g, '$1');
}

/** Distance d'édition limitée à 1 : une lettre en plus, en moins ou changée. */
function withinOneEdit(/** @type {string} */ a, /** @type {string} */ b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/** Deux squelettes proches : identiques, ou une faute de frappe d'écart sur un nom d'au moins 5 lettres. */
function similar(/** @type {string} */ a, /** @type {string} */ b) {
  return a === b || (Math.min(a.length, b.length) >= 5 && withinOneEdit(a, b));
}

/**
 * Groupes de fiches qui semblent décrire la même personne. Une fiche sans date de naissance ou sans
 * prénom n'est jamais proposée : le nom seul ferait réunir des homonymes. Une fiche au nom illisible
 * (reprise WebOsteo) non plus : des personnes différentes partagent ce nom de remplacement, et
 * l'assistant de réconciliation s'en occupe. Une ville vide ne bloque
 * pas le rapprochement, mais le groupe est signalé « ville manquante ».
 * @param {Array<{ id: number, officeId: number | null, firstName: string, lastName: string, birthDate: string, city: string }>} people
 * @returns {Array<{ ids: number[], missingCity: boolean }>}
 */
export function findDuplicateGroups(people) {
  /** @type {Map<string, Array<{ id: number, name: string, city: string }>>} */
  const pivots = new Map();
  for (const person of people) {
    const firstName = nameSkeleton(person.firstName);
    const birthDate = String(person.birthDate ?? '').trim();
    if (!firstName || !birthDate || String(person.lastName ?? '').trim() === UNDECIPHERED_NAME) continue;
    const key = `${person.officeId ?? ''}|${firstName}|${birthDate}`;
    const bucket = pivots.get(key) ?? [];
    bucket.push({ id: person.id, name: nameSkeleton(person.lastName), city: nameSkeleton(person.city) });
    pivots.set(key, bucket);
  }

  /** @type {Array<{ ids: number[], missingCity: boolean }>} */
  const groups = [];
  for (const bucket of pivots.values()) {
    if (bucket.length < 2) continue;
    // Union-find : A ~ B et B ~ C réunissent A, B et C (triplons et plus).
    const parent = bucket.map((_, index) => index);
    const root = (/** @type {number} */ i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    const sameName = (/** @type {number} */ i, /** @type {number} */ j) => Boolean(bucket[i].name && bucket[j].name && similar(bucket[i].name, bucket[j].name));
    for (let i = 0; i < bucket.length; i += 1) {
      for (let j = i + 1; j < bucket.length; j += 1) {
        if (bucket[i].city && bucket[j].city && similar(bucket[i].city, bucket[j].city) && sameName(i, j)) parent[root(i)] = root(j);
      }
    }
    // Une fiche sans ville rejoint le groupe de ses homonymes, mais ne relie pas deux villes différentes.
    bucket.forEach((person, i) => {
      if (person.city) return;
      const known = new Set(bucket.flatMap((other, j) => (other.city && sameName(i, j) ? [root(j)] : [])));
      if (known.size > 1) return;
      for (const r of known) parent[root(i)] = r;
      bucket.forEach((other, j) => { if (j !== i && !other.city && sameName(i, j)) parent[root(i)] = root(j); });
    });
    /** @type {Map<number, typeof bucket>} */
    const clusters = new Map();
    bucket.forEach((person, index) => clusters.set(root(index), [...(clusters.get(root(index)) ?? []), person]));
    for (const members of clusters.values()) {
      if (members.length < 2) continue;
      groups.push({ ids: members.map((m) => m.id).sort((x, y) => x - y), missingCity: members.some((m) => !m.city) });
    }
  }
  return groups;
}
