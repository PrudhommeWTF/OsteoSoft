// Pourquoi une consultation est gratuite : motif rapide et commentaire du praticien.
//
// « Envoyé aux urgences » est une donnée de santé : motif et commentaire sont chiffrés ensemble
// (consultations.free_note_cipher), lus avec le contenu de la consultation, et jamais écrits dans le
// journal, sur une facture ou dans un export comptable.

import { z } from 'zod';

export const FREE_REASONS = /** @type {const} */ (['sav', 'medecin', 'urgences', 'autre']);

/** @typedef {{ freeReason: typeof FREE_REASONS[number] | '', freeComment: string }} FreeNote */

/** Champs facultatifs d'un envoi : un écran d'une version précédente ne les connaît pas. */
export const freeNoteFields = {
  freeReason: z.enum(['', ...FREE_REASONS]).optional(),
  freeComment: z.string().trim().max(1000).optional()
};

/**
 * Valeur à écrire pour un envoi : '' efface, undefined laisse la note en place.
 * Une consultation remise à facturer perd sa note ; un envoi sans les champs n'y touche pas.
 * @param {{ notBillable?: boolean, freeReason?: FreeNote['freeReason'], freeComment?: string }} sent
 * @param {(plain: string) => string} encrypt
 * @returns {string | undefined}
 */
export function freeNoteCipher(sent, encrypt) {
  if (sent.notBillable === false) return '';
  if (sent.freeReason === undefined && sent.freeComment === undefined) return undefined;
  const reason = sent.freeReason ?? '';
  const comment = sent.freeComment ?? '';
  return reason || comment ? encrypt(JSON.stringify({ reason, comment })) : '';
}

/**
 * @param {unknown} cipher @param {(cipher: string) => string} decrypt
 * @returns {FreeNote} vide si rien n'est noté ou si la valeur est illisible
 */
export function readFreeNote(cipher, decrypt) {
  if (cipher) {
    try {
      const { reason, comment } = JSON.parse(decrypt(String(cipher)));
      return { freeReason: FREE_REASONS.includes(reason) ? reason : '', freeComment: String(comment ?? '') };
    } catch { /* illisible : la consultation s'affiche quand même */ }
  }
  return { freeReason: '', freeComment: '' };
}
