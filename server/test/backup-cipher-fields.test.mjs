// Garde-fou : toute donnée chiffrée doit être déclarée dans BACKUP_CIPHER_FIELDS
// (server/lib/backup-rekey.mjs). Sinon, une sauvegarde restaurée sur une autre installation
// garde cette donnée chiffrée avec l'ancienne clé : elle devient illisible.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, createClient, openTestDb, decryptField } from './helpers/harness.mjs';
import { seedBackupData } from './helpers/backup-seed.mjs';
import { openArchive } from './helpers/backup-tools.mjs';
import { BACKUP_CIPHER_FIELDS } from '../lib/backup-rekey.mjs';
import { BACKUP_WHOLE_TABLES } from '../lib/backup.mjs';

const PASSPHRASE = 'phrase-de-passe-des-tests';
/** iv(12) + tag(16) au minimum, en base64 : l'allure d'une valeur chiffrée. */
const looksEncrypted = (value) => value.length >= 40 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
// Les noms de collection suivent le nom de la table en camelCase, sauf ceux-ci.
const COLLECTION_OF_TABLE = { ...Object.fromEntries(BACKUP_WHOLE_TABLES.map(({ table, key }) => [table, key])), draft: 'patientDrafts' };
const collectionOf = (table) => COLLECTION_OF_TABLE[table] ?? table.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const declared = (collection, field) => {
  const { strict = [], tolerant = [] } = BACKUP_CIPHER_FIELDS[collection] ?? {};
  return strict.includes(field) || tolerant.includes(field);
};
const howToFix = (collection, field) =>
  `Ajoutez '${field}' à BACKUP_CIPHER_FIELDS.${collection} dans server/lib/backup-rekey.mjs ` +
  '(dans strict si la valeur est toujours chiffrée, dans tolerant si elle peut contenir du texte en clair d\'une ancienne version).';

describe('sauvegarde : toutes les données chiffrées sont déclarées pour le rechiffrement', () => {
  let server; let data;

  before(async () => {
    server = await startTestServer();
    const client = createClient(server.baseUrl);
    assert.equal((await client.post('/api/setup/demo', {})).status, 201);
    assert.equal((await client.login('admin', 'admin')).status, 200);
    await seedBackupData(client, 'admin');
    const response = await client.postBinary('/api/data-management/backup/encrypted', { passphrase: PASSPHRASE });
    assert.equal(response.status, 200);
    ({ data } = await openArchive(response.buffer, PASSPHRASE));
  });
  after(async () => { await server?.stop(); });

  test('chaque colonne « …_cipher » ou « cipher_… » de la base est déclarée', () => {
    const db = openTestDb(server);
    const missing = []; let found = 0;
    try {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
      for (const { name: table } of tables) {
        for (const { name: column } of db.prepare(`PRAGMA table_info("${table}")`).all()) {
          if (!/_cipher$|^cipher_/.test(column)) continue;
          found += 1;
          const collection = collectionOf(table);
          if (!(collection in data)) missing.push(`La table ${table} a une colonne chiffrée (${column}) mais n'est pas dans la sauvegarde (collection « ${collection} » absente).`);
          else if (!declared(collection, column)) missing.push(`${table}.${column} n'est pas déclarée. ${howToFix(collection, column)}`);
        }
      }
    } finally { db.close(); }
    assert.ok(found >= 10, `seulement ${found} colonnes chiffrées trouvées`);
    assert.deepEqual(missing, [],`\n${missing.join('\n')}`);
  });

  test('chaque valeur de la sauvegarde qui se déchiffre avec la clé est déclarée', () => {
    const missing = new Set(); let checked = 0;
    for (const [collection, rows] of Object.entries(data)) {
      if (collection === 'auditLogs' || !Array.isArray(rows)) continue; // métadonnées d'audit traitées à part
      for (const row of rows) {
        for (const [field, value] of Object.entries(row ?? {})) {
          if (typeof value !== 'string' || !looksEncrypted(value)) continue;
          checked += 1;
          if (declared(collection, field)) continue;
          try { decryptField(server.dataKey, value); } catch { continue; }
          missing.add(`${collection}.${field} contient une valeur chiffrée mais n'est pas déclarée. ${howToFix(collection, field)}`);
        }
      }
    }
    assert.ok(checked >= 10, `seulement ${checked} valeurs chiffrées examinées : le jeu de données ne couvre plus rien`);
    assert.deepEqual([...missing], [],`\n${[...missing].join('\n')}`);
  });
});
