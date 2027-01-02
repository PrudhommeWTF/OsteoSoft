export type AntecedentPrecision = 'date' | 'month' | 'year';

export type AntecedentDate = { precision: AntecedentPrecision; dateDisplay: string; sortKey: number };

/** Antécédent saisi dans la fenêtre à cocher, pas encore enregistré. */
export type NewAntecedent = AntecedentDate & { category: string; description: string; important: boolean };

export type AntecedentGroup = { title: string; labels: readonly string[] };

/**
 * Liste d'origine des lignes à cocher, par groupe ; chaque cabinet peut avoir la sienne (Paramètres). Le libellé est le type enregistré : il reprend les mots des antécédents
 * importés de WebOsteo pour que les statistiques ne comptent pas deux fois le même type. Un libellé
 * n'existe que dans un groupe, sinon la frise ne saurait pas lequel afficher.
 */
export const ANTECEDENT_GROUPS: readonly AntecedentGroup[] = [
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

/**
 * Groupe de chaque type d'antécédent (« tete » : Chirurgie). La liste d'origine sert de repli : un
 * antécédent déjà saisi garde son groupe quand le cabinet retire sa ligne.
 */
export function antecedentGroupIndex(groups: readonly AntecedentGroup[]): Map<string, string> {
  const index = new Map([...ANTECEDENT_GROUPS, ...groups].flatMap((group) => group.labels.map((label) => [antecedentKey(label), group.title] as const)));
  // WebOsteo a deux lignes « Psychologie », dans deux groupes : une fiche importée ne dit pas laquelle.
  index.delete('psychologie');
  return index;
}

/** Liste prête à enregistrer : textes nettoyés, lignes vides retirées. */
export function cleanAntecedentGroups(groups: readonly AntecedentGroup[]): AntecedentGroup[] {
  return groups.map((group) => ({ title: group.title.trim(), labels: group.labels.map((label) => label.trim()).filter(Boolean) }));
}

/** Ce qui empêche d'enregistrer la liste ; vide si tout va bien. */
export function antecedentGroupsError(groups: readonly AntecedentGroup[]): string {
  const groupOf = new Map<string, string>();
  for (const { title, labels } of cleanAntecedentGroups(groups)) {
    if (!title) return 'Chaque groupe d\'antécédents doit avoir un nom.';
    if (!labels.length) return `Le groupe « ${title} » n'a aucune ligne : ajoutez-en une, ou supprimez le groupe.`;
    for (const label of labels) {
      const other = groupOf.get(antecedentKey(label));
      if (other !== undefined) {
        return `« ${label} » est écrit deux fois (${other === title ? title : `${other} et ${title}`}). Précisez l'un des deux, par exemple « ${label} (${title.toLowerCase()}) ».`;
      }
      groupOf.set(antecedentKey(label), title);
    }
  }
  return '';
}

/** Valeur du sélecteur de date (AAAA, AAAA-MM ou AAAA-MM-JJ) ; vide : antécédent sans date, en fin de frise. */
export function antecedentDate(value: string | null): AntecedentDate {
  const [year, month, day] = (value ?? '').split('-');
  if (!year) return { precision: 'date', dateDisplay: '', sortKey: 0 };
  if (!month) return { precision: 'year', dateDisplay: year, sortKey: Number(year) * 10000 + 1231 };
  if (!day) return { precision: 'month', dateDisplay: `${month}/${year}`, sortKey: Number(year) * 10000 + Number(month) * 100 + 31 };
  return { precision: 'date', dateDisplay: `${day}/${month}/${year}`, sortKey: Number(year) * 10000 + Number(month) * 100 + Number(day) };
}
