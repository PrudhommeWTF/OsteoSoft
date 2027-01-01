// Rechiffrement d'une sauvegarde vers la clé de l'instance qui la reçoit (phase 3).
//
// Une sauvegarde contient les données sensibles chiffrées avec la clé de l'instance qui l'a
// produite. Pour la restaurer sur une autre instance (installation chez soi ↔ offre hébergée),
// chaque valeur chiffrée est déchiffrée avec la clé de la sauvegarde puis rechiffrée avec celle
// de l'instance, et la chaîne d'intégrité du journal d'audit est re-signée. La clé de l'instance
// ne change jamais. Tout se fait en mémoire, AVANT d'écrire dans la base : si un seul élément ne
// se rechiffre pas, une erreur est levée et la base n'a pas été touchée.
//
// Fonctions pures : aucun accès à la base, aucune clé ni valeur journalisée.

import { createFieldCrypto } from './crypto.mjs';
import { auditRowIntegrityHash } from './audit.mjs';

/**
 * Champs chiffrés de chaque collection de la sauvegarde.
 * - strict : toujours chiffrés ; une valeur qui ne se déchiffre pas est une erreur.
 * - tolerant : peuvent contenir du texte en clair hérité d'anciennes versions (la restauration
 *   les chiffre alors, comme avant) ; seule une valeur qui a l'allure d'un chiffré illisible
 *   est une erreur.
 * Les métadonnées du journal d'audit (clés en « …Cipher ») sont traitées à part.
 * @type {Record<string, { strict?: string[], tolerant?: string[] }>}
 */
export const BACKUP_CIPHER_FIELDS = {
  patients: { strict: ['cipher_full_name', 'cipher_phone', 'cipher_medical_notes'] },
  appointments: { strict: ['reason_cipher', 'private_label_cipher'] },
  invoices: { strict: ['notes_cipher'] },
  consultationSections: { strict: ['content_cipher'] },
  patientDocuments: { strict: ['title_cipher', 'comment_cipher', 'content_cipher'] },
  userMfaTotp: { strict: ['secret_cipher'] },
  patientPaymentCredits: { strict: ['bank_name_cipher'] },
  smtpAccounts: { strict: ['password_cipher'] },
  microsoft365Accounts: { strict: ['refresh_token_cipher'] },
  patientRelations: { strict: ['relation_cipher'] },
  users: { tolerant: ['bank_name_cipher', 'iban_cipher'] },
  patientAntecedents: { tolerant: ['date_display', 'category', 'description'] },
  consultations: { strict: ['free_note_cipher'], tolerant: ['title'] },
  consultationReasonItems: { tolerant: ['value'] },
  patientDrafts: { tolerant: ['draft_json'] },
  invoicePayments: { tolerant: ['bank_name_cipher'] },
  accountingDeposits: { tolerant: ['bank_name_cipher', 'source_document_cipher'] }
};

/** iv(12) + tag(16) au minimum, en base64 : l'allure d'une valeur chiffrée. @param {string} value */
const looksEncrypted = (value) => value.length >= 40 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value);

/**
 * Applique `transform` à chaque valeur chiffrée non vide de la sauvegarde et renvoie une copie
 * (la sauvegarde d'origine n'est pas modifiée).
 * @param {any} data
 * @param {(value: string, where: { collection: string, field: string, id: unknown, strict: boolean }) => string} transform
 * @returns {any}
 */
export function mapBackupCiphers(data, transform) {
  const out = { ...data };
  for (const [collection, { strict = [], tolerant = [] }] of Object.entries(BACKUP_CIPHER_FIELDS)) {
    if (!Array.isArray(data[collection])) continue;
    out[collection] = data[collection].map((/** @type {any} */ row) => {
      const copy = { ...row };
      for (const [fields, isStrict] of /** @type {const} */ ([[strict, true], [tolerant, false]])) {
        for (const field of fields) {
          const value = copy[field];
          if (value == null || value === '') continue;
          copy[field] = transform(String(value), { collection, field, id: row.id ?? row.user_id, strict: isStrict });
        }
      }
      return copy;
    });
  }
  if (Array.isArray(data.auditLogs)) {
    out.auditLogs = data.auditLogs.map((/** @type {any} */ row) => {
      if (typeof row.metadata !== 'string' || !row.metadata.includes('Cipher')) return row;
      let metadata;
      try { metadata = JSON.parse(row.metadata); } catch { return row; }
      let changed = false;
      /** @param {any} node @returns {any} */
      const walk = (node) => {
        if (Array.isArray(node)) return node.map(walk);
        if (!node || typeof node !== 'object') return node;
        return Object.fromEntries(Object.entries(node).map(([key, value]) => {
          if (key.endsWith('Cipher') && typeof value === 'string' && value) {
            changed = true;
            return [key, transform(value, { collection: 'auditLogs', field: `metadata.${key}`, id: row.id, strict: true })];
          }
          return [key, walk(value)];
        }));
      };
      const next = walk(metadata);
      return changed ? { ...row, metadata: JSON.stringify(next) } : row;
    });
  }
  return out;
}

/**
 * Re-signe la chaîne d'intégrité du journal d'audit avec la clé cible. Un maillon valide avec la
 * clé de la sauvegarde reste valide ; un maillon déjà rompu reste rompu (la preuve d'une
 * altération passée n'est pas effacée).
 * @param {any[]} rows lignes rechiffrées @param {any[]} sourceRows les mêmes, telles que dans la sauvegarde
 * (un détail signé, « v3: », se vérifie avant rechiffrement) @param {Buffer} sourceKey @param {Buffer} targetKey
 */
function resignAuditChain(rows, sourceRows, sourceKey, targetKey) {
  const sourceById = new Map(sourceRows.map((row) => [row.id, row]));
  const signed = rows.filter((row) => row.integrity_hash != null).sort((a, b) => Number(a.id) - Number(b.id));
  /** @type {Map<unknown, string>} */
  const newHashes = new Map();
  let previousOld = '';
  let previousNew = '';
  for (const row of signed) {
    // Même format de maillon que la ligne d'origine (« v2: », « v3: »).
    const valid = auditRowIntegrityHash(sourceKey, previousOld, sourceById.get(row.id)) === row.integrity_hash;
    const next = valid ? auditRowIntegrityHash(targetKey, previousNew, row) : String(row.integrity_hash);
    newHashes.set(row.id, next);
    previousOld = row.integrity_hash;
    previousNew = next;
  }
  return rows.map((row) => (newHashes.has(row.id) ? { ...row, integrity_hash: newHashes.get(row.id) } : row));
}

/**
 * Rechiffre toutes les données sensibles d'une sauvegarde de `sourceKey` vers `targetKey`.
 * Lève une erreur (sans aucune valeur sensible dans le message) au premier élément qui ne se
 * déchiffre pas avec la clé de la sauvegarde.
 * @param {any} data @param {Buffer} sourceKey @param {Buffer} targetKey
 * @returns {any} une copie rechiffrée
 */
export function rekeyBackupData(data, sourceKey, targetKey) {
  const from = createFieldCrypto(() => sourceKey);
  const to = createFieldCrypto(() => targetKey);
  const rekeyed = mapBackupCiphers(data, (value, where) => {
    let plain;
    try {
      plain = from.decryptSensitiveField(value);
    } catch {
      if (!where.strict && !looksEncrypted(value)) return value; // texte en clair hérité
      throw new Error(`Rechiffrement impossible : une donnée (${where.collection}, ${where.field}, n° ${where.id}) `
        + 'ne se déchiffre pas avec la clé de la sauvegarde. Rien n\'a été modifié.');
    }
    return to.encryptSensitiveField(plain);
  });
  if (Array.isArray(rekeyed.auditLogs)) {
    rekeyed.auditLogs = resignAuditChain(rekeyed.auditLogs, data.auditLogs, sourceKey, targetKey);
  }
  return rekeyed;
}

/**
 * Vrai si la sauvegarde a été chiffrée avec une autre clé que `key` : elle contient des valeurs
 * toujours chiffrées et aucune ne se déchiffre avec cette clé (cas d'un .zip, qui ne porte pas
 * sa clé, restauré sur une autre instance).
 * @param {any} data @param {Buffer} key
 */
export function isBackupFromAnotherKey(data, key) {
  const field = createFieldCrypto(() => key);
  let total = 0;
  let readable = 0;
  mapBackupCiphers(data, (value, where) => {
    if (where.strict && where.collection !== 'auditLogs') {
      total += 1;
      try { field.decryptSensitiveField(value); readable += 1; } catch { /* clé différente */ }
    }
    return value;
  });
  return total > 0 && readable === 0;
}
