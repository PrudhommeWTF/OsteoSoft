// Enregistrer une séance : tout ou rien, et un second envoi de la même séance (réponse perdue)
// la complète au lieu d'en créer une autre. Données fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';

const PDF = Buffer.from('%PDF-1.4\n% Document fictif.\n%%EOF\n').toString('base64');

test('séance : pas de doublon après une erreur, dernière saisie gardée', async () => {
  const server = await startTestServer();
  const read = (sql, ...params) => { const db = openTestDb(server); try { return db.prepare(sql).all(...params); } finally { db.close(); } };
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    const newPatient = async (lastName) => (await client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Anne', consentSigned: true })).body.patient.id;
    const patientId = await newPatient('Double');
    const document = (documentRef) => ({ documentRef, fileName: `${documentRef}.pdf`, mimeType: 'application/pdf', sizeBytes: 30, title: '', comment: '', contentBase64: PDF, documentType: 'document' });
    const send = (id, extra) => client.post(`/api/patients/${id}/consultations`, {
      startedAt: '2026-12-01T09:00:00.000Z', practitioner: 'Praticien', title: 'Séance', reasonItems: [{ label: 'Motif fictif', value: '' }], motifMainHtml: 'Premier texte', officeId, ...extra
    });
    const sessions = (id) => read('SELECT id FROM consultations WHERE patient_id = ?', id).map((row) => row.id);

    const first = await send(patientId, { creationKey: 'seance_essai_1', consultationDocuments: [document('doc-fictif-1')] });
    assert.equal(first.status, 201, first.raw);
    const id = first.body.consultation.id;

    // La réponse s'est perdue : même séance renvoyée, corrigée et avec un document de plus.
    const retry = await send(patientId, { creationKey: 'seance_essai_1', title: 'Séance corrigée', motifMainHtml: 'Texte corrigé', consultationDocuments: [document('doc-fictif-1'), document('doc-fictif-2')] });
    assert.equal(retry.status, 201, retry.raw);
    assert.equal(retry.body.consultation.id, id, 'la même séance');
    assert.deepEqual(sessions(patientId), [id]);
    assert.equal(read('SELECT 1 FROM consultation_reason_items WHERE consultation_id = ?', id).length, 1, 'motifs non doublés');
    assert.deepEqual(read('SELECT document_ref r FROM patient_documents WHERE consultation_id = ? ORDER BY r', id).map((row) => row.r), ['doc-fictif-1', 'doc-fictif-2']);
    const list = await client.get(`/api/patients/${patientId}/consultations`);
    assert.equal(list.body.consultations.length, 1);
    assert.equal(list.body.consultations[0].title, 'Séance corrigée');
    assert.match(list.body.consultations[0].motifMainHtml, /Texte corrigé/);

    // Deux clics en même temps.
    const both = await Promise.all([send(patientId, { creationKey: 'seance_essai_2' }), send(patientId, { creationKey: 'seance_essai_2' })]);
    assert.deepEqual(both.map((r) => r.status), [201, 201]);
    assert.equal(both[0].body.consultation.id, both[1].body.consultation.id);
    assert.equal(sessions(patientId).length, 2, 'une autre clé : une autre séance');

    // La clé ne vaut que pour ce patient, et un envoi sans clé crée toujours une séance.
    const otherId = await newPatient('Autre');
    assert.notEqual((await send(otherId, { creationKey: 'seance_essai_1' })).body.consultation.id, id);
    await send(otherId, {});
    await send(otherId, {});
    assert.equal(sessions(otherId).length, 3);

    // Document refusé (référence déjà prise) : aucune séance ne reste derrière.
    const before = sessions(otherId).length;
    const refused = await send(otherId, { creationKey: 'seance_essai_3', consultationDocuments: [document('doc-fictif-1')] });
    assert.ok(refused.status >= 400, refused.raw);
    assert.equal(sessions(otherId).length, before, 'tout ou rien');
  } finally {
    await server.stop();
  }
});
