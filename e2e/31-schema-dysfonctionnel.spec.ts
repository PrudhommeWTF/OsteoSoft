import { createRequire } from 'node:module';
import { join } from 'node:path';

import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

const Database = createRequire(__filename)('better-sqlite3');

// Parcours 31 : « Schéma dysfonctionnel », champ de texte de la consultation. Celui d'une consultation importée
// avant ce champ (rangé avec le schéma corporel) s'affiche à sa place et se modifie ; brouillon et historique suivent.

test('schéma dysfonctionnel : ancien texte repris, modifié, brouillon retrouvé, visible dans l historique', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet du schéma');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const post = async (path: string, data: unknown) => {
      const response = await page.request.post(`${instance.baseUrl}${path}`, { data, headers });
      expect(response.status(), await response.text()).toBe(201);
      return response.json();
    };
    const { patient } = await post('/api/patients', { sex: 'Femme', lastName: 'Fictive', firstName: 'Alix', consentSigned: true });
    const { consultation } = await post(`/api/patients/${patient.id}/consultations`, {
      startedAt: '2024-03-04T09:00:00.000Z', title: 'Lombalgie', practitioner: 'Praticien',
      motifMainHtml: '<p>Douleur lombaire depuis trois semaines</p>', testsHtml: '<p>Flexion limitée</p>',
      dysfunctionHtml: '<p>Sacrum en torsion, compensation C2</p>', treatmentsHtml: '<p>Travail du bassin</p>'
    });
    // Rangement d'avant : le texte était dans le schéma corporel.
    const db = new Database(join(instance.dir, 'server', 'data', 'osteo.db'));
    expect(db.prepare("UPDATE consultation_sections SET section_key = 'schemaHtml' WHERE section_key = 'dysfunctionHtml'").run().changes).toBe(1);
    db.close();

    const field = page.getByRole('textbox', { name: 'Schéma dysfonctionnel' });
    const consultationUrl = `${instance.baseUrl}/patients/${patient.id}/consultations/${consultation.id}`;
    await page.goto(consultationUrl);
    await expect(field).toHaveText('Sacrum en torsion, compensation C2');
    // Le schéma corporel, vide, reste replié : le texte n'est pas montré deux fois.
    await expect(page.locator('.cw-schema-toggle')).toHaveAttribute('aria-expanded', 'false');
    // Ordre voulu : le schéma corporel vient en dernier.
    expect((await page.locator('.cw-editor-label, .cw-schema-toggle-title').allTextContents()).map((label) => label.trim())).toEqual([
      'Motif principal', 'Examen clinique / Tests', 'Schéma dysfonctionnel', 'Techniques réalisées', 'Remarques', 'Schéma corporel'
    ]);
    if (process.env['CAPTURE']) {
      await page.setViewportSize({ width: 1400, height: 1250 });
      await field.scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env['CAPTURE'] });
    }

    await field.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(', diaphragme');
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    await saved;
    await page.reload();
    await expect(field).toHaveText('Sacrum en torsion, compensation C2, diaphragme');

    await page.goto(`${instance.baseUrl}/patients/${patient.id}?consultationId=${consultation.id}`);
    const history = page.locator(`#pd-consult-body-${consultation.id}`);
    await expect(history.getByRole('heading', { name: 'Schéma dysfonctionnel' })).toBeVisible();
    await expect(history).toContainText('compensation C2, diaphragme');

    // Nouvelle consultation quittée sans enregistrer : ce seul champ suffit à garder le brouillon.
    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await field.click();
    await page.keyboard.type('Bassin antérieur gauche');
    await page.getByRole('button', { name: 'Annuler' }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);
    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await expect(page.getByText('Votre saisie a été retrouvée.')).toBeVisible();
    await expect(field).toHaveText('Bassin antérieur gauche');
  } finally {
    instance.stop();
  }
});
