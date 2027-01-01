/** Éléments de l'écran de consultation, dans l'ordre d'origine. Chaque personne peut le changer (Mon compte). */
export const CONSULTATION_BLOCKS = [
  { id: 'motifMainHtml', label: 'Motif principal' },
  { id: 'testsHtml', label: 'Examen clinique / Tests' },
  { id: 'dysfunctionHtml', label: 'Schéma dysfonctionnel' },
  { id: 'treatmentsHtml', label: 'Techniques réalisées' },
  { id: 'remarksHtml', label: 'Remarques' },
  { id: 'schemaHtml', label: 'Schéma corporel' }
] as const;

export type ConsultationBlockId = (typeof CONSULTATION_BLOCKS)[number]['id'];

export const DEFAULT_BLOCK_ORDER: readonly ConsultationBlockId[] = CONSULTATION_BLOCKS.map(({ id }) => id);

/**
 * Ordre à afficher : tous les éléments, une seule fois chacun, quel que soit l'ordre enregistré.
 * Un élément absent (ajouté dans une version suivante) se place après celui qui le précède à l'origine.
 */
export function completeBlockOrder(saved: readonly string[] | null | undefined): ConsultationBlockId[] {
  const order = [...new Set(saved ?? [])].filter((id): id is ConsultationBlockId => DEFAULT_BLOCK_ORDER.some((known) => known === id));
  DEFAULT_BLOCK_ORDER.forEach((id, index) => {
    if (!order.includes(id)) order.splice(index === 0 ? 0 : order.indexOf(DEFAULT_BLOCK_ORDER[index - 1]) + 1, 0, id);
  });
  return order;
}

/** Monte (-1) ou descend (1) un élément d'une place ; sans effet au bout de la liste. */
export function moveBlock(order: readonly ConsultationBlockId[], id: ConsultationBlockId, step: -1 | 1): ConsultationBlockId[] {
  const next = [...order];
  const from = next.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= next.length) return next;
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}
