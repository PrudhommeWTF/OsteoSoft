// Données fictives couvrant les champs chiffrés de la sauvegarde : patient, consultation,
// rendez-vous privé, facture payée, document joint, lien de parenté et double authentification par application.
// Sert aux tests de sauvegarde, de restauration et de migration entre instances.

import { enableTotp } from './mfa.mjs';

export const SEED_PATIENT = { lastName: 'Migration', firstName: 'Camille' };
// Un vrai en-tête PDF : le serveur vérifie la signature du fichier.
export const SEED_DOCUMENT_TEXT = '%PDF-1.4\n% Compte rendu fictif pour les tests de sauvegarde.\n%%EOF\n';

/**
 * @param {any} client client administrateur connecté
 * @param {string} adminPassword mot de passe de ce compte (pour activer la double authentification)
 * @returns {Promise<{ patientId: number, totpSecret: string, recoveryCodes: string[] }>}
 */
export async function seedBackupData(client, adminPassword) {
  const patient = await client.post('/api/patients', { sex: 'Femme', ...SEED_PATIENT, consentSigned: true });
  if (patient.status !== 201) throw new Error(`patient : ${patient.status} ${patient.raw?.slice(0, 200)}`);
  const patientId = patient.body.patient.id;
  const relative = await client.post('/api/patients', {
    sex: 'Homme', lastName: SEED_PATIENT.lastName, firstName: 'Dominique', consentSigned: true, relatedPatients: [{ id: patientId, relation: 'mère' }]
  });
  if (relative.status !== 201) throw new Error(`proche : ${relative.status} ${relative.raw?.slice(0, 200)}`);

  const consultation = await client.post(`/api/patients/${patientId}/consultations`, {
    startedAt: '2026-06-10T09:00:00.000Z', title: 'Lombalgie fictive', practitioner: 'Praticien', reasonItems: [],
    heightCm: null, weightKg: null, evaBefore: 6, evaAfter: 2, profile: 'Adulte', important: false,
    motifMainHtml: '<p>Douleur lombaire fictive</p>', testsHtml: '', schemaHtml: '', treatmentsHtml: '<p>Traitement fictif</p>', remarksHtml: ''
  });
  if (consultation.status !== 201) throw new Error(`consultation : ${consultation.status} ${consultation.raw?.slice(0, 200)}`);

  for (const body of [
    { patientId, startsAt: '2026-07-01T10:00', reason: 'Suivi fictif', status: 'A confirmer' },
    { isPrivate: true, privateReason: 'Réunion fictive', startsAt: '2026-07-02T12:00', status: 'A confirmer' }
  ]) {
    const appointment = await client.post('/api/appointments', body);
    if (appointment.status !== 201) throw new Error(`rendez-vous : ${appointment.status} ${appointment.raw?.slice(0, 200)}`);
  }

  const invoice = await client.post('/api/billing/invoices', {
    patientId, invoiceNumber: 'X', amountCents: 6000, status: 'payee', issuedAt: '2026-06-10', currency: 'EUR',
    paymentMethod: 'Chèque', notes: 'Note de facture fictive',
    lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }],
    payments: [{ amountCents: 6000, paidAt: '2026-06-10', currency: 'EUR', paymentMethod: 'Chèque', bankName: 'Banque fictive', chequeNumber: '0001234' }]
  });
  if (invoice.status !== 201) throw new Error(`facture : ${invoice.status} ${invoice.raw?.slice(0, 200)}`);

  const document = await client.post(`/api/patients/${patientId}/documents`, {
    fileName: 'compte-rendu.pdf', mimeType: 'application/pdf', title: 'Compte rendu', comment: 'Commentaire fictif',
    sizeBytes: SEED_DOCUMENT_TEXT.length, contentBase64: Buffer.from(SEED_DOCUMENT_TEXT).toString('base64')
  });
  if (document.status !== 201) throw new Error(`document : ${document.status} ${document.raw?.slice(0, 200)}`);

  const { secret, recoveryCodes } = await enableTotp(client, adminPassword);
  return { patientId, totpSecret: secret, recoveryCodes };
}

/**
 * Remplace le mot de passe temporaire donné par une restauration (le client doit être connecté).
 * Le mot de passe temporaire est redemandé, comme pour tout changement de mot de passe.
 * @param {any} client @param {string} temporaryPassword @param {string} newPassword
 */
export async function changeTemporaryPassword(client, temporaryPassword, newPassword) {
  const profile = (await client.get('/api/profile/me')).body.profile;
  const saved = await client.put('/api/profile/me', { ...profile, password: newPassword, currentPassword: temporaryPassword });
  if (saved.status !== 204) throw new Error(`changement du mot de passe : ${saved.status} ${saved.raw?.slice(0, 200)}`);
}
