// Garde de la fusion des doublons : toute table liée à une fiche patient doit être reprise par la
// fusion, sinon ses lignes resteraient sur une fiche retirée de la liste.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';
import { MERGE_MOVED_TABLES, MERGE_SPECIAL_TABLES } from '../lib/patient-duplicates.mjs';

test('chaque table liée à une fiche patient est reprise par la fusion des doublons', async () => {
  const server = await startTestServer();
  try {
    await setupCleanInstance(server.baseUrl); // toutes les migrations sont passées
    const db = openTestDb(server);
    const handled = new Set([...MERGE_MOVED_TABLES, ...MERGE_SPECIAL_TABLES]);
    const missing = [];
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name);
    for (const table of tables) {
      if (table === 'patients' || handled.has(table)) continue;
      const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name).filter((name) => /(^|_)patient_id$/.test(name));
      const keys = db.prepare(`PRAGMA foreign_key_list(${table})`).all().filter((fk) => fk.table === 'patients').map((fk) => fk.from);
      for (const column of new Set([...columns, ...keys])) missing.push(`${table}.${column}`);
    }
    db.close();
    assert.deepEqual(missing, [], `Colonne(s) liée(s) à une fiche patient que la fusion des doublons ne reprend pas : ${missing.join(', ')}.
Ajoutez la table à MERGE_MOVED_TABLES dans server/lib/patient-duplicates.mjs si ses lignes suivent simplement la fiche,
ou reprenez-la à part dans POST /api/data-management/duplicates/merge (server/index.mjs) et ajoutez-la à MERGE_SPECIAL_TABLES.`);
    // Et la liste ne nomme pas de table qui n'existe plus.
    assert.deepEqual([...handled].filter((t) => !tables.includes(t)), []);
  } finally {
    await server.stop();
  }
});
