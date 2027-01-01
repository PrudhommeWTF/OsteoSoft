import { Page, test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 32 : chacun range les éléments de la consultation dans Mon compte. Rien ne disparaît, le texte reste
// dans son champ, la touche Tab suit l'ordre affiché et l'ordre d'origine se retrouve. Patient inventé.

const ORIGIN = ['Motif principal', 'Examen clinique / Tests', 'Schéma dysfonctionnel', 'Techniques réalisées', 'Remarques', 'Schéma corporel'];
const CHOSEN = ['Remarques', 'Motif principal', 'Schéma corporel', 'Examen clinique / Tests', 'Schéma dysfonctionnel', 'Techniques réalisées'];

const shown = (page: Page) => page.locator('.cw-col-left').locator('.cw-editor-label, .cw-schema-toggle-title');
const rows = (page: Page) => page.locator('.profile-blocks .profile-block-label');
const numbered = (labels: string[]) => labels.map((label, index) => `${index + 1}. ${label}`);

async function capture(page: Page, name: string): Promise<void> {
  if (process.env['CAPTURE']) await page.screenshot({ path: `${process.env['CAPTURE']}/${name}.png` });
}

test('ordre des éléments de la consultation : choisi au clavier, suivi à l écran, remis à l origine', async ({ page }) => {
  test.setTimeout(90_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Érables');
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
    const texts = {
      motifMainHtml: 'Douleur lombaire', testsHtml: 'Flexion limitée', dysfunctionHtml: 'Sacrum en torsion',
      treatmentsHtml: 'Travail du bassin', remarksHtml: 'Revoir dans trois semaines'
    };
    const { consultation } = await post(`/api/patients/${patient.id}/consultations`, { startedAt: '2026-03-04T09:00:00.000Z', title: 'Lombalgie', practitioner: 'Praticien', ...texts });
    const consultationUrl = `${instance.baseUrl}/patients/${patient.id}/consultations/${consultation.id}`;
    const settingsUrl = `${instance.baseUrl}/parametres?section=account&rubrique=consultation`;

    await page.setViewportSize({ width: 1400, height: 1250 });
    await page.goto(consultationUrl);
    await expect(shown(page)).toHaveText(ORIGIN);
    await capture(page, 'consultation-avant');

    await page.goto(settingsUrl);
    await expect(rows(page)).toHaveText(numbered(ORIGIN));
    await expect(page.getByRole('button', { name: 'Monter Motif principal' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Descendre Schéma corporel' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Revenir à l’ordre d’origine' })).toHaveCount(0);
    // Au clavier : le curseur suit la ligne, et passe à l'autre bouton quand elle arrive au bout.
    await page.getByRole('button', { name: 'Monter Remarques' }).focus();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Enter');
      await expect(rows(page).nth(3 - i)).toContainText('Remarques');
    }
    await expect(page.getByRole('button', { name: 'Descendre Remarques' })).toBeFocused();
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Monter Schéma corporel' }).click();
    await expect(rows(page)).toHaveText(numbered(CHOSEN));
    await capture(page, 'reglage');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText('Votre profil est enregistré.')).toBeVisible();
    await expect(page.getByText('Éléments de la consultation : ordre personnalisé')).toBeVisible();

    await page.goto(consultationUrl);
    await expect(shown(page)).toHaveText(CHOSEN);
    for (const [name, text] of [['Motif principal', texts.motifMainHtml], ['Examen clinique et tests', texts.testsHtml], ['Schéma dysfonctionnel', texts.dysfunctionHtml], ['Techniques réalisées', texts.treatmentsHtml], ['Remarques', texts.remarksHtml]]) {
      await expect(page.getByRole('textbox', { name, exact: true })).toHaveText(text);
    }
    await capture(page, 'consultation-apres');
    // Tab depuis Remarques, désormais en premier : la mise en forme de Motif principal, puis son texte.
    await page.getByRole('textbox', { name: 'Remarques', exact: true }).focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press('Tab');
    await expect(page.getByRole('textbox', { name: 'Motif principal', exact: true })).toBeFocused();
    // Changer d'onglet et revenir : ordre et textes toujours là.
    await page.getByRole('tab', { name: 'Paiement' }).click();
    await page.getByRole('tab', { name: 'Consultation' }).click();
    await expect(shown(page)).toHaveText(CHOSEN);
    const remarks = page.getByRole('textbox', { name: 'Remarques', exact: true });
    await expect(remarks).toHaveText(texts.remarksHtml);
    await remarks.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(', avec exercices');
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    await saved;
    await page.reload();
    await expect(remarks).toHaveText(`${texts.remarksHtml}, avec exercices`);

    // Téléphone : boutons assez grands pour le doigt, rien ne dépasse.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(settingsUrl);
    const down = page.getByRole('button', { name: 'Descendre Remarques' });
    await down.scrollIntoViewIfNeeded();
    const box = await down.boundingBox();
    expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    await capture(page, 'reglage-telephone');
    await page.getByRole('button', { name: 'Revenir à l’ordre d’origine' }).click();
    await expect(rows(page)).toHaveText(numbered(ORIGIN));
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText('Votre profil est enregistré.')).toBeVisible();
    await page.goto(consultationUrl);
    await expect(shown(page)).toHaveText(ORIGIN);
  } finally {
    instance.stop();
  }
});
