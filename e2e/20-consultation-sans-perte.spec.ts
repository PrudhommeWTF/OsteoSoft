import { createRequire } from 'node:module';
import { join } from 'node:path';

import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

const Database = createRequire(__filename)('better-sqlite3');

// Parcours 20 : une consultation laissee ouverte ne perd rien. Le motif enregistre n'existe plus dans
// les reglages du cabinet, et l'enregistrement automatique est regle sur 2 minutes.
// Sur sa propre instance, avec une seule connexion.

test('consultation : motif retire des reglages conserve, lien depuis l agenda sans ecriture', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet sans perte');
    const db = new Database(join(instance.dir, 'server', 'data', 'osteo.db'));
    db.prepare('UPDATE offices SET consultation_profiles_json = ?')
      .run(JSON.stringify([{ name: 'Adulte', reasons: ['Lombalgie'] }, { name: 'Enfant', reasons: ['Sommeil'] }]));
    db.close();
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const preferencesUrl = `${instance.baseUrl}/api/profile/agenda-preferences`;
    const { preferences } = await (await page.request.get(preferencesUrl)).json();
    const saved = await page.request.put(preferencesUrl, { data: { ...preferences, patientAutoSaveFrequency: 'Toutes les 2 minutes' }, headers });
    expect(saved.status(), await saved.text()).toBe(200);
    const post = async (path: string, data: unknown) => {
      const response = await page.request.post(`${instance.baseUrl}${path}`, { data, headers });
      expect(response.status(), await response.text()).toBe(201);
      return response.json();
    };
    const { patient } = await post('/api/patients', { sex: 'Femme', lastName: 'Sansperte', firstName: 'Alix', consentSigned: true });
    const reason = { label: 'Motif retiré des réglages', value: 'côté droit', important: true };
    const { consultation } = await post(`/api/patients/${patient.id}/consultations`, {
      startedAt: '2020-03-02T09:00:00.000Z', title: 'Séance ancienne', practitioner: 'Praticien', profile: 'Adulte', important: false,
      reasonItems: [reason], motifMainHtml: '<p>Texte enregistré</p>'
    });
    const reasons = async () => (await (await page.request.get(`${instance.baseUrl}/api/patients/${patient.id}/consultations`)).json())
      .consultations.find((item: { id: number }) => item.id === consultation.id).reasonItems;

    const writes: string[] = [];
    page.on('request', (request) => { if (request.method() === 'PATCH' && request.url().includes('/consultations/')) writes.push(request.url()); });
    await page.clock.install();

    // Lien de l'agenda, de l'accueil et de la facturation : la consultation est depliee, rien n'est ecrit.
    await page.goto(`${instance.baseUrl}/patients/${patient.id}?consultationId=${consultation.id}`);
    await expect(page.locator(`#pd-consult-body-${consultation.id}`)).toContainText('Texte enregistré');
    await page.clock.fastForward('02:30');
    expect(writes).toEqual([]);

    // Ecran de consultation : le motif reste affiche et coche, et l'attente n'ecrit rien.
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/${consultation.id}`);
    const checkbox = page.getByRole('checkbox', { name: reason.label });
    await expect(checkbox).toBeChecked();
    await page.clock.fastForward('02:30');
    expect(writes).toEqual([]);

    // Une vraie modification, avec changement de profil, garde le motif.
    await page.locator('#cw-profile').selectOption('Enfant');
    await expect(page.getByRole('checkbox', { name: 'Sommeil' })).toBeVisible();
    await expect(checkbox).toBeChecked();
    await page.locator('.cw-title-input').fill('Séance corrigée');
    await page.clock.fastForward('02:30');
    await expect.poll(() => writes.length).toBeGreaterThan(0);
    expect(await reasons()).toEqual([reason]);
  } finally {
    await instance.stop();
  }
});
