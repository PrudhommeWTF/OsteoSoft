// Comptabilité : agrégation du registre des opérations (factures, dépenses,
// dépôts) sur une période et un périmètre de cabinets, avec retrocessions et
// méta-données d'opération.
//
// Extraction pure depuis server/index.mjs, comportement inchangé. Les routes HTTP
// (relevé, aperçus, prévisions, alertes, dépôts, dépenses, export) restent dans
// index.mjs et appellent getBillingOperationsData. Le déchiffrement de champs et
// les listes cabinets/praticiens sont injectés (issus du chiffrement et du module
// facturation).
//
// db est typé de façon lâche (any) : better-sqlite3 n'expose pas de types.

import { getAccessibleBillingOfficeIds, hasOfficePermission, isApplicationSuperAdmin } from './access.mjs';

/** @typedef {any} Db */

/** Moyens de paiement sans vide ni répétition. @param {any[]} values @returns {string[]} */
const paymentMethodNames = (values) => [...new Set(values.map((value) => String(value ?? '').trim()).filter(Boolean))];

/**
 * Crée l'agrégation comptable liée à la base.
 * @param {Db} db
 * @param {{
 *   decryptSensitiveField: (v: any) => any,
 *   normalizePersonNameKey: (v: any) => string,
 *   getBillingOfficeOptions: (officeIds: any) => any[],
 *   getBillingUsersForOfficeIds: (officeIds: any) => any[]
 * }} deps
 */
export function createAccountingService(db, { decryptSensitiveField, normalizePersonNameKey, getBillingOfficeOptions, getBillingUsersForOfficeIds }) {
  /**
   * Retrouve un praticien par son nom écrit (reprise WebOsteo, anciennes saisies libres). Deux
   * homonymes : personne, plutôt que de créditer une rétrocession au hasard.
   * @returns {(name: any) => number | null}
   */
  function practitionerFinder() {
    /** @type {Map<string, number | null>} */
    const idByKey = new Map();
    for (const /** @type {any} */ user of db.prepare('SELECT id, username, first_name, last_name FROM users').all()) {
      const names = [user.username, `${user.first_name ?? ''} ${user.last_name ?? ''}`, `${user.last_name ?? ''} ${user.first_name ?? ''}`];
      for (const key of new Set(names.map(normalizePersonNameKey).filter(Boolean))) {
        idByKey.set(key, idByKey.has(key) ? null : Number(user.id));
      }
    }
    return (name) => idByKey.get(normalizePersonNameKey(name)) ?? null;
  }

  /**
   * Praticien de chaque facture : celui choisi en comptabilité, sinon celui de la consultation.
   * @returns {(invoiceId: any) => number | null}
   */
  function invoiceOwnerFinder() {
    const findByName = practitionerFinder();
    const owners = new Map(db.prepare(
      `SELECT i.id, COALESCE(m.owner_user_id, c.user_id) AS user_id, c.practitioner
       FROM invoices i
       LEFT JOIN accounting_operation_meta m ON m.source_type = 'invoice' AND m.source_id = i.id
       LEFT JOIN consultations c ON c.id = i.consultation_id`
    ).all().map((/** @type {any} */ row) => [
      Number(row.id), row.user_id != null ? Number(row.user_id) : findByName(row.practitioner)
    ]));
    return (invoiceId) => owners.get(Number(invoiceId)) ?? null;
  }

  /**
   * De qui la personne voit les chiffres. Un praticien voit les siens ; le responsable du cabinet peut
   * en choisir un autre, ou tous. Un compte qui ne consulte pas (comptable, administrateur technique)
   * voit d'emblée tout le cabinet.
   * @param {{ userId: any, access: any, officeIds: number[], requested?: any }} params requested : numéro d'un praticien, « all », ou rien
   * @returns {{ ownerUserId: number | null, canViewPeers: boolean, denied: boolean }}
   */
  function resolveOwnerScope({ userId, access, officeIds, requested }) {
    const self = Number(userId);
    const scoped = officeIds.length > 0 ? officeIds : getAccessibleBillingOfficeIds(access);
    const every = (/** @type {string} */ permission) => scoped.length > 0 && scoped.every((id) => hasOfficePermission(access, id, permission));
    const manager = isApplicationSuperAdmin(access) || every('update-office-settings');
    const consults = scoped.length > 0 && Boolean(db.prepare(
      `SELECT 1 FROM consultations WHERE user_id = ? AND office_id IN (${scoped.map(() => '?').join(', ')}) LIMIT 1`
    ).get(self, ...scoped));
    const practitioner = consults || (!manager && scoped.some((id) => hasOfficePermission(access, id, 'create-consultation')));
    const canViewPeers = manager || !practitioner;

    const asked = Number(requested);
    if (requested === 'all') {
      return { ownerUserId: null, canViewPeers, denied: !canViewPeers };
    }
    if (Number.isInteger(asked) && asked > 0) {
      return { ownerUserId: asked, canViewPeers, denied: asked !== self && !canViewPeers };
    }
    return { ownerUserId: practitioner ? self : null, canViewPeers, denied: false };
  }

  /**
   * Livre des recettes (régime micro-BNC) : journal chronologique des recettes
   * ENCAISSÉES, en trésorerie (une ligne par encaissement, daté par la date de
   * paiement, pas par la date d'émission de la facture). Les factures annulées
   * ont leurs paiements supprimés, donc elles sont naturellement absentes du
   * livre (recette non conservée). Restreint aux cabinets accessibles, et aux factures
   * d'un praticien si ownerUserId est donné.
   * @param {{ fromIso: any, toIso: any, scopedOfficeIds: any, ownerUserId?: number | null }} params
   * @returns {{ entries: any[], totalCents: number, count: number }}
   */
  function getRecettesJournal({ fromIso, toIso, scopedOfficeIds, ownerUserId = null }) {
    const officeIds = (Array.isArray(scopedOfficeIds) ? scopedOfficeIds : [])
      .map((/** @type {any} */ id) => Number(id))
      .filter((/** @type {any} */ id) => Number.isInteger(id) && id > 0);
    if (officeIds.length === 0) {
      return { entries: [], totalCents: 0, count: 0 };
    }

    const placeholders = officeIds.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT ip.id, ip.invoice_id, ip.paid_at, ip.amount_cents, ip.currency, ip.payment_method,
                i.invoice_number, i.office_id, p.cipher_full_name
         FROM invoice_payments ip
         INNER JOIN invoices i ON i.id = ip.invoice_id
         INNER JOIN patients p ON p.id = i.patient_id
         WHERE i.office_id IN (${placeholders})
           AND datetime(ip.paid_at) >= datetime(?)
           AND datetime(ip.paid_at) <= datetime(?)
         ORDER BY datetime(ip.paid_at) ASC, ip.id ASC`
      )
      .all(...officeIds, fromIso, toIso);

    const ownerOfInvoice = ownerUserId == null ? null : invoiceOwnerFinder();
    const kept = ownerOfInvoice ? rows.filter((/** @type {any} */ row) => ownerOfInvoice(row.invoice_id) === ownerUserId) : rows;

    let totalCents = 0;
    const entries = kept.map((/** @type {any} */ row) => {
      const amountCents = Number(row.amount_cents ?? 0);
      totalCents += amountCents;
      return {
        paidAt: String(row.paid_at ?? ''),
        amountCents,
        currency: String(row.currency ?? 'EUR').trim() || 'EUR',
        paymentMethod: String(row.payment_method ?? '').trim(),
        patientName: decryptSensitiveField(row.cipher_full_name),
        invoiceNumber: String(row.invoice_number ?? '').trim(),
        officeId: row.office_id != null ? Number(row.office_id) : null
      };
    });

    return { entries, totalCents, count: entries.length };
  }

  /** @param {{ userId: any, access: any, fromIso: any, toIso: any, availableOfficeIds: any, filterOfficeIds: any, ownerUserId: any }} params */
  // filterOfficeIds est toujours appliqué : une liste vide veut dire « aucun cabinet », jamais « tous ».
  function getBillingOperationsData({ userId, access, fromIso, toIso, availableOfficeIds, filterOfficeIds, ownerUserId }) {
    if (!Array.isArray(availableOfficeIds) || availableOfficeIds.length === 0) {
      return {
        operations: [],
        waivedRetrocessions: [],
        stats: {
          debitCents: 0,
          creditCents: 0,
          retrocessionGivenCents: 0,
          retrocessionReceivedCents: 0,
          netCents: 0,
          consultationCount: 0,
          unassignedCount: 0,
          operationCount: 0
        },
        offices: [],
        users: [],
        selectedOwnerUserId: null,
        selectedOfficeId: null
      };
    }

    const metaRows = db
      .prepare(
        `SELECT source_type, source_id, retrocession_percent, retrocession_recipient, retrocession_user_id, pointed_at,
                retrocession_waived_at, retrocession_waived_by
         FROM accounting_operation_meta`
      )
      .all();

    const metaByKey = new Map();
    for (const meta of metaRows) {
      metaByKey.set(`${meta.source_type}:${Number(meta.source_id)}`, {
        retrocessionPercent: Number(meta.retrocession_percent ?? 0),
        retrocessionRecipient: String(meta.retrocession_recipient ?? '').trim(),
        retrocessionUserId: meta.retrocession_user_id != null ? Number(meta.retrocession_user_id) : null,
        waivedAt: meta.retrocession_waived_at ?? null,
        waivedBy: meta.retrocession_waived_by != null ? Number(meta.retrocession_waived_by) : null,
        isPointed: Boolean(meta.pointed_at)
      });
    }

    const depositItemRows = db
      .prepare(
        // Une ligne de remise est un règlement (rattaché ici à sa facture) ou, avant, une facture entière.
        `SELECT 'invoice' AS source_type,
                CASE WHEN di.source_type = 'payment'
                  THEN (SELECT invoice_id FROM invoice_payments WHERE id = di.source_id)
                  ELSE di.source_id END AS source_id,
                di.deposit_id, d.type AS deposit_type
         FROM accounting_deposit_items di
         INNER JOIN accounting_deposits d ON d.id = di.deposit_id
         WHERE d.is_deleted = 0`
      )
      .all();

    const depositItemByKey = new Map();
    for (const di of depositItemRows) {
      depositItemByKey.set(`${di.source_type}:${Number(di.source_id)}`, {
        depositId: Number(di.deposit_id),
        depositType: String(di.deposit_type)
      });
    }

    const invoices = db
      .prepare(
        `SELECT i.id, i.patient_id, i.invoice_number, i.amount_cents, i.issued_at,
                visit.id AS consultation_id, visit.started_at AS consultation_at,
                p.cipher_full_name,
                COALESCE(pay.paid_cents, 0) AS paid_cents, pay.methods,
                COALESCE(
                  i.office_id,
                  (
                    SELECT c.office_id
                    FROM consultations c
                    WHERE c.patient_id = i.patient_id AND date(c.started_at) = date(i.issued_at)
                    ORDER BY datetime(c.started_at) DESC, c.id DESC
                    LIMIT 1
                  )
                ) AS office_id
         FROM invoices i
         INNER JOIN patients p ON p.id = i.patient_id
         LEFT JOIN consultations visit ON visit.id = i.consultation_id
         LEFT JOIN (
           SELECT invoice_id, SUM(amount_cents) AS paid_cents, json_group_array(payment_method ORDER BY datetime(paid_at), id) AS methods
           FROM invoice_payments
           GROUP BY invoice_id
         ) pay ON pay.invoice_id = i.id
         WHERE datetime(i.issued_at) >= datetime(?)
           AND datetime(i.issued_at) <= datetime(?)
           -- Une facture annulée n'est pas une recette.
           AND i.status <> 'annulee'`
      )
      .all(fromIso, toIso);

    const expenses = db
      .prepare(
        `SELECT id, occurred_at, office_id, COALESCE(owner_user_id, created_by) AS owner_user_id, title, amount_cents, currency,
                payment_method, notes, retrocession_percent, retrocession_recipient
         FROM accounting_expenses
         WHERE is_deleted = 0
           AND datetime(occurred_at) >= datetime(?)
           AND datetime(occurred_at) <= datetime(?)`
      )
      .all(fromIso, toIso);

    const deposits = db
      .prepare(
        `SELECT id, occurred_at, office_id, COALESCE(owner_user_id, created_by) AS owner_user_id, type, title, amount_cents, currency,
                notes, retrocession_percent, retrocession_recipient
         FROM accounting_deposits
         WHERE is_deleted = 0
           AND datetime(occurred_at) >= datetime(?)
           AND datetime(occurred_at) <= datetime(?)`
      )
      .all(fromIso, toIso);

    const ownerOfInvoice = invoiceOwnerFinder();
    const findByName = practitionerFinder();
    const usersById = new Map(db.prepare("SELECT id, first_name, trim(first_name || ' ' || last_name) AS name, username FROM users").all()
      .map((/** @type {any} */ user) => [Number(user.id), user]));
    let retrocessionGivenCents = 0;
    let retrocessionReceivedCents = 0;
    let unassignedCount = 0;
    const operations = [];
    // Consultations de confrères dont la rétrocession, qui revenait à la personne regardée, a été retirée.
    const waivedRetrocessions = [];
    const consultationDate = db.prepare('SELECT c.started_at FROM invoices i INNER JOIN consultations c ON c.id = i.consultation_id WHERE i.id = ?').pluck();
    const fullName = (/** @type {number | null} */ id) => usersById.get(id)?.name || usersById.get(id)?.username || '';

    for (const row of invoices) {
      const operationId = `invoice:${Number(row.id)}`;
      // Une facture émise ne se supprime pas : une ancienne « suppression » groupée (is_deleted) ne la
      // retire plus des recettes, qui concordent ainsi avec le livre des recettes. Seule l'annulation compte.
      const meta = metaByKey.get(operationId);

      const officeId = row.office_id != null ? Number(row.office_id) : null;
      if (Array.isArray(filterOfficeIds) && (officeId == null || !filterOfficeIds.includes(officeId))) {
        continue;
      }

      const effectiveOwner = ownerOfInvoice(row.id);
      const recipientUserId = meta?.retrocessionUserId ?? findByName(meta?.retrocessionRecipient);
      // Sans bénéficiaire, ou pour soi-même : rien n'est reversé.
      const isShareDue = Boolean(meta) && meta.retrocessionPercent > 0
        && (recipientUserId != null ? recipientUserId !== effectiveOwner : meta.retrocessionRecipient !== '');
      const isWaived = isShareDue && meta.waivedAt != null;
      const hasRetrocession = isShareDue && !isWaived;
      const retrocessionCents = hasRetrocession ? Math.round(Number(row.amount_cents ?? 0) * meta.retrocessionPercent / 100) : 0;
      if (recipientUserId != null && (ownerUserId == null || recipientUserId === ownerUserId)) {
        retrocessionReceivedCents += retrocessionCents;
      }
      // Ni patient ni montant : le bénéficiaire n'a pas accès à la consultation de son confrère.
      if (isWaived && ownerUserId != null && recipientUserId === ownerUserId) {
        waivedRetrocessions.push({
          id: operationId,
          occurredAt: String(consultationDate.get(Number(row.id)) ?? row.issued_at),
          invoiceNumber: String(row.invoice_number ?? '').trim(),
          practitionerName: fullName(effectiveOwner),
          percent: meta.retrocessionPercent,
          waivedAt: meta.waivedAt,
          waivedBy: fullName(meta.waivedBy)
        });
      }
      if (effectiveOwner == null) unassignedCount += 1;
      // La consultation d'un confrère ne figure pas dans la liste : seul le total reçu est montré.
      if (ownerUserId != null && effectiveOwner !== ownerUserId) {
        continue;
      }
      retrocessionGivenCents += retrocessionCents;

      const recipient = usersById.get(recipientUserId);
      const recipientName = recipient?.name || recipient?.username || meta?.retrocessionRecipient || '';
      const depositItem = depositItemByKey.get(operationId);
      operations.push({
        id: operationId,
        sourceType: 'invoice',
        sourceId: Number(row.id),
        occurredAt: String(row.issued_at),
        // Heure de la séance, pas de la facture : les chèques sont rangés dans l'ordre de passage.
        consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
        consultationAt: row.consultation_at != null ? String(row.consultation_at) : null,
        patientId: Number(row.patient_id),
        title: `Consultation pour ${decryptSensitiveField(row.cipher_full_name)}`,
        debitCents: 0,
        creditCents: Number(row.amount_cents ?? 0),
        currency: 'EUR',
        officeId,
        ownerUserId: effectiveOwner,
        retrocessionPercent: hasRetrocession ? meta.retrocessionPercent : 0,
        retrocessionRecipient: hasRetrocession ? recipientName : '',
        retrocessionShortName: hasRetrocession ? recipient?.first_name || recipientName : '',
        retrocessionCents,
        retrocessionWaived: isWaived ? { recipient: recipientName, at: meta.waivedAt, by: fullName(meta.waivedBy) } : null,
        isPointed: meta?.isPointed ?? false,
        invoiceNumber: String(row.invoice_number ?? '').trim(),
        paymentMethods: paymentMethodNames(JSON.parse(row.methods ?? '[]')),
        remainingAmountCents: Math.max(0, Number(row.amount_cents ?? 0) - Number(row.paid_cents ?? 0)),
        depositId: depositItem?.depositId ?? null,
        depositType: depositItem?.depositType ?? null,
        paymentRef: {
          type: 'patient',
          patientId: Number(row.patient_id)
        }
      });
    }

    for (const row of expenses) {
      const officeId = row.office_id != null ? Number(row.office_id) : null;
      if (Array.isArray(filterOfficeIds) && (officeId == null || !filterOfficeIds.includes(officeId))) {
        continue;
      }

      const effectiveOwner = row.owner_user_id != null ? Number(row.owner_user_id) : null;
      if (ownerUserId != null && effectiveOwner !== ownerUserId) {
        continue;
      }

      operations.push({
        id: `expense:${Number(row.id)}`,
        sourceType: 'expense',
        sourceId: Number(row.id),
        occurredAt: String(row.occurred_at),
        title: String(row.title ?? '').trim() || 'Depense',
        debitCents: Number(row.amount_cents ?? 0),
        creditCents: 0,
        currency: String(row.currency ?? 'EUR').trim() || 'EUR',
        officeId,
        ownerUserId: effectiveOwner,
        retrocessionPercent: Number(row.retrocession_percent ?? 0),
        retrocessionRecipient: String(row.retrocession_recipient ?? '').trim(),
        retrocessionCents: 0,
        isPointed: metaByKey.get(`expense:${Number(row.id)}`)?.isPointed ?? false,
        invoiceNumber: '',
        paymentMethods: paymentMethodNames([row.payment_method]),
        remainingAmountCents: 0,
        paymentRef: {
          type: 'expense',
          expenseId: Number(row.id)
        }
      });
    }

    for (const row of deposits) {
      const officeId = row.office_id != null ? Number(row.office_id) : null;
      if (Array.isArray(filterOfficeIds) && (officeId == null || !filterOfficeIds.includes(officeId))) {
        continue;
      }

      const effectiveOwner = row.owner_user_id != null ? Number(row.owner_user_id) : null;
      if (ownerUserId != null && effectiveOwner !== ownerUserId) {
        continue;
      }

      operations.push({
        id: `deposit:${Number(row.id)}`,
        sourceType: 'deposit',
        sourceId: Number(row.id),
        occurredAt: String(row.occurred_at),
        title: String(row.title ?? '').trim() || (String(row.type ?? '').toLowerCase() === 'especes' ? 'Remise d\'especes' : 'Remise de cheques'),
        // Une remise en banque déplace de l'argent déjà compté avec ses factures : mouvement de
        // banque, montré à part (bankDepositCents), jamais une recette de plus.
        debitCents: 0,
        creditCents: 0,
        bankDepositCents: Number(row.amount_cents ?? 0),
        currency: String(row.currency ?? 'EUR').trim() || 'EUR',
        officeId,
        ownerUserId: effectiveOwner,
        retrocessionPercent: Number(row.retrocession_percent ?? 0),
        retrocessionRecipient: String(row.retrocession_recipient ?? '').trim(),
        retrocessionCents: 0,
        isPointed: metaByKey.get(`deposit:${Number(row.id)}`)?.isPointed ?? false,
        invoiceNumber: '',
        remainingAmountCents: 0,
        paymentRef: {
          type: 'deposit',
          depositId: Number(row.id)
        }
      });
    }

    waivedRetrocessions.sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());
    operations.sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());

    const debitCents = operations.reduce((sum, row) => sum + row.debitCents, 0);
    const creditCents = operations.reduce((sum, row) => sum + row.creditCents, 0);
    const netCents = creditCents - retrocessionGivenCents + retrocessionReceivedCents - debitCents;
    const consultationCount = operations.filter((row) => row.sourceType === 'invoice').length;

    const offices = getBillingOfficeOptions(availableOfficeIds);
    const users = getBillingUsersForOfficeIds(filterOfficeIds.length > 0 ? filterOfficeIds : availableOfficeIds);

    return {
      operations,
      waivedRetrocessions,
      stats: {
        debitCents,
        creditCents,
        retrocessionGivenCents,
        retrocessionReceivedCents,
        netCents,
        consultationCount,
        unassignedCount,
        operationCount: operations.length
      },
      offices,
      users,
      selectedOwnerUserId: ownerUserId,
      selectedOfficeId: filterOfficeIds.length === 1 ? filterOfficeIds[0] : null
    };
  }

  /**
   * Séances sans facture de la période, gratuites ou pas encore facturées : montrées à leur heure dans
   * la liste des opérations, à part, car elles ne comptent dans aucun total ni export. Les réglages du
   * compte « consultations gratuites » et « heure des consultations » s'appliquent ici.
   * @param {{ userId: any, fromIso: any, toIso: any, filterOfficeIds: number[], ownerUserId: number | null }} params
   * @returns {{ showConsultationHour: boolean, unbilledConsultations: any[] }}
   */
  function getConsultationDisplay({ userId, fromIso, toIso, filterOfficeIds, ownerUserId }) {
    const settings = db.prepare('SELECT include_free_consultations AS free, show_consultation_hour AS hour FROM users WHERE id = ?').get(Number(userId));
    const findByName = practitionerFinder();
    const unbilledConsultations = db.prepare(
      `SELECT c.id, c.patient_id, c.started_at, c.office_id, c.user_id, c.practitioner, c.not_billable, p.cipher_full_name
       FROM consultations c
       INNER JOIN patients p ON p.id = c.patient_id
       WHERE p.is_deleted = 0
         AND c.office_id IN (SELECT value FROM json_each(?))
         AND datetime(c.started_at) >= datetime(?)
         AND datetime(c.started_at) <= datetime(?)
         AND (c.not_billable = 0 OR ?)
         AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.consultation_id = c.id AND i.status <> 'annulee')`
    ).all(JSON.stringify(filterOfficeIds), fromIso, toIso, Number(settings?.free ?? 1))
      .map((/** @type {any} */ row) => ({ row, owner: row.user_id != null ? Number(row.user_id) : findByName(row.practitioner) }))
      .filter((/** @type {any} */ { owner }) => ownerUserId == null || owner === ownerUserId)
      .map((/** @type {any} */ { row, owner }) => ({
        id: `consultation:${Number(row.id)}`,
        sourceType: 'consultation',
        sourceId: Number(row.id),
        occurredAt: String(row.started_at),
        consultationId: Number(row.id),
        consultationAt: String(row.started_at),
        patientId: Number(row.patient_id),
        title: `Consultation pour ${decryptSensitiveField(row.cipher_full_name)}`,
        isFree: Boolean(row.not_billable),
        debitCents: 0,
        creditCents: 0,
        currency: 'EUR',
        officeId: Number(row.office_id),
        ownerUserId: owner,
        retrocessionPercent: 0,
        retrocessionRecipient: '',
        retrocessionShortName: '',
        retrocessionCents: 0,
        isPointed: false,
        invoiceNumber: '',
        paymentMethods: [],
        remainingAmountCents: 0
      }));
    return { showConsultationHour: Boolean(settings?.hour ?? 1), unbilledConsultations };
  }

  return { getBillingOperationsData, getConsultationDisplay, getRecettesJournal, resolveOwnerScope, practitionerFinder, invoiceOwnerFinder };
}
