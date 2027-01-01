// Rétrocession retirée d'une facture (« pas de rétrocession sur cette consultation »).
//
// Le taux et le bénéficiaire restent écrits sur la facture : le bénéficiaire voit ce qui lui revenait
// d'habitude, qui l'a retiré et quand, et le choix peut être annulé sans rien ressaisir.

/** @typedef {any} Db better-sqlite3 n'expose pas de types. */

/** Une part est prévue : un taux, et quelqu'un à qui la reverser. */
const SHARE_DUE = "retrocession_percent > 0 AND (retrocession_user_id IS NOT NULL OR trim(retrocession_recipient) <> '')";

/**
 * Retire la rétrocession d'une facture, ou la remet. Un second retrait garde l'auteur et la date du premier.
 * @param {Db} db
 * @param {{ invoiceId: number, userId: number, waived: boolean }} params userId : la personne qui fait ce choix
 * @returns {boolean} false si la facture n'avait pas de rétrocession
 */
export function setRetrocessionWaived(db, { invoiceId, userId, waived }) {
  return db.prepare(
    `UPDATE accounting_operation_meta
     SET retrocession_waived_by = CASE WHEN @at IS NULL THEN NULL WHEN retrocession_waived_at IS NULL THEN @userId ELSE retrocession_waived_by END,
         retrocession_waived_at = CASE WHEN @at IS NULL THEN NULL ELSE COALESCE(retrocession_waived_at, @at) END,
         updated_at = CURRENT_TIMESTAMP
     WHERE source_type = 'invoice' AND source_id = @invoiceId AND ${SHARE_DUE}`
  ).run({ at: waived ? new Date().toISOString() : null, userId, invoiceId }).changes > 0;
}

/**
 * Rétrocession habituelle d'un praticien, celle que recevra sa prochaine facture. Taux 0 s'il n'en a pas.
 * @param {Db} db
 * @param {number} ownerUserId
 * @param {(name: any) => number | null} findByName bénéficiaire repris de WebOsteo, sans compte relié
 * @returns {{ percent: number, userId: number | null, recipient: string }}
 */
export function usualRetrocession(db, ownerUserId, findByName) {
  const row = db.prepare(
    `SELECT u.retrocession_percent AS percent, u.retrocession_user_id AS user_id, u.retrocession_recipient AS written,
            trim(r.first_name || ' ' || r.last_name) AS name, r.username
     FROM users u LEFT JOIN users r ON r.id = u.retrocession_user_id WHERE u.id = ?`
  ).get(ownerUserId);
  const recipient = String(row?.name || row?.username || row?.written || '').trim();
  const recipientId = row?.user_id ?? findByName(row?.written);
  if (!(Number(row?.percent) > 0) || !recipient || Number(recipientId) === Number(ownerUserId)) {
    return { percent: 0, userId: null, recipient: '' };
  }
  return { percent: Number(row.percent), userId: recipientId ?? null, recipient };
}
