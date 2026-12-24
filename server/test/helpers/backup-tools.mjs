// Outils des tests de migration : contenu complet d'une base, archives de sauvegarde, et
// empreinte « en clair » d'une sauvegarde (indépendante de la clé de chiffrement).

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';

import { openTestDb } from './harness.mjs';
import { computeBackupDataSha256, decryptBackupArchive, encryptBackupArchive } from '../../lib/backup.mjs';
import { mapBackupCiphers } from '../../lib/backup-rekey.mjs';
import { createFieldCrypto } from '../../lib/crypto.mjs';
import { auditRowIntegrityHash } from '../../lib/audit.mjs';

/** Toutes les lignes de toutes les tables, pour vérifier qu'une base n'a pas bougé. @param {any} server */
export function dumpDatabase(server) {
  const db = openTestDb(server);
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
    return Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
  } finally {
    db.close();
  }
}

/**
 * Vérifie qu'une base n'a pas bougé entre deux relevés, à une exception près : la tentative refusée
 * est tracée dans le journal d'audit (entrée REQUEST en échec, ou évènement de sécurité).
 * @param {Record<string, any[]>} before @param {Record<string, any[]>} after
 */
export function assertDatabaseUnchanged(before, after) {
  const changed = Object.keys({ ...before, ...after })
    .filter((table) => !['audit_logs', 'sqlite_sequence'].includes(table))
    .filter((table) => JSON.stringify(before[table]) !== JSON.stringify(after[table]));
  if (changed.length) throw new Error(`tables modifiées : ${changed.join(', ')}`);
  const added = after.audit_logs.slice(before.audit_logs.length);
  if (JSON.stringify(after.audit_logs.slice(0, before.audit_logs.length)) !== JSON.stringify(before.audit_logs)
    || added.some((row) => row.action !== 'SECURITY' && (row.action !== 'REQUEST' || !String(row.metadata).includes('"success":false')))) {
    throw new Error('le journal d\'audit a été modifié au-delà de la trace de la requête refusée');
  }
}

/** Ouvre une archive .zip ou .osteobackup. @param {Buffer} buffer @param {string} [passphrase] */
export async function openArchive(buffer, passphrase) {
  const zip = await JSZip.loadAsync(passphrase ? decryptBackupArchive(buffer, passphrase) : buffer);
  const read = async (name) => { const text = await zip.file(name)?.async('string'); return text ? JSON.parse(text) : null; };
  return { manifest: await read('manifest.json'), data: await read('data.json'), meta: await read('meta.json'), key: await read('key.json') };
}

/** Refait une archive .osteobackup après modification (empreinte recalculée). */
export async function buildEncryptedArchive({ manifest, data, meta, key }, passphrase) {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify({ ...manifest, dataSha256: computeBackupDataSha256(data) }));
  zip.file('data.json', JSON.stringify(data));
  if (meta) zip.file('meta.json', JSON.stringify(meta));
  if (key) zip.file('key.json', JSON.stringify(key));
  return encryptBackupArchive(await zip.generateAsync({ type: 'nodebuffer' }), passphrase);
}

/** Valeurs en clair d'une sauvegarde (toutes les données chiffrées déchiffrées avec `keyBase64`). */
export function plainBackupData(data, keyBase64) {
  const field = createFieldCrypto(() => Buffer.from(keyBase64, 'base64'));
  return mapBackupCiphers(data, (value, where) => {
    try { return field.decryptSensitiveField(value); } catch (error) {
      if (!where.strict) return value; // texte en clair hérité
      throw error;
    }
  });
}

/** Maillons rompus de la chaîne d'audit d'une sauvegarde, vérifiés avec `keyBase64`. */
export function brokenAuditLinks(auditLogs, keyBase64) {
  const key = Buffer.from(keyBase64, 'base64');
  const rows = auditLogs.filter((row) => row.integrity_hash != null).sort((a, b) => a.id - b.id);
  const broken = [];
  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (auditRowIntegrityHash(key, rows[index - 1].integrity_hash, row) !== row.integrity_hash) {
      broken.push(row.id);
    }
  }
  return broken;
}

/**
 * Empreinte (computeBackupDataSha256) des données en clair, sans ce qui change par nature d'une
 * instance à l'autre : les valeurs chiffrées (vecteurs aléatoires, autre clé) sont remplacées par
 * leur clair, la signature d'audit par sa validité, et l'heure de la dernière sauvegarde est ôtée.
 * @param {any} data @param {string} keyBase64 @param {{ auditUpTo?: number }} [options]
 *   auditUpTo : ne garder que les entrées d'audit jusqu'à cet identifiant (les restaurations et
 *   connexions suivantes en ajoutent).
 */
export function plainFingerprint(data, keyBase64, { auditUpTo = Infinity } = {}) {
  const plain = plainBackupData(data, keyBase64);
  const broken = new Set(brokenAuditLinks(data.auditLogs ?? [], keyBase64));
  plain.auditLogs = (plain.auditLogs ?? [])
    .filter((row) => row.id <= auditUpTo)
    .map((row) => ({ ...row, integrity_hash: row.integrity_hash == null ? null : !broken.has(row.id) }));
  plain.config = (plain.config ?? []).filter((row) => row.key !== 'settings_last_backup_at');
  return computeBackupDataSha256(plain);
}

const LEGACY_FIXTURE = new URL('../fixtures/sauvegarde-avant-phase-3/', import.meta.url);
/** Sauvegardes de référence produites par main avant la phase 3 (données fictives). */
export const legacyFixture = () => ({
  info: JSON.parse(readFileSync(new URL('infos.json', LEGACY_FIXTURE), 'utf8')),
  zip: readFileSync(new URL('sauvegarde.zip', LEGACY_FIXTURE)),
  encrypted: readFileSync(new URL('sauvegarde.osteobackup', LEGACY_FIXTURE))
});

const IMPORT_SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'import-backup.mjs');

/** Lance le script dans le dossier et avec la clé du serveur, comme dans le conteneur. */
export function runImport(server, file, input) {
  return spawnSync(process.execPath, [IMPORT_SCRIPT, '--fichier', file], {
    cwd: server.dir,
    encoding: 'utf8',
    input,
    env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, OSTEOSOFT_DEPLOYMENT: 'hosted' }
  });
}
