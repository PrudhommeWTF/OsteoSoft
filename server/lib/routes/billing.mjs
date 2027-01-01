// Facturation et comptabilité : factures, règlements, dépenses, remises en banque, pointage et exports.
//
// Extrait de server/index.mjs sans changement de comportement. L'ordre des routes est celui
// d'avant ; ce qui sert aussi à d'autres domaines reste dans index.mjs et arrive par `deps`.

import { z } from 'zod';
import {
  SUPER_ADMIN_PROFILE_ID, hasPermission, isApplicationSuperAdmin, getAccessibleBillingOfficeIds,
  getScopedBillingOfficeIds, restrictAccessToPermissions
} from '../access.mjs';
import {
  parseBillingOperationId, parseDepositItemId, billingPaymentMethodMatchesDepositType, buildBillingDateRange,
  buildMonthToDateRanges, normalizeInvoiceLineItems, normalizeInvoicePayments, visiblePaymentComment, isRealDate,
  INVALID_DATE_MESSAGE, computeInvoiceStatusFromPayments
} from '../billing.mjs';
import { setRetrocessionWaived, usualRetrocession } from '../retrocession.mjs';
import { inferPaymentMethodSystemKey } from '../office-settings.mjs';
import { localDateKey } from '../time-zone.mjs';

/** @param {import('express').Express} app @param {Record<string, any>} deps */
export function registerBillingRoutes(app, deps) {
  const {
    allocateNextInvoiceNumber, appendInvoicePayment, authMiddleware, canUserAccessPatient, db, decryptSensitiveField,
    encryptSensitiveField, formatDateFr, getBillingOperationsData, getConsultationDisplay, getInvoiceDetail,
    getRecettesJournal, getUserOfficeIds, invoiceOwnerFinder, isOfficeAccessible, practitionerFinder,
    refreshInvoicePaymentState, requirePermission, resolveOwnerScope, retrocessionRecipientError, safeDecryptField,
    serializeCsvCell, writeAuditLog, writeAuthSecurityLog
  } = deps;

  /**
   * Cabinets d'une lecture comptable. Un cabinet demandé mais inaccessible est refusé (403) au lieu
   * d'être ignoré ; sans cabinet demandé, ceux de la personne (aucun si elle n'en a pas).
   * @returns {number[] | null} null quand la réponse 403 est déjà envoyée
   */
  function billingOfficeScopeOrRespond(req, res) {
    const officeIds = getScopedBillingOfficeIds(req.userAccess, req.query.officeId);
    const asked = Number(req.query.officeId);
    if (Number.isInteger(asked) && asked > 0 && officeIds.length === 0) {
      res.status(403).json({ message: 'Cabinet inaccessible' });
      return null;
    }
    return officeIds;
  }

  /**
   * De quel praticien montrer les chiffres (paramètre userId : un numéro, « all », ou rien pour les siens).
   * @returns {{ ownerUserId: number | null, canViewPeers: boolean } | null} null quand la réponse 403 est déjà envoyée
   */
  function billingOwnerOrRespond(req, res, officeIds) {
    const scope = resolveOwnerScope({ userId: req.user.sub, access: req.userAccess, officeIds, requested: req.query.userId });
    if (scope.denied) {
      res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
      return null;
    }
    return scope;
  }

  const PEER_ACCOUNTING_MESSAGE = 'La comptabilité d\'un autre praticien est réservée au responsable du cabinet.';

  /**
   * Règle unique de toute action comptable : chacun agit sur ses opérations, le responsable du cabinet (et une
   * personne qui ne consulte pas, comme le secrétariat) sur celles de tous. Opération sans praticien : lui seul.
   * @param {any} req @param {any} officeId cabinet de l'opération @param {any} ownerUserId son praticien
   */
  function canActOnBillingOf(req, officeId, ownerUserId) {
    return !resolveOwnerScope({
      userId: req.user.sub, access: req.userAccess, officeIds: officeId == null ? [] : [Number(officeId)], requested: ownerUserId ?? 'all'
    }).denied;
  }

  app.get('/api/billing/operations', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const range = buildBillingDateRange(req.query.from, req.query.to);
    const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
    const filterOfficeIds = billingOfficeScopeOrRespond(req, res);
    if (!filterOfficeIds) {
      return;
    }
    const scope = billingOwnerOrRespond(req, res, filterOfficeIds);
    if (!scope) {
      return;
    }

    const payload = getBillingOperationsData({
      userId: req.user.sub,
      access: req.userAccess,
      fromIso: range.fromIso,
      toIso: range.toIso,
      availableOfficeIds,
      filterOfficeIds,
      ownerUserId: scope.ownerUserId
    });

    writeAuditLog(req.user.sub, 'READ_LIST', 'billing', null, {
      from: range.fromIso,
      to: range.toIso,
      operationCount: payload.operations.length
    });

    return res.json({
      ...payload,
      ...getConsultationDisplay({
        userId: req.user.sub,
        fromIso: range.fromIso,
        toIso: range.toIso,
        filterOfficeIds,
        ownerUserId: scope.ownerUserId
      }),
      canViewPeers: scope.canViewPeers,
      from: range.fromIso,
      to: range.toIso
    });
  });

  app.get('/api/billing/insights', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const range = buildBillingDateRange(req.query.from, req.query.to);
    const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
    const filterOfficeIds = getScopedBillingOfficeIds(req.userAccess, req.query.officeId);
    const requestedOfficeId = Number(req.query.officeId);

    if (Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 && filterOfficeIds.length === 0) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }

    const effectiveOfficeIds = filterOfficeIds.length > 0 ? filterOfficeIds : availableOfficeIds;
    const scope = billingOwnerOrRespond(req, res, effectiveOfficeIds);
    if (!scope) {
      return;
    }
    const ownerOfInvoice = invoiceOwnerFinder();
    const isInScope = (row) => scope.ownerUserId == null || ownerOfInvoice(row.id) === scope.ownerUserId;
    const currentPayload = getBillingOperationsData({
      userId: req.user.sub,
      access: req.userAccess,
      fromIso: range.fromIso,
      toIso: range.toIso,
      availableOfficeIds,
      filterOfficeIds,
      ownerUserId: scope.ownerUserId
    });

    const durationMs = Math.max(24 * 60 * 60 * 1000, range.to.getTime() - range.from.getTime() + 1);
    const previousFrom = new Date(range.from.getTime() - durationMs);
    const previousTo = new Date(range.to.getTime() - durationMs);
    const previousPayload = getBillingOperationsData({
      userId: req.user.sub,
      access: req.userAccess,
      fromIso: previousFrom.toISOString(),
      toIso: previousTo.toISOString(),
      availableOfficeIds,
      filterOfficeIds,
      ownerUserId: scope.ownerUserId
    });

    const computeTrendPercent = (current, previous) => {
      if (!Number.isFinite(previous) || previous <= 0) {
        return current > 0 ? 100 : 0;
      }
      return Number((((current - previous) / previous) * 100).toFixed(2));
    };

    const buckets = {
      current: { count: 0, amountCents: 0 },
      late1to30: { count: 0, amountCents: 0 },
      late31to60: { count: 0, amountCents: 0 },
      late61plus: { count: 0, amountCents: 0 }
    };
    const topDebtorsMap = new Map();

    if (effectiveOfficeIds.length > 0) {
      const placeholders = effectiveOfficeIds.map(() => '?').join(', ');
      const unpaidRows = db
        .prepare(
          `SELECT i.id, i.invoice_number, i.amount_cents, i.issued_at, i.due_at, i.office_id,
                p.cipher_full_name,
                COALESCE(pay.paid_cents, 0) AS paid_cents
         FROM invoices i
         INNER JOIN patients p ON p.id = i.patient_id
         LEFT JOIN (
           SELECT invoice_id, SUM(amount_cents) AS paid_cents
           FROM invoice_payments
           GROUP BY invoice_id
         ) pay ON pay.invoice_id = i.id
         WHERE i.office_id IN (${placeholders})
           AND i.status NOT IN ('payee', 'annulee')
         ORDER BY datetime(COALESCE(i.due_at, i.issued_at)) ASC, i.id ASC`
        )
        .all(...effectiveOfficeIds)
        .filter(isInScope);

      const nowMs = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;

      for (const row of unpaidRows) {
        const remainingAmountCents = Math.max(
          0,
          Number(row.amount_cents ?? 0) - Number(row.paid_cents ?? 0)
        );
        if (remainingAmountCents <= 0) {
          continue;
        }

        const dueAtValue = new Date(String(row.due_at ?? row.issued_at ?? '')).getTime();
        const isDueDateValid = Number.isFinite(dueAtValue);
        const daysLate = isDueDateValid ? Math.floor((nowMs - dueAtValue) / dayMs) : 0;

        if (!isDueDateValid || daysLate <= 0) {
          buckets.current.count += 1;
          buckets.current.amountCents += remainingAmountCents;
        } else if (daysLate <= 30) {
          buckets.late1to30.count += 1;
          buckets.late1to30.amountCents += remainingAmountCents;
        } else if (daysLate <= 60) {
          buckets.late31to60.count += 1;
          buckets.late31to60.amountCents += remainingAmountCents;
        } else {
          buckets.late61plus.count += 1;
          buckets.late61plus.amountCents += remainingAmountCents;
        }

        const patientName = decryptSensitiveField(row.cipher_full_name);
        const currentDebtor = topDebtorsMap.get(patientName) ?? {
          patientName,
          totalOutstandingCents: 0,
          invoiceCount: 0
        };
        currentDebtor.totalOutstandingCents += remainingAmountCents;
        currentDebtor.invoiceCount += 1;
        topDebtorsMap.set(patientName, currentDebtor);
      }
    }

    const topDebtors = [...topDebtorsMap.values()]
      .sort((left, right) => right.totalOutstandingCents - left.totalOutstandingCents || right.invoiceCount - left.invoiceCount)
      .slice(0, 10);

    const totalOutstandingCents =
      buckets.current.amountCents
      + buckets.late1to30.amountCents
      + buckets.late31to60.amountCents
      + buckets.late61plus.amountCents;
    const totalOutstandingCount =
      buckets.current.count
      + buckets.late1to30.count
      + buckets.late31to60.count
      + buckets.late61plus.count;

    writeAuditLog(req.user.sub, 'READ_DASHBOARD', 'billing-insights', null, {
      from: range.fromIso,
      to: range.toIso,
      operationCount: currentPayload.stats.operationCount,
      outstandingCount: totalOutstandingCount
    });

    return res.json({
      range: {
        fromIso: range.fromIso,
        toIso: range.toIso,
        previousFromIso: previousFrom.toISOString(),
        previousToIso: previousTo.toISOString()
      },
      kpis: {
        current: {
          creditsCents: currentPayload.stats.creditCents,
          debitsCents: currentPayload.stats.debitCents,
          netCents: currentPayload.stats.netCents,
          operationCount: currentPayload.stats.operationCount
        },
        previous: {
          creditsCents: previousPayload.stats.creditCents,
          debitsCents: previousPayload.stats.debitCents,
          netCents: previousPayload.stats.netCents,
          operationCount: previousPayload.stats.operationCount
        },
        trends: {
          creditsPercent: computeTrendPercent(currentPayload.stats.creditCents, previousPayload.stats.creditCents),
          debitsPercent: computeTrendPercent(currentPayload.stats.debitCents, previousPayload.stats.debitCents),
          netPercent: computeTrendPercent(currentPayload.stats.netCents, previousPayload.stats.netCents),
          operationsPercent: computeTrendPercent(currentPayload.stats.operationCount, previousPayload.stats.operationCount)
        }
      },
      receivables: {
        totalOutstandingCents,
        totalOutstandingCount,
        aging: buckets,
        topDebtors
      },
      stats: currentPayload.stats
    });
  });

  app.get('/api/billing/forecast', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
    const filterOfficeIds = getScopedBillingOfficeIds(req.userAccess, req.query.officeId);
    const requestedOfficeId = Number(req.query.officeId);

    if (Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 && filterOfficeIds.length === 0) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }

    const effectiveOfficeIds = filterOfficeIds.length > 0 ? filterOfficeIds : availableOfficeIds;
    const scope = billingOwnerOrRespond(req, res, effectiveOfficeIds);
    if (!scope) {
      return;
    }
    const ownerOfInvoice = invoiceOwnerFinder();
    const isInScope = (row) => scope.ownerUserId == null || ownerOfInvoice(row.id) === scope.ownerUserId;
    const now = new Date();
    const horizons = [30, 60, 90];

    const historicalFrom = new Date(now.getTime() - (90 * 24 * 60 * 60 * 1000)).toISOString();
    const historicalPayload = getBillingOperationsData({
      userId: req.user.sub,
      access: req.userAccess,
      fromIso: historicalFrom,
      toIso: now.toISOString(),
      availableOfficeIds,
      filterOfficeIds,
      ownerUserId: scope.ownerUserId
    });

    const dailyNetCents = historicalPayload.stats.netCents / 90;
    const dayMs = 24 * 60 * 60 * 1000;
    const perHorizon = {};

    let unpaidRows = [];
    if (effectiveOfficeIds.length > 0) {
      unpaidRows = db
        .prepare(
          `SELECT i.id, i.amount_cents, i.issued_at, i.due_at, i.office_id,
                COALESCE(pay.paid_cents, 0) AS paid_cents
         FROM invoices i
         LEFT JOIN (
           SELECT invoice_id, SUM(amount_cents) AS paid_cents
           FROM invoice_payments
           GROUP BY invoice_id
         ) pay ON pay.invoice_id = i.id
         WHERE i.status NOT IN ('payee', 'annulee')
         ORDER BY datetime(COALESCE(i.due_at, i.issued_at)) ASC, i.id ASC`
        )
        .all()
        .filter((row) => {
          const officeId = row.office_id != null ? Number(row.office_id) : null;
          return officeId != null && effectiveOfficeIds.includes(officeId) && isInScope(row);
        });
    }

    const overdueOutstandingCents = unpaidRows.reduce((sum, row) => {
      const remaining = Math.max(0, Number(row.amount_cents ?? 0) - Number(row.paid_cents ?? 0));
      if (remaining <= 0) {
        return sum;
      }

      const dueAtMs = new Date(String(row.due_at ?? row.issued_at ?? '')).getTime();
      if (!Number.isFinite(dueAtMs) || dueAtMs > now.getTime()) {
        return sum;
      }

      return sum + remaining;
    }, 0);

    for (const horizon of horizons) {
      const horizonEnd = new Date(now.getTime() + (horizon * dayMs));
      const expectedReceiptsCents = unpaidRows.reduce((sum, row) => {
        const remaining = Math.max(0, Number(row.amount_cents ?? 0) - Number(row.paid_cents ?? 0));
        if (remaining <= 0) {
          return sum;
        }

        const dueAtMs = new Date(String(row.due_at ?? row.issued_at ?? '')).getTime();
        if (!Number.isFinite(dueAtMs) || dueAtMs > horizonEnd.getTime()) {
          return sum;
        }

        return sum + remaining;
      }, 0);

      perHorizon[String(horizon)] = {
        expectedReceiptsCents,
        projectedNetRunRateCents: Math.round(dailyNetCents * horizon),
        horizonEndIso: horizonEnd.toISOString()
      };
    }

    writeAuditLog(req.user.sub, 'READ_DASHBOARD', 'billing-forecast', null, {
      officeCount: effectiveOfficeIds.length,
      overdueOutstandingCents
    });

    return res.json({
      generatedAt: now.toISOString(),
      officeIds: effectiveOfficeIds,
      trailing90Days: {
        creditsCents: historicalPayload.stats.creditCents,
        debitsCents: historicalPayload.stats.debitCents,
        netCents: historicalPayload.stats.netCents,
        averageDailyNetCents: Math.round(dailyNetCents)
      },
      overdueOutstandingCents,
      horizons: perHorizon
    });
  });

  app.get('/api/billing/invoices/:id', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID invalide' });
    }

    const invoice = getInvoiceDetail(id);
    if (!invoice) {
      return res.status(404).json({ message: 'Facture introuvable' });
    }

    const invoiceOfficeId = invoice.officeId;
    if (invoiceOfficeId !== null) {
      const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
      if (!isAdmin) {
        const accessibleOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
        if (!accessibleOfficeIds.includes(invoiceOfficeId)) {
          return res.status(403).json({ message: 'Acces refuse - facture d\'un autre cabinet' });
        }
      }
    }

    writeAuditLog(req.user.sub, 'READ', 'invoices', String(id), {});

    return res.json({ invoice: { ...invoice, retrocession: invoiceRetrocession(id), issuer: invoiceIssuer(id) } });
  });

  app.post('/api/billing/invoices', authMiddleware, requirePermission('invoice-consultation'), (req, res) => {
    const patientId = Number(req.body?.patientId);
    const consultationId = req.body?.consultationId != null ? Number(req.body.consultationId) : null;
    const officeId = req.body?.officeId != null ? Number(req.body.officeId) : null;
    // Le numéro de facture est attribué par le serveur (séquentiel, sans trou). Un
    // éventuel numéro envoyé par le client est ignoré.
    const amountCents = Math.round(Number(req.body?.amountCents ?? 0));
    const status = String(req.body?.status ?? 'payee').trim();
    const issuedAt = String(req.body?.issuedAt ?? new Date().toISOString()).trim();
    const notes = String(req.body?.notes ?? '').trim();
    const paymentMethod = String(req.body?.paymentMethod ?? '').trim();
    const currency = String(req.body?.currency ?? 'EUR').trim() || 'EUR';
    const lineItems = normalizeInvoiceLineItems(req.body?.lineItems, amountCents);
    const payments = normalizeInvoicePayments(req.body?.payments, paymentMethod, currency, amountCents, issuedAt);
    if (!isRealDate(issuedAt) || payments.some((payment) => !isRealDate(payment.paidAt))) {
      return res.status(400).json({ message: INVALID_DATE_MESSAGE });
    }
    if (payments.some((payment) => inferPaymentMethodSystemKey(payment.paymentMethod) === 'cheque' && (!String(payment.bankName ?? '').trim() || !String(payment.chequeNumber ?? '').trim()))) {
      return res.status(400).json({ message: 'La banque et le numero de chèque sont obligatoires pour un paiement par chèque.' });
    }

    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ message: 'Patient invalide' });
    }
    if (!Number.isFinite(amountCents) || amountCents < 0) {
      return res.status(400).json({ message: 'Montant invalide' });
    }
    const overpayment = describeOverpayment(payments, amountCents);
    if (overpayment) {
      return res.status(400).json({ message: overpayment });
    }

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(patientId, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    const requestedOfficeId = Number.isInteger(officeId) && officeId > 0 ? officeId : null;
    if (requestedOfficeId !== null) {
      const scopedOfficeIds = getScopedBillingOfficeIds(req.userAccess, requestedOfficeId);
      if (!scopedOfficeIds.length) {
        return res.status(403).json({ message: 'Cabinet inaccessible' });
      }
    }

    // Determine the effective office for the invoice. Prefer the explicitly
    // requested office; otherwise use the user's first accessible office.
    // Reject the request if neither is available to avoid NULL orphaned invoices.
    const accessibleOfficeIdsForInvoice = getAccessibleBillingOfficeIds(req.userAccess);
    const effectiveOfficeId = requestedOfficeId
      ?? (accessibleOfficeIdsForInvoice.length > 0 ? accessibleOfficeIdsForInvoice[0] : null);
    if (effectiveOfficeId === null) {
      return res.status(400).json({ message: 'Cabinet requis pour la création d\'une facture' });
    }
    const effectiveConsultationId = Number.isInteger(consultationId) && consultationId > 0 ? consultationId : null;
    // La consultation facturée est celle de ce patient, dans un cabinet de la personne : sinon une facture
    // pourrait viser (et retirer de la liste « à facturer ») la consultation d'un autre cabinet.
    if (effectiveConsultationId !== null) {
      const consultation = db.prepare('SELECT patient_id, office_id, user_id, practitioner FROM consultations WHERE id = ?').get(effectiveConsultationId);
      if (!consultation || Number(consultation.patient_id) !== patientId
        || !isOfficeAccessible(req.userAccess, consultation.office_id != null ? Number(consultation.office_id) : null)) {
        writeAuthSecurityLog(req, 'authorization_denied', { userId: req.user.sub, permissionId: 'invoice-consultation', consultationId: effectiveConsultationId, reason: 'consultation_scope_denied' });
        return res.status(403).json({ message: 'Cette consultation n\'est pas celle de ce patient dans vos cabinets.' });
      }
      const consultationOwnerId = consultation.user_id ?? practitionerFinder()(consultation.practitioner);
      if (consultationOwnerId != null && !canActOnBillingOf(req, effectiveOfficeId, consultationOwnerId)) {
        return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
      }
    }
    // Une seule facture en cours par séance : un second envoi (double clic, réponse perdue, autre écran) ne
    // refacture pas. Une facture annulée ne bloque pas.
    const activeInvoice = effectiveConsultationId === null ? undefined
      : db.prepare("SELECT id, invoice_number FROM invoices WHERE consultation_id = ? AND status <> 'annulee' ORDER BY id DESC LIMIT 1").get(effectiveConsultationId);
    if (activeInvoice) {
      return res.status(409).json({
        code: 'CONSULTATION_ALREADY_INVOICED',
        message: `Cette séance a déjà une facture (n° ${activeInvoice.invoice_number}) : aucune autre n'a été créée. Pour la refaire, annulez-la d'abord.`,
        invoiceId: Number(activeInvoice.id)
      });
    }
    // Une facture naît émise : l'annulation passe par sa route (règlements retirés, trace d'audit).
    const effectiveStatus = computeInvoiceStatusFromPayments(amountCents, payments, status === 'annulee' ? '' : status);
    const dueAt = issuedAt;
    const notesCipher = notes ? encryptSensitiveField(notes) : '';
    const officeNumberFormat = db
      .prepare('SELECT invoice_number_format FROM offices WHERE id = ?')
      .get(effectiveOfficeId)?.invoice_number_format ?? 'AAAA-XXXXXX';

    const createInvoice = db.transaction(() => {
      // Numéro attribué de façon atomique dans la transaction : séquentiel, sans
      // trou, jamais réutilisé pour ce cabinet et cette période.
      const invoiceNumber = allocateNextInvoiceNumber({
        officeId: effectiveOfficeId,
        format: officeNumberFormat,
        issuedAt
      });
      const inserted = db.prepare(
        `INSERT INTO invoices
        (patient_id, invoice_number, amount_cents, status, issued_at, due_at, notes_cipher, office_id, consultation_id, payment_method)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        patientId,
        invoiceNumber,
        amountCents,
        effectiveStatus,
        issuedAt,
        dueAt,
        notesCipher,
        effectiveOfficeId,
        effectiveConsultationId,
        paymentMethod
      );

      const invoiceId = Number(inserted.lastInsertRowid);
      const insertLineItem = db.prepare(
        `INSERT INTO invoice_line_items (invoice_id, label, quantity, unit_amount_ht_cents, vat_rate, display_order)
       VALUES (?, ?, ?, ?, ?, ?)`
      );
      const insertPayment = db.prepare(
        `INSERT INTO invoice_payments (invoice_id, paid_at, amount_cents, currency, payment_method, bank_name_cipher, cheque_number, reference, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const item of lineItems) {
        insertLineItem.run(
          invoiceId,
          item.label,
          item.quantity,
          item.unitAmountHtCents,
          item.vatRate,
          item.displayOrder
        );
      }

      for (const payment of payments) {
        insertPayment.run(
          invoiceId,
          payment.paidAt,
          payment.amountCents,
          payment.currency,
          payment.paymentMethod,
          payment.bankName ? encryptSensitiveField(payment.bankName) : '',
          payment.chequeNumber,
          payment.reference,
          payment.notes,
          req.user.sub
        );
      }

      // Rétrocession habituelle du praticien, figée sur la facture : changer son taux ne touche pas le passé.
      // Consultation sans praticien (ou pas de consultation) : la facture est à la personne qui l'émet, si elle consulte.
      const consultationOwnerId = invoiceOwnerFinder()(invoiceId);
      const ownerUserId = consultationOwnerId
        ?? resolveOwnerScope({ userId: req.user.sub, access: req.userAccess, officeIds: [effectiveOfficeId] }).ownerUserId;
      db.prepare(
        `INSERT INTO accounting_operation_meta (source_type, source_id, owner_user_id, retrocession_percent, retrocession_recipient, retrocession_user_id)
       SELECT 'invoice', ?, ?, retrocession_percent, retrocession_recipient, retrocession_user_id FROM users WHERE id = ?`
      ).run(invoiceId, consultationOwnerId === null ? ownerUserId : null, ownerUserId);
      const retrocessionWaived = req.body?.waiveRetrocession === true
        && setRetrocessionWaived(db, { invoiceId, userId: req.user.sub, waived: true });

      return { invoiceId, invoiceNumber, retrocessionWaived };
    });

    const { invoiceId, invoiceNumber, retrocessionWaived } = createInvoice();

    writeAuditLog(req.user.sub, 'CREATE', 'invoices', String(invoiceId), {
      patientId,
      invoiceNumber,
      amountCents,
      lineItemCount: lineItems.length,
      paymentCount: payments.length,
      ...(retrocessionWaived ? { retrocessionWaived } : {})
    });

    return res.status(201).json({ invoiceId, invoiceNumber, retrocession: invoiceRetrocession(invoiceId), issuer: invoiceIssuer(invoiceId) });
  });

  // Rétrocession habituelle du praticien de la consultation, montrée avant de facturer.
  app.get('/api/billing/usual-retrocession/:userId', authMiddleware, requirePermission('invoice-consultation'), (req, res) => {
    const ownerUserId = Number(req.params.userId);
    const officeIds = getAccessibleBillingOfficeIds(req.userAccess);
    const shared = Number.isInteger(ownerUserId) && ownerUserId > 0
      ? getUserOfficeIds(ownerUserId).filter((id) => officeIds.includes(id)) : [];
    if (Number(req.user.sub) !== ownerUserId && !shared.some((officeId) => canActOnBillingOf(req, officeId, ownerUserId))) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }
    return res.json({ retrocession: { ...usualRetrocession(db, ownerUserId, practitionerFinder()), waived: null } });
  });

  // Rétrocession d'une facture : l'exception au taux habituel, choisie depuis la consultation.
  // « waived » la retire (ou la remet) sans toucher au taux ni au bénéficiaire.
  const invoiceRetrocessionSchema = z.union([z.object({ waived: z.boolean() }), z.object({
    percent: z.number().min(0).max(100),
    userId: z.number().int().positive().nullable()
  }).refine((value) => value.percent === 0 || value.userId !== null, 'Choisissez le praticien à qui reverser.')]);

  app.put('/api/billing/invoices/:id/retrocession', authMiddleware, requirePermission('invoice-consultation'), (req, res) => {
    const parsed = invoiceRetrocessionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Indiquez un taux entre 0 et 100 et le praticien à qui reverser.' });
    }
    const invoice = db.prepare('SELECT id, office_id, status FROM invoices WHERE id = ?').get(Number(req.params.id));
    if (!invoice) {
      return res.status(404).json({ message: 'Facture introuvable' });
    }
    const officeIds = getScopedBillingOfficeIds(req.userAccess, invoice.office_id);
    if (invoice.office_id == null || officeIds.length === 0) {
      return res.status(403).json({ message: 'Acces refuse - facture d\'un autre cabinet' });
    }
    if (invoice.status === 'annulee') {
      return res.status(409).json({ message: 'Cette facture est annulée.' });
    }
    const ownerUserId = invoiceOwnerFinder()(invoice.id);
    const scope = resolveOwnerScope({ userId: req.user.sub, access: req.userAccess, officeIds, requested: ownerUserId ?? 'all' });
    if (scope.denied) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }
    // Un taux mis à 0 retire aussi la rétrocession : le bénéficiaire doit le voir comme avec le bouton.
    const waived = 'waived' in parsed.data ? parsed.data.waived : parsed.data.percent === 0;
    if (('waived' in parsed.data || waived) && setRetrocessionWaived(db, { invoiceId: Number(invoice.id), userId: req.user.sub, waived })) {
      writeAuditLog(req.user.sub, 'UPDATE', 'invoices', String(invoice.id), { retrocessionWaived: waived });
      return res.json({ retrocession: invoiceRetrocession(invoice.id) });
    }
    if ('waived' in parsed.data) {
      return res.status(409).json({ message: 'Cette facture n\'a pas de rétrocession.' });
    }
    const { percent, userId } = parsed.data;
    const recipientUserId = percent === 0 ? null : userId;
    const retrocessionError = retrocessionRecipientError(ownerUserId, recipientUserId, officeIds);
    if (retrocessionError) {
      return res.status(400).json({ message: retrocessionError });
    }
    db.prepare(
      `INSERT INTO accounting_operation_meta (source_type, source_id, retrocession_percent, retrocession_user_id, retrocession_recipient)
     VALUES ('invoice', @id, @percent, @recipient, COALESCE((SELECT trim(first_name || ' ' || last_name) FROM users WHERE id = @recipient), ''))
     ON CONFLICT(source_type, source_id) DO UPDATE SET retrocession_percent = excluded.retrocession_percent,
       retrocession_user_id = excluded.retrocession_user_id, retrocession_recipient = excluded.retrocession_recipient,
       retrocession_waived_at = NULL, retrocession_waived_by = NULL, updated_at = CURRENT_TIMESTAMP`
    ).run({ id: invoice.id, percent, recipient: recipientUserId });
    writeAuditLog(req.user.sub, 'UPDATE', 'invoices', String(invoice.id), { retrocessionPercent: percent, retrocessionUserId: recipientUserId });
    return res.json({ retrocession: invoiceRetrocession(invoice.id) });
  });

  function invoiceRetrocession(invoiceId) {
    const row = db.prepare(
      `SELECT m.retrocession_percent, m.retrocession_recipient, m.retrocession_user_id, trim(u.first_name || ' ' || u.last_name) AS name, u.username,
            m.retrocession_waived_at, COALESCE(NULLIF(trim(w.first_name || ' ' || w.last_name), ''), w.username, '') AS waived_by
     FROM accounting_operation_meta m LEFT JOIN users u ON u.id = m.retrocession_user_id LEFT JOIN users w ON w.id = m.retrocession_waived_by
     WHERE m.source_type = 'invoice' AND m.source_id = ?`
    ).get(invoiceId);
    return {
      percent: Number(row?.retrocession_percent ?? 0),
      userId: row?.retrocession_user_id ?? null,
      recipient: row?.name || row?.username || row?.retrocession_recipient || '',
      waived: row?.retrocession_waived_at ? { at: row.retrocession_waived_at, by: row.waived_by } : null
    };
  }

  // Praticien imprimé sur la facture (identité, codes, signature) : celui de la consultation, pas la
  // personne connectée. Sans compte (praticien parti, reprise de WebOsteo) : le seul nom écrit dans la
  // consultation. null si on ne sait pas qui c'est.
  function invoiceIssuer(/** @type {number} */ invoiceId) {
    const ownerUserId = invoiceOwnerFinder()(invoiceId);
    const issuer = db.prepare(
      `SELECT CASE WHEN TRIM(COALESCE(last_name, '') || COALESCE(first_name, '')) = '' THEN username ELSE last_name END AS lastName,
            first_name AS firstName, name_suffix_text AS nameSuffixText, siret,
            rpps_code AS rppsCode, ape_naf_code AS apeNafCode, adeli_code AS adeliCode, signature_text AS signatureText
     FROM users WHERE id = ?`
    ).get(ownerUserId);
    if (issuer) return issuer;
    const row = db.prepare('SELECT c.practitioner FROM invoices i JOIN consultations c ON c.id = i.consultation_id WHERE i.id = ?').get(invoiceId);
    const lastName = String(row?.practitioner ?? '').trim();
    return lastName
      ? { lastName, firstName: '', nameSuffixText: '', siret: '', rppsCode: '', apeNafCode: '', adeliCode: '', signatureText: '' }
      : null;
  }

  function invoiceHasDepositedPayment(/** @type {number} */ invoiceId) {
    return Boolean(db.prepare(
      `SELECT 1
     FROM accounting_deposit_items di
     INNER JOIN accounting_deposits d ON d.id = di.deposit_id
     WHERE d.is_deleted = 0
       AND ((di.source_type = 'invoice' AND di.source_id = ?)
         OR (di.source_type = 'payment' AND di.source_id IN (SELECT id FROM invoice_payments WHERE invoice_id = ?)))
     LIMIT 1`
    ).get(invoiceId, invoiceId));
  }

  app.delete('/api/billing/invoices/:id', authMiddleware, requirePermission('cancel-invoice'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID invalide' });
    }

    const row = db.prepare('SELECT id, office_id, invoice_number FROM invoices WHERE id = ?').get(id);
    if (!row) {
      return res.status(404).json({ message: 'Facture introuvable' });
    }

    const invoiceOfficeId = row.office_id != null ? Number(row.office_id) : null;
    if (invoiceOfficeId !== null) {
      const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
      if (!isAdmin) {
        const accessibleOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
        if (!accessibleOfficeIds.includes(invoiceOfficeId)) {
          return res.status(403).json({ message: 'Acces refuse - facture d\'un autre cabinet' });
        }
      }
    }

    if (!canActOnBillingOf(req, invoiceOfficeId, invoiceOwnerFinder()(id))) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }

    // L'annulation efface les règlements : la remise garderait son montant sans la ligne du chèque,
    // et le bordereau ne correspondrait plus à la banque.
    if (invoiceHasDepositedPayment(id)) {
      return res.status(409).json({ message: 'Un règlement de cette facture figure dans une remise en banque : retirez d\'abord ce règlement de la remise, puis annulez la facture.' });
    }

    // Annulation conservatrice : une facture émise ne se supprime pas (obligation
    // comptable, numérotation continue). On la conserve avec le statut annulee, on
    // retire ses paiements (l'argent réellement encaissé est reporté sur la facture
    // de remplacement), ce qui garde les totaux encaissés justes sans double compte.
    // Le journal garde les paiements retirés, écrit dans la même transaction : pas d'effacement sans trace.
    const cancelInvoice = db.transaction(() => {
      const payments = db.prepare(
        `SELECT paid_at AS paidAt, amount_cents AS amountCents, currency, payment_method AS paymentMethod,
              cheque_number AS chequeNumber, reference
       FROM invoice_payments WHERE invoice_id = ? ORDER BY datetime(paid_at), id`
      ).all(id);
      db.prepare("UPDATE invoices SET status = 'annulee' WHERE id = ?").run(id);
      db.prepare('DELETE FROM invoice_payments WHERE invoice_id = ?').run(id);
      // « résumé » est lu tel quel par l'écran du journal, « payments » garde le détail.
      const summary = payments.map((payment) => [
        formatEuroCents(payment.amountCents),
        String(payment.paymentMethod ?? '').trim() || 'mode non précisé',
        payment.chequeNumber ? `n° ${payment.chequeNumber}` : '',
        `le ${formatDateFr(payment.paidAt)}`
      ].filter(Boolean).join(' ')).join(' ; ');
      writeAuditLog(req.user.sub, 'CANCEL', 'invoices', String(id), {
        résumé: `Facture ${row.invoice_number} annulée, ${summary ? `règlement retiré : ${summary}` : 'sans règlement'}`,
        payments
      });
    });
    cancelInvoice();

    return res.json({ ok: true });
  });

  const formatEuroCents = (/** @type {number} */ cents) => `${(Number(cents ?? 0) / 100).toFixed(2).replace('.', ',')} €`;

  // L'application ne gère pas de trop-perçu (ni avoir, ni solde patient) : un total réglé supérieur au
  // montant de la facture est une faute de frappe, qui gonflerait le livre des recettes.
  function describeOverpayment(/** @type {{ amountCents: number }[]} */ payments, /** @type {number} */ invoiceAmountCents) {
    const paidCents = payments.reduce((sum, payment) => sum + Number(payment.amountCents ?? 0), 0);
    if (paidCents <= invoiceAmountCents) {
      return null;
    }
    return `Le total réglé (${formatEuroCents(paidCents)}) dépasse le montant de la facture (${formatEuroCents(invoiceAmountCents)}). Vérifiez les montants saisis.`;
  }

  const CANCELLED_INVOICE_PAYMENT_MESSAGE = 'Facture annulée : elle ne peut plus recevoir de règlement.';

  app.put('/api/billing/invoices/:id/payments', authMiddleware, requirePermission('mark-payment'), (req, res) => {
    const invoiceId = Number(req.params.id);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      return res.status(400).json({ message: 'ID invalide' });
    }

    const invoice = db.prepare(
      `SELECT id, amount_cents, status, office_id
     FROM invoices
     WHERE id = ?`
    ).get(invoiceId);

    if (!invoice) {
      return res.status(404).json({ message: 'Facture introuvable' });
    }

    const invoiceOfficeId = invoice.office_id != null ? Number(invoice.office_id) : null;
    if (invoiceOfficeId !== null) {
      const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
      if (!isAdmin) {
        const accessibleOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
        if (!accessibleOfficeIds.includes(invoiceOfficeId)) {
          return res.status(403).json({ message: 'Acces refuse - facture d\'un autre cabinet' });
        }
      }
    }

    if (!canActOnBillingOf(req, invoiceOfficeId, invoiceOwnerFinder()(invoiceId))) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }

    if (invoice.status === 'annulee') {
      return res.status(409).json({ message: CANCELLED_INVOICE_PAYMENT_MESSAGE });
    }
    // Remplacer les règlements les recrée : un règlement déjà remis en banque perdrait sa remise et
    // pourrait être remis une seconde fois.
    if (invoiceHasDepositedPayment(invoiceId)) {
      return res.status(409).json({ message: 'Un règlement de cette facture figure dans une remise en banque : retirez-le d\'abord de la remise.' });
    }

    const payments = normalizeInvoicePayments(
      req.body?.payments,
      '',
      'EUR',
      0,
      new Date().toISOString()
    );
    if (payments.some((payment) => !isRealDate(payment.paidAt))) {
      return res.status(400).json({ message: INVALID_DATE_MESSAGE });
    }
    if (payments.some((payment) => inferPaymentMethodSystemKey(payment.paymentMethod) === 'cheque' && (!String(payment.bankName ?? '').trim() || !String(payment.chequeNumber ?? '').trim()))) {
      return res.status(400).json({ message: 'La banque et le numero de chèque sont obligatoires pour un paiement par chèque.' });
    }
    const overpayment = describeOverpayment(payments, Number(invoice.amount_cents ?? 0));
    if (overpayment) {
      return res.status(400).json({ message: overpayment });
    }

    const replacePayments = db.transaction(() => {
      db.prepare('DELETE FROM invoice_payments WHERE invoice_id = ?').run(invoiceId);

      for (const payment of payments) {
        appendInvoicePayment(invoiceId, payment, req.user.sub);
      }
      refreshInvoicePaymentState(invoiceId);
    });

    replacePayments();

    const detail = getInvoiceDetail(invoiceId);
    writeAuditLog(req.user.sub, 'UPDATE', 'invoices', String(invoiceId), {
      paymentCount: payments.length,
      status: detail?.status ?? String(invoice.status ?? '')
    });

    return res.json({ invoice: detail });
  });

  app.post('/api/billing/expenses', authMiddleware, requirePermission('mark-payment'), (req, res) => {
    const occurredAt = String(req.body?.occurredAt ?? '').trim() || new Date().toISOString();
    if (!isRealDate(occurredAt)) {
      return res.status(400).json({ message: INVALID_DATE_MESSAGE });
    }
    const title = String(req.body?.title ?? '').trim();
    const amount = Number(req.body?.amount ?? 0);
    const currency = String(req.body?.currency ?? 'EUR').trim() || 'EUR';
    const officeId = Number(req.body?.officeId);
    const ownerUserId = Number(req.body?.ownerUserId);
    const paymentMethod = String(req.body?.paymentMethod ?? '').trim();
    const notes = String(req.body?.notes ?? '').trim();

    if (!title) {
      return res.status(400).json({ message: 'Titre requis' });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ message: 'Montant invalide' });
    }

    const officeIds = getScopedBillingOfficeIds(req.userAccess, officeId);
    if (!officeIds.length) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }
    const effectiveOfficeId = officeIds[0];

    const validatedOwnerUserId = Number.isInteger(ownerUserId) && ownerUserId > 0 ? ownerUserId : null;
    if (!canActOnBillingOf(req, effectiveOfficeId, validatedOwnerUserId ?? req.user.sub)) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }
    const inserted = db.prepare(
      `INSERT INTO accounting_expenses
      (occurred_at, office_id, owner_user_id, title, amount_cents, currency, payment_method, notes, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      occurredAt,
      effectiveOfficeId,
      validatedOwnerUserId,
      title,
      Math.round(amount * 100),
      currency,
      paymentMethod,
      notes,
      req.user.sub
    );

    writeAuditLog(req.user.sub, 'CREATE', 'billing-expense', String(inserted.lastInsertRowid), {
      officeId: effectiveOfficeId,
      amount
    });

    return res.status(201).json({
      expenseId: Number(inserted.lastInsertRowid)
    });
  });

  // Dépense saisie par erreur : retirée des comptes et des statistiques, gardée en base (is_deleted) et au journal.
  app.delete('/api/billing/expenses/:id', authMiddleware, requirePermission('mark-payment'), (req, res) => {
    const expenseId = Number(req.params.id);
    if (!Number.isInteger(expenseId) || expenseId <= 0) {
      return res.status(400).json({ message: 'ID de dépense invalide' });
    }

    const existing = db.prepare(
      `SELECT e.id, e.office_id, COALESCE(e.owner_user_id, e.created_by) AS owner_user_id, e.occurred_at, e.amount_cents, m.pointed_at
     FROM accounting_expenses e
     LEFT JOIN accounting_operation_meta m ON m.source_type = 'expense' AND m.source_id = e.id
     WHERE e.id = ? AND e.is_deleted = 0`
    ).get(expenseId);
    if (!existing) {
      return res.status(404).json({ message: 'Dépense introuvable' });
    }
    if (!getScopedBillingOfficeIds(req.userAccess, Number(existing.office_id)).length) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }
    if (!canActOnBillingOf(req, existing.office_id, existing.owner_user_id)) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }
    // Pointée, elle figure sur le relevé de compte : ce n'est sans doute pas une erreur.
    if (existing.pointed_at) {
      return res.status(409).json({ message: 'Cette dépense est pointée sur votre relevé de compte : décochez-la d\'abord.' });
    }

    db.transaction(() => {
      db.prepare('UPDATE accounting_expenses SET is_deleted = 1 WHERE id = ?').run(expenseId);
      writeAuditLog(req.user.sub, 'DELETE', 'billing-expense', String(expenseId), {
        officeId: Number(existing.office_id),
        amount: Number(existing.amount_cents) / 100,
        occurredAt: String(existing.occurred_at)
      });
    })();
    return res.status(204).send();
  });

  // Lignes d'une remise en banque (un règlement chacune ; une facture entière pour les remises
  // d'avant) : elles existent, sont du cabinet de la remise et de son type (chèque ou espèces), la personne
  // peut agir pour leur praticien (ou elles sont déjà dans la remise modifiée), et elles ne figurent dans
  // aucune autre remise active. À appeler dans la transaction qui enregistre la remise.
  // Renvoie le montant total des lignes, ou l'erreur à répondre.
  function checkDepositItems(/** @type {{ sourceType: string, sourceId: number }[]} */ items, /** @type {{ officeId: number, type: string, req: any, excludeDepositId?: number | null }} */ { officeId, type, req, excludeDepositId = null }) {
    if (new Set(items.map((item) => `${item.sourceType}:${item.sourceId}`)).size !== items.length) {
      return { status: 400, message: 'Opérations en double dans la remise' };
    }
    const paymentIds = items.filter((item) => item.sourceType === 'payment').map((item) => item.sourceId);
    const invoiceIds = items.filter((item) => item.sourceType === 'invoice').map((item) => item.sourceId);
    let amountCents = 0;
    const paymentInvoiceIds = [];
    const ownerOfInvoice = invoiceOwnerFinder();
    /** @type {Map<string, number | null>} */
    const owners = new Map();

    if (paymentIds.length > 0) {
      const rows = db.prepare(
        `SELECT ip.amount_cents, ip.id, ip.payment_method, i.id AS invoice_id, i.office_id, i.status
       FROM invoice_payments ip
       INNER JOIN invoices i ON i.id = ip.invoice_id
       WHERE ip.id IN (SELECT value FROM json_each(?))`
      ).all(JSON.stringify(paymentIds));
      if (rows.length !== paymentIds.length) {
        return { status: 400, message: 'Operations de remise invalides' };
      }
      if (rows.some((row) => Number(row.office_id) !== Number(officeId))) {
        return { status: 403, message: 'Cabinet inaccessible' };
      }
      if (rows.some((row) => row.status === 'annulee' || !billingPaymentMethodMatchesDepositType(row.payment_method, type))) {
        return { status: 400, message: type === 'especes' ? 'Une remise d\'espèces ne contient que des règlements en espèces.' : 'Une remise de chèques ne contient que des règlements par chèque.' };
      }
      for (const row of rows) {
        amountCents += Number(row.amount_cents ?? 0);
        paymentInvoiceIds.push(Number(row.invoice_id));
        owners.set(`payment:${Number(row.id)}`, ownerOfInvoice(row.invoice_id));
      }
    }

    if (invoiceIds.length > 0) {
      const rows = db.prepare('SELECT office_id, amount_cents FROM invoices WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(invoiceIds));
      if (rows.length !== invoiceIds.length) {
        return { status: 400, message: 'Operations de remise invalides' };
      }
      if (rows.some((row) => Number(row.office_id) !== Number(officeId))) {
        return { status: 403, message: 'Cabinet inaccessible' };
      }
      amountCents += rows.reduce((sum, row) => sum + Number(row.amount_cents ?? 0), 0);
    }

    for (const id of invoiceIds) owners.set(`invoice:${id}`, ownerOfInvoice(id));
    const already = depositItemIds(excludeDepositId);
    if ([...owners].some(([item, owner]) => !already.has(item) && !canActOnBillingOf(req, officeId, owner))) {
      return { status: 403, message: PEER_ACCOUNTING_MESSAGE };
    }

    // Un règlement déjà remis, seul ou avec sa facture entière (remise d'avant), ne se remet pas deux fois.
    const conflict = db.prepare(
      `SELECT 1
     FROM accounting_deposit_items di
     INNER JOIN accounting_deposits d ON d.id = di.deposit_id
     WHERE d.is_deleted = 0
       AND (? IS NULL OR di.deposit_id <> ?)
       AND (
         (di.source_type = 'payment' AND (
           di.source_id IN (SELECT value FROM json_each(?))
           OR di.source_id IN (SELECT id FROM invoice_payments WHERE invoice_id IN (SELECT value FROM json_each(?)))
         ))
         OR (di.source_type = 'invoice' AND di.source_id IN (SELECT value FROM json_each(?)))
       )
     LIMIT 1`
    ).get(
      excludeDepositId, excludeDepositId,
      JSON.stringify(paymentIds),
      JSON.stringify(invoiceIds),
      JSON.stringify([...invoiceIds, ...paymentInvoiceIds])
    );
    if (conflict) {
      return { status: 409, message: 'Certains règlements figurent déjà dans une autre remise en banque.' };
    }
    const distinctOwners = [...new Set(owners.values())];
    return { amountCents, ownerUserId: distinctOwners.length === 1 ? distinctOwners[0] : null };
  }

  /** Lignes d'une remise, telles que l'écran les nomme (« payment:12 »). */
  function depositItemIds(/** @type {number | null} */ depositId) {
    return new Set(db.prepare('SELECT source_type, source_id FROM accounting_deposit_items WHERE deposit_id = ?').all(depositId)
      .map((row) => `${row.source_type}:${Number(row.source_id)}`));
  }

  app.post('/api/billing/deposits', authMiddleware, requirePermission('mark-payment'), (req, res) => {
    const occurredAt = String(req.body?.occurredAt ?? '').trim() || new Date().toISOString();
    if (!isRealDate(occurredAt)) {
      return res.status(400).json({ message: INVALID_DATE_MESSAGE });
    }
    const type = String(req.body?.type ?? 'cheque').trim().toLowerCase() === 'especes' ? 'especes' : 'cheque';
    const title = type === 'especes' ? 'Remise d\'especes' : 'Remise de cheques';
    const amountRaw = Number(req.body?.amount ?? NaN);
    const currency = String(req.body?.currency ?? 'EUR').trim() || 'EUR';
    const officeId = Number(req.body?.officeId);
    const ownerUserId = Number(req.body?.ownerUserId);
    const notes = '';
    const operationIds = Array.isArray(req.body?.operationIds) ? req.body.operationIds : [];

    const userProfile = db
      .prepare(
        `SELECT username, last_name, first_name, bank_name_cipher, iban_cipher
       FROM users
       WHERE id = ?`
      )
      .get(req.user.sub);

    const trigramSeed = [
      String(userProfile?.last_name ?? ''),
      String(userProfile?.first_name ?? ''),
      String(userProfile?.username ?? '')
    ]
      .join('')
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Z0-9]/g, '');

    let trigram = 'USR';
    if (trigramSeed.length >= 3) {
      trigram = trigramSeed.slice(0, 3);
    } else if (trigramSeed.length === 2) {
      trigram = `${trigramSeed}X`;
    } else if (trigramSeed.length === 1) {
      trigram = `${trigramSeed}XX`;
    }

    const occurredAtDate = new Date(occurredAt);
    const safeDate = Number.isNaN(occurredAtDate.getTime()) ? new Date() : occurredAtDate;
    const yyyy = String(safeDate.getFullYear());
    const mm = String(safeDate.getMonth() + 1).padStart(2, '0');
    const dd = String(safeDate.getDate()).padStart(2, '0');
    const depositCode = `${trigram}-${yyyy}${mm}${dd}`;
    const bankNameCipher = String(userProfile?.bank_name_cipher ?? '');
    const accountLabel = safeDecryptField(String(userProfile?.iban_cipher ?? '')).trim();

    const officeIds = getScopedBillingOfficeIds(req.userAccess, officeId);
    if (!officeIds.length) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }
    const effectiveOfficeId = officeIds[0];

    const parsedOperationIds = operationIds.map((value) => parseDepositItemId(value));
    if (parsedOperationIds.some((item) => !item)) {
      return res.status(400).json({ message: 'Operations de remise invalides' });
    }
    const requestedAmountCents = Number.isFinite(amountRaw) && amountRaw > 0 ? Math.round(amountRaw * 100) : 0;
    if (requestedAmountCents <= 0 && parsedOperationIds.length === 0) {
      return res.status(400).json({ message: 'Montant de remise invalide' });
    }

    const validatedOwnerUserId = Number.isInteger(ownerUserId) && ownerUserId > 0 ? ownerUserId : null;
    if (!canActOnBillingOf(req, effectiveOfficeId, validatedOwnerUserId ?? req.user.sub)) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }
    const tx = db.transaction(() => {
      // Contrôle et enregistrement dans la même transaction : deux onglets ne déposent pas deux fois le même chèque.
      const checked = checkDepositItems(parsedOperationIds, { officeId: effectiveOfficeId, type, req });
      if (checked.message) {
        return checked;
      }
      const computedAmountCents = requestedAmountCents > 0 ? requestedAmountCents : checked.amountCents;
      if (computedAmountCents <= 0) {
        return { status: 400, message: 'Montant de remise invalide' };
      }
      // Remise faite pour un seul praticien (par le secrétariat, le responsable) : elle est à lui.
      const depositOwnerUserId = validatedOwnerUserId ?? checked.ownerUserId;
      const inserted = db.prepare(
        `INSERT INTO accounting_deposits
        (occurred_at, office_id, owner_user_id, type, deposit_code, bank_name_cipher, account_label, title, amount_cents, currency, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        occurredAt,
        effectiveOfficeId,
        depositOwnerUserId,
        type,
        depositCode,
        bankNameCipher,
        accountLabel,
        title,
        computedAmountCents,
        currency,
        notes,
        req.user.sub
      );

      const depositId = Number(inserted.lastInsertRowid);
      const insertItem = db.prepare(
        `INSERT OR IGNORE INTO accounting_deposit_items (deposit_id, source_type, source_id)
       VALUES (?, ?, ?)`
      );
      for (const item of parsedOperationIds) {
        insertItem.run(depositId, item.sourceType, item.sourceId);
      }

      return { depositId, computedAmountCents };
    });

    const created = tx();
    if ('message' in created) {
      return res.status(created.status).json({ message: created.message });
    }
    const { depositId, computedAmountCents } = created;

    writeAuditLog(req.user.sub, 'CREATE', 'billing-deposit', String(depositId), {
      officeId: effectiveOfficeId,
      amountCents: computedAmountCents,
      itemCount: parsedOperationIds.length
    });

    return res.status(201).json({ depositId });
  });

  app.get('/api/billing/deposits', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const type = String(req.query.type ?? 'cheque').trim().toLowerCase() === 'especes' ? 'especes' : 'cheque';
    const officeId = Number(req.query.officeId);
    const scopedOfficeIds = getScopedBillingOfficeIds(req.userAccess, officeId);

    if (!scopedOfficeIds.length) {
      return res.json({ deposits: [] });
    }
    const scope = billingOwnerOrRespond(req, res, scopedOfficeIds);
    if (!scope) {
      return;
    }

    const placeholders = scopedOfficeIds.map(() => '?').join(', ');
    const rows = db.prepare(
      `SELECT d.id, d.type, d.deposit_code, d.occurred_at, d.bank_name_cipher, d.account_label, d.title,
            d.amount_cents, d.currency, d.office_id, d.notes, o.name AS office_name,
            d.source_document_cipher <> '' AS has_source_document,
            (
              SELECT COUNT(*)
              FROM accounting_deposit_items di
              WHERE di.deposit_id = d.id
            ) AS cheque_count
     FROM accounting_deposits d
     LEFT JOIN offices o ON o.id = d.office_id
     WHERE d.is_deleted = 0
       AND d.type = ?
       AND d.office_id IN (${placeholders})
       AND (? IS NULL OR COALESCE(d.owner_user_id, d.created_by) = ?)
     ORDER BY datetime(d.occurred_at) DESC, d.id DESC`
    ).all(type, ...scopedOfficeIds, scope.ownerUserId, scope.ownerUserId);

    const itemRows = db.prepare(
      `SELECT deposit_id, source_type, source_id
     FROM accounting_deposit_items
     WHERE deposit_id IN (${rows.map(() => '?').join(', ') || 'NULL'})`
    ).all(...rows.map((row) => Number(row.id)));

    const itemMap = new Map();
    for (const row of itemRows) {
      const key = Number(row.deposit_id);
      if (!itemMap.has(key)) {
        itemMap.set(key, []);
      }
      itemMap.get(key).push(`${row.source_type}:${Number(row.source_id)}`);
    }

    return res.json({
      deposits: rows.map((row) => ({
        id: Number(row.id),
        type: row.type === 'especes' ? 'especes' : 'cheque',
        code: String(row.deposit_code ?? '').trim(),
        occurredAt: String(row.occurred_at),
        bankName: safeDecryptField(String(row.bank_name_cipher ?? '')).trim(),
        accountLabel: String(row.account_label ?? '').trim(),
        chequeCount: Number(row.cheque_count ?? 0),
        amountCents: Number(row.amount_cents ?? 0),
        currency: String(row.currency ?? 'EUR'),
        officeId: row.office_id != null ? Number(row.office_id) : null,
        officeName: String(row.office_name ?? '').trim(),
        title: String(row.title ?? '').trim(),
        notes: String(row.notes ?? '').trim(),
        hasSourceDocument: Number(row.has_source_document) === 1,
        operationIds: itemMap.get(Number(row.id)) ?? []
      }))
    });
  });

  app.get('/api/billing/deposit-candidates', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const type = String(req.query.type ?? 'cheque').trim().toLowerCase() === 'especes' ? 'especes' : 'cheque';
    const officeId = Number(req.query.officeId);
    const currentDepositIdRaw = Number(req.query.currentDepositId);
    const currentDepositId = Number.isInteger(currentDepositIdRaw) && currentDepositIdRaw > 0
      ? currentDepositIdRaw
      : null;
    const scopedOfficeIds = getScopedBillingOfficeIds(req.userAccess, officeId);

    if (!scopedOfficeIds.length) {
      return res.json({ candidates: [] });
    }
    const scope = billingOwnerOrRespond(req, res, scopedOfficeIds);
    if (!scope) {
      return;
    }

    if (currentDepositId != null) {
      const currentDeposit = db.prepare(
        `SELECT id, office_id, type, COALESCE(owner_user_id, created_by) AS owner_user_id
       FROM accounting_deposits
       WHERE id = ? AND is_deleted = 0`
      ).get(currentDepositId);

      if (!currentDeposit) {
        return res.status(404).json({ message: 'Remise introuvable' });
      }

      if (!scopedOfficeIds.includes(Number(currentDeposit.office_id))) {
        return res.status(403).json({ message: 'Cabinet inaccessible' });
      }

      if (!canActOnBillingOf(req, currentDeposit.office_id, currentDeposit.owner_user_id)) {
        return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
      }

      const currentType = String(currentDeposit.type ?? '').trim().toLowerCase() === 'especes' ? 'especes' : 'cheque';
      if (currentType !== type) {
        return res.status(400).json({ message: 'Type de remise incoherent' });
      }
    }

    const placeholders = scopedOfficeIds.map(() => '?').join(', ');
    // Une ligne par règlement (montant et mode de ce règlement), pas par facture : une facture réglée
    // 40 € par chèque et 20 € en espèces donne un chèque de 40 €. Un règlement déjà remis, seul ou
    // avec sa facture entière (remise d'avant), n'est plus proposé.
    const rows = db.prepare(
      `SELECT i.id, i.patient_id, i.consultation_id, i.invoice_number, i.issued_at, i.office_id,
            p.cipher_full_name,
            ip.id AS payment_id, ip.amount_cents, ip.payment_method, ip.paid_at, ip.bank_name_cipher, ip.cheque_number, ip.notes AS payment_notes
     FROM invoice_payments ip
     INNER JOIN invoices i ON i.id = ip.invoice_id
     INNER JOIN patients p ON p.id = i.patient_id
     WHERE i.office_id IN (${placeholders})
       AND i.status <> 'annulee'
       AND NOT EXISTS (
         SELECT 1
         FROM accounting_deposit_items di
         INNER JOIN accounting_deposits d ON d.id = di.deposit_id
         WHERE d.is_deleted = 0
           AND (? IS NULL OR di.deposit_id <> ?)
           AND ((di.source_type = 'payment' AND di.source_id = ip.id) OR (di.source_type = 'invoice' AND di.source_id = i.id))
       )
     ORDER BY datetime(ip.paid_at) DESC, ip.id DESC`
    ).all(...scopedOfficeIds, currentDepositId, currentDepositId);

    const extractGroupRef = (notes) => {
      const match = String(notes ?? '').match(/\[encaissement groupe\s+([^\]]+)\]/);
      return match ? match[1] : null;
    };

    // Les lignes déjà dans la remise modifiée restent proposées, même celles d'un autre praticien (remise d'avant).
    const ownerOfInvoice = invoiceOwnerFinder();
    const already = depositItemIds(currentDepositId);
    const isInScope = (row) => scope.ownerUserId == null || ownerOfInvoice(row.id) === scope.ownerUserId
      || already.has(`payment:${Number(row.payment_id)}`) || already.has(`invoice:${Number(row.id)}`);
    const candidates = rows
      .filter((row) => billingPaymentMethodMatchesDepositType(row.payment_method, type) && isInScope(row))
      .map((row) => ({
        operationId: `payment:${Number(row.payment_id)}`,
        sourceId: Number(row.id),
        patientId: row.patient_id != null ? Number(row.patient_id) : null,
        consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
        occurredAt: String(row.issued_at),
        patientName: decryptSensitiveField(row.cipher_full_name),
        invoiceNumber: String(row.invoice_number ?? '').trim(),
        amountCents: Number(row.amount_cents ?? 0),
        currency: 'EUR',
        paymentMethod: String(row.payment_method ?? '').trim(),
        officeId: row.office_id != null ? Number(row.office_id) : null,
        groupRef: extractGroupRef(row.payment_notes),
        bankName: safeDecryptField(String(row.bank_name_cipher ?? '')).trim(),
        chequeNumber: String(row.cheque_number ?? '').trim(),
        comment: visiblePaymentComment(row.payment_notes),
        paidAt: row.paid_at != null ? String(row.paid_at) : null
      }));

    return res.json({ candidates });
  });

  app.patch('/api/billing/deposits/:id', authMiddleware, requirePermission('mark-payment'), (req, res) => {
    const depositId = Number(req.params.id);
    if (!Number.isInteger(depositId) || depositId <= 0) {
      return res.status(400).json({ message: 'ID de remise invalide' });
    }

    const existing = db.prepare('SELECT id, office_id, type, COALESCE(owner_user_id, created_by) AS owner_user_id FROM accounting_deposits WHERE id = ? AND is_deleted = 0').get(depositId);
    if (!existing) {
      return res.status(404).json({ message: 'Remise introuvable' });
    }

    const officeIds = getScopedBillingOfficeIds(req.userAccess, Number(existing.office_id));
    if (!officeIds.length) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }
    if (!canActOnBillingOf(req, existing.office_id, existing.owner_user_id)) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }

    const occurredAt = String(req.body?.occurredAt ?? '').trim() || new Date().toISOString();
    if (!isRealDate(occurredAt)) {
      return res.status(400).json({ message: INVALID_DATE_MESSAGE });
    }
    const code = String(req.body?.code ?? '').trim();
    const bankName = String(req.body?.bankName ?? '').trim();
    const accountLabel = String(req.body?.accountLabel ?? '').trim();
    const title = String(req.body?.title ?? '').trim() || 'Remise';
    const notes = String(req.body?.notes ?? '').trim();
    const amount = Number(req.body?.amount ?? 0);
    const operationIds = Array.isArray(req.body?.operationIds) ? req.body.operationIds : null;
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ message: 'Montant invalide' });
    }

    /** @type {any[] | null} */
    const parsedOperationIds = operationIds ? operationIds.map((value) => parseDepositItemId(value)) : null;
    if (parsedOperationIds?.some((item) => !item)) {
      return res.status(400).json({ message: 'Operations de remise invalides' });
    }

    const tx = db.transaction(() => {
      if (parsedOperationIds) {
        const checked = checkDepositItems(parsedOperationIds, { officeId: Number(existing.office_id), type: existing.type === 'especes' ? 'especes' : 'cheque', req, excludeDepositId: depositId });
        if (checked.message) {
          return checked;
        }
      }
      db.prepare(
        `UPDATE accounting_deposits
       SET occurred_at = ?, deposit_code = ?, bank_name_cipher = ?, account_label = ?, title = ?, notes = ?, amount_cents = ?
       WHERE id = ?`
      ).run(
        occurredAt,
        code,
        bankName ? encryptSensitiveField(bankName) : '',
        accountLabel,
        title,
        notes,
        Math.round(amount * 100),
        depositId
      );

      if (parsedOperationIds) {
        db.prepare('DELETE FROM accounting_deposit_items WHERE deposit_id = ?').run(depositId);
        const insertItem = db.prepare(
          `INSERT OR IGNORE INTO accounting_deposit_items (deposit_id, source_type, source_id)
         VALUES (?, ?, ?)`
        );
        for (const item of parsedOperationIds) {
          insertItem.run(depositId, item.sourceType, item.sourceId);
        }
      }
      return null;
    });

    const refused = tx();
    if (refused) {
      return res.status(refused.status).json({ message: refused.message });
    }

    return res.status(204).send();
  });

  app.delete('/api/billing/deposits/:id', authMiddleware, requirePermission('mark-payment'), (req, res) => {
    const depositId = Number(req.params.id);
    if (!Number.isInteger(depositId) || depositId <= 0) {
      return res.status(400).json({ message: 'ID de remise invalide' });
    }

    const existing = db.prepare('SELECT id, office_id, COALESCE(owner_user_id, created_by) AS owner_user_id FROM accounting_deposits WHERE id = ? AND is_deleted = 0').get(depositId);
    if (!existing) {
      return res.status(404).json({ message: 'Remise introuvable' });
    }

    const officeIds = getScopedBillingOfficeIds(req.userAccess, Number(existing.office_id));
    if (!officeIds.length) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }
    if (!canActOnBillingOf(req, existing.office_id, existing.owner_user_id)) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }

    db.prepare('UPDATE accounting_deposits SET is_deleted = 1 WHERE id = ?').run(depositId);
    return res.status(204).send();
  });

  app.get('/api/billing/deposits/:id/source-document', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const row = db.prepare(
      'SELECT office_id, deposit_code, source_document_cipher, COALESCE(owner_user_id, created_by) AS owner_user_id FROM accounting_deposits WHERE id = ? AND is_deleted = 0'
    ).get(Number(req.params.id) || 0);
    if (!row || !row.source_document_cipher) {
      return res.status(404).json({ message: 'Bordereau d\'origine introuvable' });
    }
    if (!getScopedBillingOfficeIds(req.userAccess, Number(row.office_id)).length) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }
    if (!canActOnBillingOf(req, row.office_id, row.owner_user_id)) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="bordereau-origine-${String(row.deposit_code || req.params.id).replace(/[^\w.-]/g, '_')}.pdf"`);
    return res.send(Buffer.from(safeDecryptField(row.source_document_cipher), 'base64'));
  });

  app.get('/api/billing/deposits/:id/detail', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const depositId = Number(req.params.id);
    if (!Number.isInteger(depositId) || depositId <= 0) {
      return res.status(400).json({ message: 'ID de remise invalide' });
    }

    const row = db.prepare(
      `SELECT d.id, d.type, d.deposit_code, d.occurred_at, d.bank_name_cipher, d.account_label, d.title,
            d.amount_cents, d.currency, d.office_id, d.notes, COALESCE(d.owner_user_id, d.created_by) AS owner_user_id,
            o.name AS office_name, o.address_line1, o.address_line2, o.postal_code, o.city, o.country, o.phone_landline, o.email
     FROM accounting_deposits d
     LEFT JOIN offices o ON o.id = d.office_id
     WHERE d.id = ? AND d.is_deleted = 0`
    ).get(depositId);

    if (!row) {
      return res.status(404).json({ message: 'Remise introuvable' });
    }

    const officeIds = getScopedBillingOfficeIds(req.userAccess, Number(row.office_id));
    if (!officeIds.length) {
      return res.status(403).json({ message: 'Cabinet inaccessible' });
    }

    if (!canActOnBillingOf(req, row.office_id, row.owner_user_id)) {
      return res.status(403).json({ message: PEER_ACCOUNTING_MESSAGE });
    }

    // Une ligne par règlement remis, à son montant. Remise d'avant (facture entière) : une ligne par
    // facture, au montant de la facture, avec son premier règlement pour la banque et le numéro.
    const items = db.prepare(
      `SELECT di.source_type, di.source_id, i.invoice_number, i.issued_at, p.cipher_full_name,
            ip.amount_cents, ip.bank_name_cipher, ip.cheque_number, ip.notes AS payment_notes, ip.paid_at
     FROM accounting_deposit_items di
     INNER JOIN invoice_payments ip ON ip.id = di.source_id
     INNER JOIN invoices i ON i.id = ip.invoice_id
     INNER JOIN patients p ON p.id = i.patient_id
     WHERE di.deposit_id = ? AND di.source_type = 'payment'
     UNION ALL
     SELECT di.source_type, di.source_id, i.invoice_number, i.issued_at, p.cipher_full_name,
            i.amount_cents, ip.bank_name_cipher, ip.cheque_number, ip.notes AS payment_notes, ip.paid_at
     FROM accounting_deposit_items di
     INNER JOIN invoices i ON i.id = di.source_id
     INNER JOIN patients p ON p.id = i.patient_id
     LEFT JOIN invoice_payments ip ON ip.id = (SELECT MIN(id) FROM invoice_payments WHERE invoice_id = i.id)
     WHERE di.deposit_id = ? AND di.source_type = 'invoice'
     ORDER BY 4 DESC, 2 DESC`
    ).all(depositId, depositId);

    const extractGroupRef = (notes) => {
      const match = String(notes ?? '').match(/\[encaissement groupe\s+([^\]]+)\]/);
      return match ? match[1] : null;
    };

    return res.json({
      detail: {
        deposit: {
          id: Number(row.id),
          type: row.type === 'especes' ? 'especes' : 'cheque',
          code: String(row.deposit_code ?? '').trim(),
          occurredAt: String(row.occurred_at),
          bankName: safeDecryptField(String(row.bank_name_cipher ?? '')).trim(),
          accountLabel: String(row.account_label ?? '').trim(),
          chequeCount: items.length,
          amountCents: Number(row.amount_cents ?? 0),
          currency: String(row.currency ?? 'EUR'),
          officeId: row.office_id != null ? Number(row.office_id) : null,
          officeName: String(row.office_name ?? '').trim(),
          title: String(row.title ?? '').trim(),
          notes: String(row.notes ?? '').trim(),
          operationIds: items.map((item) => `${item.source_type}:${Number(item.source_id)}`)
        },
        office: {
          id: row.office_id != null ? Number(row.office_id) : null,
          name: String(row.office_name ?? '').trim(),
          address1: String(row.address_line1 ?? '').trim(),
          address2: String(row.address_line2 ?? '').trim(),
          postalCode: String(row.postal_code ?? '').trim(),
          city: String(row.city ?? '').trim(),
          phone: String(row.phone_landline ?? '').trim(),
          email: String(row.email ?? '').trim()
        },
        items: items.map((item) => ({
          operationId: `${item.source_type}:${Number(item.source_id)}`,
          occurredAt: String(item.issued_at),
          patientName: decryptSensitiveField(item.cipher_full_name),
          invoiceNumber: String(item.invoice_number ?? '').trim(),
          amountCents: Number(item.amount_cents ?? 0),
          currency: 'EUR',
          groupRef: extractGroupRef(item.payment_notes),
          bankName: safeDecryptField(String(item.bank_name_cipher ?? '')).trim(),
          chequeNumber: String(item.cheque_number ?? '').trim(),
          paidAt: item.paid_at != null ? String(item.paid_at) : null
        }))
      }
    });
  });

  // Pointage : le praticien coche les opérations retrouvées sur son relevé de compte. Aucun montant ne change.
  app.put('/api/billing/operations/:id/pointage', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const operation = parseBillingOperationId(req.params.id);
    if (!operation || typeof req.body?.pointed !== 'boolean') {
      return res.status(400).json({ message: 'Opération invalide' });
    }
    const table = { invoice: 'invoices', expense: 'accounting_expenses', deposit: 'accounting_deposits' }[operation.sourceType];
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(operation.sourceId);
    const officeIds = getScopedBillingOfficeIds(req.userAccess, row?.office_id);
    if (!row || row.office_id == null || officeIds.length === 0) {
      return res.status(404).json({ message: 'Opération introuvable' });
    }
    const ownerUserId = operation.sourceType === 'invoice' ? invoiceOwnerFinder()(row.id) : row.owner_user_id ?? row.created_by;
    if (resolveOwnerScope({ userId: req.user.sub, access: req.userAccess, officeIds, requested: ownerUserId ?? 'all' }).denied) {
      return res.status(404).json({ message: 'Opération introuvable' });
    }
    db.prepare(
      `INSERT INTO accounting_operation_meta (source_type, source_id, pointed_at) VALUES (@type, @id, @at)
     ON CONFLICT(source_type, source_id) DO UPDATE SET pointed_at = excluded.pointed_at`
    ).run({ type: operation.sourceType, id: operation.sourceId, at: req.body.pointed ? new Date().toISOString() : null });
    writeAuditLog(req.user.sub, 'UPDATE', 'billing-operations', String(req.params.id), { pointed: req.body.pointed });
    return res.status(204).end();
  });

  app.get('/api/billing/export', authMiddleware, requirePermission('export-billing'), (req, res) => {
    const format = String(req.query.format ?? 'json').trim().toLowerCase();
    if (!['json', 'excel'].includes(format)) {
      return res.status(400).json({ message: 'Format invalide' });
    }

    const mode = String(req.query.mode ?? 'standard').trim().toLowerCase();
    if (!['standard', 'analytical'].includes(mode)) {
      return res.status(400).json({ message: 'Mode d\'export invalide' });
    }

    const range = buildBillingDateRange(req.query.from, req.query.to);
    const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
    const filterOfficeIds = billingOfficeScopeOrRespond(req, res);
    if (!filterOfficeIds) {
      return;
    }
    const scope = billingOwnerOrRespond(req, res, filterOfficeIds);
    if (!scope) {
      return;
    }

    const payload = getBillingOperationsData({
      userId: req.user.sub,
      access: req.userAccess,
      fromIso: range.fromIso,
      toIso: range.toIso,
      availableOfficeIds,
      filterOfficeIds,
      ownerUserId: scope.ownerUserId
    });

    const datePart = localDateKey(new Date());
    if (format === 'json') {
      const fileName = `comptabilite-${mode}-${datePart}.json`;
      const officeNameById = new Map((payload.offices ?? []).map((office) => [Number(office.id), String(office.name ?? '').trim()]));
      const ownerNameById = new Map((payload.users ?? []).map((user) => [Number(user.id), String(user.displayName ?? '').trim()]));
      const operations = mode === 'analytical'
        ? payload.operations.map((row) => ({
          ...row,
          officeName: row.officeId != null ? String(officeNameById.get(Number(row.officeId)) ?? '') : '',
          ownerDisplayName: row.ownerUserId != null ? String(ownerNameById.get(Number(row.ownerUserId)) ?? '') : ''
        }))
        : payload.operations;

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      return res.status(200).send(JSON.stringify({
        meta: {
          exportedAt: new Date().toISOString(),
          from: range.fromIso,
          to: range.toIso,
          count: payload.operations.length,
          mode
        },
        stats: payload.stats,
        operations
      }, null, 2));
    }

    const fileName = `comptabilite-${mode}-${datePart}.csv`;
    const officeNameById = new Map((payload.offices ?? []).map((office) => [Number(office.id), String(office.name ?? '').trim()]));
    const ownerNameById = new Map((payload.users ?? []).map((user) => [Number(user.id), String(user.displayName ?? '').trim()]));

    const header = mode === 'analytical'
      ? ['Date', 'Titre', 'Debit', 'Credit', 'Devise', 'Retrocession', 'Montant retrocession', 'Facture', 'Type', 'SourceId', 'Cabinet', 'CabinetId', 'Praticien', 'PraticienId', 'Remise en banque']
      : ['Date', 'Titre', 'Debit', 'Credit', 'Devise', 'Retrocession', 'Montant retrocession', 'Facture', 'Type', 'Remise en banque'];

    const rows = payload.operations.map((row) => [
      row.occurredAt,
      row.title,
      (row.debitCents / 100).toFixed(2),
      (row.creditCents / 100).toFixed(2),
      row.currency,
      row.retrocessionWaived
        ? `Pas de retrocession (${row.retrocessionWaived.recipient})`
        : `${Number(row.retrocessionPercent ?? 0).toFixed(2)}% ${String(row.retrocessionRecipient ?? '').trim()}`.trim(),
      (row.retrocessionCents / 100).toFixed(2),
      row.invoiceNumber,
      row.sourceType,
      ...(mode === 'analytical'
        ? [
          String(row.sourceId),
          row.officeId != null ? String(officeNameById.get(Number(row.officeId)) ?? '') : '',
          row.officeId != null ? String(row.officeId) : '',
          row.ownerUserId != null ? String(ownerNameById.get(Number(row.ownerUserId)) ?? '') : '',
          row.ownerUserId != null ? String(row.ownerUserId) : ''
        ]
        : []),
      // Mouvement de banque, hors recettes : l'argent est déjà compté avec les factures.
      row.bankDepositCents ? (row.bankDepositCents / 100).toFixed(2) : ''
    ]);
    const csv = [header, ...rows]
      .map((line) => line.map((value) => serializeCsvCell(value, ';')).join(';'))
      .join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.status(200).send(`\ufeff${csv}`);
  });

  // Livre des recettes (micro-BNC) : journal chronologique des recettes encaiss\u00e9es
  // (tr\u00e9sorerie), pour une p\u00e9riode et les cabinets accessibles. format=json (d\u00e9faut,
  // pour l'affichage) ou csv (livre t\u00e9l\u00e9chargeable, avec ligne de total).
  app.get('/api/billing/recettes', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const format = String(req.query.format ?? 'json').trim().toLowerCase();
    if (!['json', 'csv'].includes(format)) {
      return res.status(400).json({ message: 'Format invalide' });
    }
    if (format === 'csv') {
      // L'export ne couvre que les cabinets où la personne a aussi le droit d'exporter.
      req.userAccess = restrictAccessToPermissions(req.userAccess, ['export-billing']);
      if (!hasPermission(req.userAccess?.rights, 'export-billing') && !isApplicationSuperAdmin(req.userAccess)) {
        return res.status(403).json({ message: 'Droit d\'export insuffisant' });
      }
    }

    const range = buildBillingDateRange(req.query.from, req.query.to);
    const scopedOfficeIds = billingOfficeScopeOrRespond(req, res);
    if (!scopedOfficeIds) {
      return;
    }
    const scope = billingOwnerOrRespond(req, res, scopedOfficeIds);
    if (!scope) {
      return;
    }

    const journal = getRecettesJournal({
      fromIso: range.fromIso,
      toIso: range.toIso,
      scopedOfficeIds,
      ownerUserId: scope.ownerUserId
    });

    if (format === 'json') {
      return res.status(200).json({
        meta: { from: range.fromIso, to: range.toIso, count: journal.count },
        totalCents: journal.totalCents,
        entries: journal.entries
      });
    }

    const datePart = localDateKey(new Date());
    const fileName = `livre-recettes-${datePart}.csv`;
    const header = ['Date encaissement', 'Client', 'Numero facture', 'Mode de reglement', 'Montant', 'Devise'];
    const rows = journal.entries.map((entry) => [
      localDateKey(String(entry.paidAt ?? '')),
      entry.patientName,
      entry.invoiceNumber,
      entry.paymentMethod,
      (Number(entry.amountCents ?? 0) / 100).toFixed(2),
      entry.currency
    ]);
    const totalRow = ['', '', '', 'TOTAL', (journal.totalCents / 100).toFixed(2), 'EUR'];
    const csv = [header, ...rows, totalRow]
      .map((line) => line.map((value) => serializeCsvCell(value, ';')).join(';'))
      .join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.status(200).send(`\ufeff${csv}`);
  });

  app.get('/api/billing/monthly-revenue', authMiddleware, requirePermission('read-billing-kpis'), (req, res) => {
    const ranges = buildMonthToDateRanges(new Date());
    const availableOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
    const filterOfficeIds = billingOfficeScopeOrRespond(req, res);
    if (!filterOfficeIds) {
      return;
    }

    const scope = billingOwnerOrRespond(req, res, filterOfficeIds);
    if (!scope) {
      return;
    }

    // Ce qui revient au praticien : ses consultations, moins ce qu'il reverse, plus ce qu'il reçoit.
    const statsOf = (/** @type {{ fromIso: string, toIso: string }} */ range) => getBillingOperationsData({
      userId: req.user.sub,
      access: req.userAccess,
      fromIso: range.fromIso,
      toIso: range.toIso,
      availableOfficeIds,
      filterOfficeIds,
      ownerUserId: scope.ownerUserId
    }).stats;
    const revenueCents = (range) => {
      const stats = statsOf(range);
      return stats.creditCents - stats.retrocessionGivenCents + stats.retrocessionReceivedCents;
    };

    return res.json({
      amountCents: revenueCents(ranges.current),
      // Encaissé du 1er au même jour du mois précédent, pour une comparaison à date.
      previousToDateCents: revenueCents(ranges.previousToDate),
      previousToDateDay: ranges.previousToDate.day,
      previousToDateMonth: ranges.previousToDate.month,
      currency: 'EUR'
    });
  });
}
