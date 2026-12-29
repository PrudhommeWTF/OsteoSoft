import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 31 : sur l'ecran de consultation, seule la page defile. Les onglets et la barre
// d'enregistrement restent visibles, et le curseur ne passe pas derriere elle pendant la saisie.

const SCREENS = [{ width: 1440, height: 900 }, { width: 1100, height: 700 }, { width: 820, height: 1000 }, { width: 390, height: 740 }];

test('consultation : un seul ascenseur, barres visibles, curseur jamais masque', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet un seul ascenseur');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const created = await page.request.post(`${instance.baseUrl}/api/patients`, {
      data: { sex: 'Femme', lastName: 'Ascenseur', firstName: 'Alix', consentSigned: true }, headers
    });
    expect(created.status(), await created.text()).toBe(201);
    const { patient } = await created.json();

    // Elements qui defilent en hauteur dans la page, conteneur compris.
    const scrollers = () => page.evaluate(() => [...document.querySelectorAll('#contenu, #contenu *')]
      .filter((el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1)
      .map((el) => el.id || el.className));
    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;

    for (const size of SCREENS) {
      await test.step(`${size.width} x ${size.height}`, async () => {
        await page.setViewportSize(size);
        await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/nouvelle`);
        await expect(page.locator('.cw-title-input')).toBeVisible();
        expect(await scrollers()).toEqual(['contenu']);

        // Tout en bas : les barres sont a l'ecran, et la fin du contenu n'est pas cachee.
        await page.locator('#contenu').evaluate((el) => el.scrollTo(0, el.scrollHeight));
        await expect(page.locator('.cw-tabbar')).toBeInViewport({ ratio: 1 });
        await expect(page.locator('.cw-footer')).toBeInViewport({ ratio: 1 });
        const [body, footer] = [await box('.cw-body'), await box('.cw-footer')];
        expect(body.y + body.height).toBeLessThanOrEqual(footer.y + 1);

        // Texte long : la page suit le curseur, qui reste entre les onglets et la barre du bas.
        await page.locator('.cw-editor').nth(1).click();
        for (let line = 0; line < 30; line += 1) await page.keyboard.press('Enter');
        await page.keyboard.type('fin');
        const caret = await page.evaluate(() => {
          const { top, bottom } = getSelection()!.getRangeAt(0).getBoundingClientRect();
          return { top, bottom };
        });
        const [tabs, bar] = [await box('.cw-tabbar'), await box('.cw-footer')];
        expect(caret.top).toBeGreaterThanOrEqual(tabs.y + tabs.height);
        expect(caret.bottom).toBeLessThanOrEqual(bar.y);
      });
    }
  } finally {
    await instance.stop();
  }
});
