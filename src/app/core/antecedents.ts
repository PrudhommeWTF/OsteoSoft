export type AntecedentPrecision = 'date' | 'month' | 'year';

export type AntecedentDate = { precision: AntecedentPrecision; dateDisplay: string; sortKey: number };

/** Antécédent saisi dans la fenêtre à cocher, pas encore enregistré. */
export type NewAntecedent = AntecedentDate & { category: string; description: string; important: boolean };

/**
 * Lignes à cocher, par groupe. Le libellé est le type enregistré : il reprend les mots des antécédents
 * importés de WebOsteo pour que les statistiques ne comptent pas deux fois le même type. Un libellé
 * n'existe que dans un groupe, sinon la frise ne saurait pas lequel afficher.
 */
export const ANTECEDENT_GROUPS: ReadonlyArray<{ title: string; labels: readonly string[] }> = [
  { title: 'Ostéopathie', labels: ['Autre ostéopathe vu', 'Type de pratique', 'Traitements'] },
  { title: 'Actuellement', labels: ['Maladie', 'Psychologie (actuellement)', 'Traitement médical', 'Kinésithérapie', 'Douleur chronique'] },
  { title: 'Antécédents médicaux', labels: ['Allergie', 'TTT longue durée', 'TTT ponctuel', 'Hospitalisation', 'Hernie', 'Psychologie', 'Autre antécédent médical'] },
  { title: 'Traumatismes', labels: ['Entorse', 'Fracture', 'Luxation', 'ACC voiture', 'AVP', 'Chutes', 'Autre traumatisme'] },
  { title: 'Chirurgie', labels: ['Orthopédique', 'Tête', 'Thorax', 'Abdomen', 'Gynéco/uro', 'ORL', 'Césarienne'] },
  { title: 'Antécédents familiaux', labels: ['Décès', 'Accouchements', 'Autre antécédent familial'] },
  { title: 'Imagerie', labels: ['Radiographie', 'IRM', 'Scanner', 'Echographie'] },
  { title: 'Bilans', labels: ['Ophtalmologique', 'Sanguin', 'Podologique', 'Orthoptique'] }
];

/** Forme de comparaison d'un type : sans accent ni majuscule. */
export function antecedentKey(category: string): string {
  return category.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

const GROUP_BY_KEY = new Map(
  ANTECEDENT_GROUPS.flatMap((group) => group.labels.map((label) => [antecedentKey(label), group.title] as const))
);
// WebOsteo a deux lignes « Psychologie », dans deux groupes : une fiche importée ne dit pas laquelle.
GROUP_BY_KEY.delete('psychologie');

/** Groupe d'un type d'antécédent (« Tête » : Chirurgie), vide s'il n'est pas dans la liste. */
export function antecedentGroupOf(category: string): string {
  return GROUP_BY_KEY.get(antecedentKey(category)) ?? '';
}

/** Valeur du sélecteur de date (AAAA, AAAA-MM ou AAAA-MM-JJ) ; vide : antécédent sans date, en fin de frise. */
export function antecedentDate(value: string | null): AntecedentDate {
  const [year, month, day] = (value ?? '').split('-');
  if (!year) return { precision: 'date', dateDisplay: '', sortKey: 0 };
  if (!month) return { precision: 'year', dateDisplay: year, sortKey: Number(year) * 10000 + 1231 };
  if (!day) return { precision: 'month', dateDisplay: `${month}/${year}`, sortKey: Number(year) * 10000 + Number(month) * 100 + 31 };
  return { precision: 'date', dateDisplay: `${day}/${month}/${year}`, sortKey: Number(year) * 10000 + Number(month) * 100 + Number(day) };
}
