import { test, expect, type Locator } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 38 : à côté de la mise en forme, un bouton ajoute le texte du même champ de la séance précédente,
// c'est-à-dire celle d'avant la séance ouverte, sans effacer la saisie en cours.

test('texte de la séance précédente : ajouté à la saisie, annulable, enregistré', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet de la reprise');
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
    const visit = async (startedAt: string, sections: Record<string, string>) =>
      (await post(`/api/patients/${patient.id}/consultations`, { startedAt, title: 'Suivi', practitioner: 'Praticien', ...sections })).consultation;
    const first = await visit('2024-03-04T09:00:00.000Z', { motifMainHtml: '<p>Motif de mars</p>', remarksHtml: '<p>Remarque de mars</p>' });
    const second = await visit('2024-06-10T09:00:00.000Z', {
      motifMainHtml: '<p>Motif de juin</p>', testsHtml: '<p>Test de juin</p>', dysfunctionHtml: '<p>Sacrum en torsion</p>',
      treatmentsHtml: '<p>Travail du <b>bassin</b></p><ul><li>diaphragme</li><li>psoas</li></ul>', remarksHtml: '<p><br></p>'
    });

    const button = (field: string) => page.getByRole('button', { name: `${field} : reprendre le texte de la séance du` });
    const field = (name: string) => page.getByRole('textbox', { name, exact: true });
    const text = async (locator: Locator) => (await locator.innerText()).replace(/\s*\n\s*/g, '\n').trim();

    // Première séance du dossier : rien avant elle, donc aucun bouton, même si une séance plus récente existe.
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/${first.id}`);
    await expect(field('Motif principal')).toHaveText('Motif de mars');
    await expect(page.locator('.cw-toolbar-btn--previous')).toHaveCount(0);

    // Séance de juin : la précédente est celle de mars.
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/${second.id}`);
    await expect(button('Motif principal')).toContainText('04/03/2024');
    await expect(button('Examen clinique et tests')).toBeDisabled();
    await button('Remarques').click();
    await expect(field('Remarques')).toHaveText('Remarque de mars');

    // Nouvelle consultation : la précédente est celle de juin.
    page.on('dialog', (dialog) => void dialog.accept());
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/nouvelle`);
    await expect(button('Motif principal')).toContainText('10/06/2024');
    await expect(button('Remarques')).toBeDisabled();

    await button('Motif principal').dblclick();
    await button('Examen clinique et tests').click();
    await button('Schéma dysfonctionnel').click();
    await expect(field('Motif principal')).toHaveText('Motif de juin');
    await expect(field('Examen clinique et tests')).toHaveText('Test de juin');
    await expect(field('Schéma dysfonctionnel')).toHaveText('Sacrum en torsion');

    // Une saisie déjà commencée reste, le texte repris vient dessous avec sa mise en forme, et s'annule au clavier.
    const treatments = field('Techniques réalisées');
    await treatments.click();
    await page.keyboard.type('Saisie du jour');
    await button('Techniques réalisées').click();
    expect(await text(treatments)).toBe('Saisie du jour\nTravail du bassin\ndiaphragme\npsoas');
    await expect(treatments.locator('b')).toHaveText('bassin');
    await expect(treatments.locator('li')).toHaveCount(2);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await text(treatments)).toBe('Saisie du jour');
    await button('Techniques réalisées').dblclick();
    expect(await text(treatments)).toBe('Saisie du jour\nTravail du bassin\ndiaphragme\npsoas');
    if (process.env['CAPTURE']) {
      await page.setViewportSize({ width: 1400, height: 1150 });
      await page.screenshot({ path: process.env['CAPTURE'] });
      await page.setViewportSize({ width: 390, height: 844 });
      await treatments.scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env['CAPTURE'].replace('.png', '-tel.png') });
      await page.setViewportSize({ width: 1400, height: 1150 });
    }

    const saved = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/consultations') && r.ok());
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    await saved;
    await expect(page).toHaveURL(/\/consultations\/\d+$/);
    await page.reload();
    expect(await text(treatments)).toBe('Saisie du jour\nTravail du bassin\ndiaphragme\npsoas');
    await expect(field('Motif principal')).toHaveText('Motif de juin');
    await expect(button('Motif principal')).toContainText('10/06/2024');
  } finally {
    instance.stop();
  }
});
