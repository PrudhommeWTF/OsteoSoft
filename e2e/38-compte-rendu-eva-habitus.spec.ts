import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 38 : le compte rendu PDF donne l'EVA de la séance, le travail et le sport du patient, depuis la fiche
// comme depuis la consultation.

test('compte rendu : EVA, travail et sport imprimés depuis la fiche et depuis la consultation', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet du compte rendu');
    await page.addInitScript(() => {
      const create = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (source: Blob | MediaSource) => {
        if (source instanceof Blob && source.type === 'application/pdf') {
          void source.arrayBuffer().then((buffer) => {
            document.documentElement.dataset['pdf'] = btoa(Array.from(new Uint8Array(buffer), (byte) => String.fromCharCode(byte)).join(''));
          });
        }
        return create(source);
      };
    });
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
    const { patient } = await post('/api/patients', {
      sex: 'Femme', lastName: 'Fictive', firstName: 'Alix', consentSigned: true, occupationOrSchool: 'Menuisier', hobbies: 'Course, natation'
    });
    const { consultation } = await post(`/api/patients/${patient.id}/consultations`, {
      startedAt: '2024-03-04T09:00:00.000Z', title: 'Lombalgie', practitioner: 'Praticien', evaBefore: 7, evaAfter: 2,
      motifMainHtml: '<p>Douleur lombaire depuis trois semaines</p>', treatmentsHtml: '<p>Travail du bassin</p>'
    });

    const report = async (button: string) => {
      await page.getByRole('button', { name: button }).click();
      await expect(page.locator('html')).toHaveAttribute('data-pdf', /.+/);
      const pdf = Buffer.from(await page.locator('html').getAttribute('data-pdf') ?? '', 'base64');
      return pdf.toString('latin1');
    };
    for (const [path, button] of [
      [`/patients/${patient.id}`, 'Compte rendu PDF'],
      [`/patients/${patient.id}/consultations/${consultation.id}`, 'Compte rendu de consultation']
    ]) {
      await page.goto(`${instance.baseUrl}${path}`);
      if (button === 'Compte rendu PDF' && !await page.getByRole('button', { name: button }).isVisible()) {
        await page.getByText('Lombalgie').first().click();
      }
      const pdf = await report(button);
      for (const text of ['Habitus au', 'Menuisier', 'Course, natation', '7/10', '2/10']) expect(pdf).toContain(text);
    }
  } finally {
    instance.stop();
  }
});
