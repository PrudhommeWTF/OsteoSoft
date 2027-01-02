// Paramètres cabinet : fonctions pures de normalisation.
//
// Horaires d'ouverture, durée de séance, devise, format et configuration des
// numéros de facture, titres et contenus de courrier, prestations, méthodes de paiement
// (dont clé système), et normalisation des identifiants de cabinet.
//
// Extraction pure depuis server/index.mjs, comportement inchangé. Les lectures
// et écritures liées à la base (prestations, méthodes de paiement, délégations,
// réglages généraux et agenda, mapOfficeRow) restent dans index.mjs.

import { OFFICE_OPENING_DAY_KEYS } from './agenda.mjs';

// Format d'une heure d'ouverture (HH:MM sur 24 h).
const OFFICE_OPENING_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function createDefaultOfficeOpeningHours() {
  return {
    monday: [],
    tuesday: [],
    wednesday: [],
    thursday: [],
    friday: [],
    saturday: [],
    sunday: []
  };
}

export function normalizeOfficeOpeningHours(/** @type {any} */ rawOpeningHours) {
  const normalized = /** @type {Record<string, any>} */ (createDefaultOfficeOpeningHours());

  if (!rawOpeningHours || typeof rawOpeningHours !== 'object') {
    return normalized;
  }

  for (const day of OFFICE_OPENING_DAY_KEYS) {
    const ranges = Array.isArray(rawOpeningHours[day]) ? rawOpeningHours[day] : [];

    normalized[day] = ranges
      .map((range) => {
        if (!range || typeof range !== 'object') {
          return null;
        }

        const start = String(range.start ?? '').trim();
        const end = String(range.end ?? '').trim();
        if (!OFFICE_OPENING_TIME_PATTERN.test(start) || !OFFICE_OPENING_TIME_PATTERN.test(end)) {
          return null;
        }

        if (start >= end) {
          return null;
        }

        return { start, end };
      })
      .filter(Boolean);
  }

  return normalized;
}

export function parseOfficeOpeningHours(/** @type {any} */ rawJson) {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return createDefaultOfficeOpeningHours();
  }

  try {
    return normalizeOfficeOpeningHours(JSON.parse(rawJson));
  } catch {
    return createDefaultOfficeOpeningHours();
  }
}

export function normalizeOfficeDefaultSessionDurationMinutes(/** @type {any} */ rawValue) {
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed)) {
    return 60;
  }

  return Math.min(Math.max(parsed, 15), 90);
}

export function normalizeOfficeDevise(/** @type {any} */ rawValue) {
  const value = String(rawValue ?? '').trim().toUpperCase();
  return ['EUR', 'USD', 'CHF', 'GBP', 'CAD'].includes(value) ? value : 'EUR';
}

/** Couleur primaire d'OsteoSoft (`$primary` de src/styles.scss) : celle d'un cabinet qui n'a rien choisi. */
export const DEFAULT_INVOICE_COLOR = '#3a68a8';

/** Couleur des factures du cabinet : « #rrggbb », ou « gris » (noir et gris, choisi). Le reste, vide compris : par défaut. */
export function normalizeOfficeInvoiceColor(/** @type {any} */ rawValue) {
  const value = String(rawValue ?? '').trim().toLowerCase();
  return value === 'gris' || /^#[0-9a-f]{6}$/.test(value) ? value : DEFAULT_INVOICE_COLOR;
}

/**
 * Antécédents à cocher du cabinet : des groupes et leurs lignes. `null` : liste d'origine, tenue par l'écran
 * (src/app/core/antecedents.ts). Une ligne n'existe que dans un groupe, sans tenir compte des accents ni des majuscules.
 * @param {any} rawGroups @returns {Array<{ title: string, labels: string[] }> | null}
 */
export function normalizeOfficeAntecedentGroups(rawGroups) {
  if (!Array.isArray(rawGroups)) return null;
  const text = (/** @type {any} */ value) => String(value ?? '').trim().slice(0, 100);
  const seen = new Set();
  return rawGroups.slice(0, 50).map((group, index) => ({
    title: text(group?.title) || `Groupe ${index + 1}`,
    labels: (Array.isArray(group?.labels) ? group.labels : []).slice(0, 100).map(text).filter((/** @type {string} */ label) => {
      const key = label.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      return key && !seen.has(key) && seen.add(key);
    })
  })).filter((group) => group.labels.length > 0);
}

export function parseOfficeAntecedentGroups(/** @type {any} */ rawJson) {
  try {
    return normalizeOfficeAntecedentGroups(JSON.parse(rawJson));
  } catch {
    return null;
  }
}

export function normalizeOfficeInvoiceNumberFormat(/** @type {any} */ rawValue) {
  const value = String(rawValue ?? '').trim();
  return [
    'AAAA-XXXXXX',
    'AAAAMM-XXXXXX',
    'AAAAMMJJ-XXXXXX',
    'AAAAMM-XXXX : RAZ mensuelle (déconseillé)',
    'AAAA-XXXX : RAZ annuel'
  ].includes(value)
    ? value
    : 'AAAA-XXXXXX';
}

export function normalizeOfficeInvoiceNumberingConfiguration(/** @type {any} */ rawValue) {
  const value = String(rawValue ?? '').trim();
  return value === 'Numérotation par praticien' ? value : 'Numérotation globale au cabinet';
}

export function normalizeOfficeLetterTitle(/** @type {any} */ rawValue) {
  return String(rawValue ?? '').trim().slice(0, 200);
}

export function normalizeOfficeLetterContent(/** @type {any} */ rawValue) {
  return String(rawValue ?? '').trim().slice(0, 20000);
}

export function normalizeOfficeServiceTypesPayload(/** @type {any} */ rawServiceTypes) {
  if (!Array.isArray(rawServiceTypes)) {
    return [];
  }

  // Une seule tarification enfant par cabinet : la première cochée l'emporte.
  let childTaken = false;
  return rawServiceTypes
    .map((item, index) => {
      const id = item?.id != null ? Number(item.id) : null;
      const label = String(item?.label ?? '').trim();
      if (!label) {
        return null;
      }

      const isChild = item?.isChild === true && !childTaken;
      childTaken = childTaken || isChild;
      return {
        id: id != null && Number.isInteger(id) && id > 0 ? id : null,
        label,
        amountHtCents: Math.max(0, Math.round((Number(item?.amountHt) || 0) * 100)),
        vatRate: Math.min(Math.max(Number(item?.vatRate) || 0, 0), 100),
        displayOrder: index + 1,
        isChild
      };
    })
    .filter(Boolean);
}

export function getDefaultOfficePaymentMethods() {
  return [
    { systemKey: 'cb', label: 'Carte bleu (CB)', displayOrder: 1 },
    { systemKey: 'especes', label: 'Espèces', displayOrder: 2 },
    { systemKey: 'cheque', label: 'Chèque', displayOrder: 3 }
  ];
}

export function inferPaymentMethodSystemKey(/** @type {any} */ rawLabel) {
  const label = String(rawLabel ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (!label) {
    return null;
  }

  if (label.includes('cb') || label.includes('carte')) {
    return 'cb';
  }
  if (label.includes('espece') || label.includes('especes')) {
    return 'especes';
  }
  if (label.includes('cheque') || label.includes('chq')) {
    return 'cheque';
  }
  return null;
}

export function normalizeOfficePaymentMethodsPayload(/** @type {any} */ rawPaymentMethods) {
  if (!Array.isArray(rawPaymentMethods)) {
    return [];
  }

  return rawPaymentMethods
    .map((item, index) => {
      const id = item?.id != null ? Number(item.id) : null;
      const label = String(item?.label ?? '').trim();
      if (!label) {
        return null;
      }

      return {
        id: id != null && Number.isInteger(id) && id > 0 ? id : null,
        label,
        isActive: Boolean(item?.isActive),
        displayOrder: index + 1
      };
    })
    .filter(Boolean);
}

export function normalizeOfficeIds(/** @type {any} */ officeIds, fallbackOfficeId = null) {
  const normalized = [...new Set((Array.isArray(officeIds) ? officeIds : [])
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0))];

  if (normalized.length > 0) {
    return normalized;
  }

  const fallback = Number(fallbackOfficeId);
  if (Number.isInteger(fallback) && fallback > 0) {
    return [fallback];
  }

  return [];
}
