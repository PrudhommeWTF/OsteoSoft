import { test, expect, type Page } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 39 : dessiner à main levée et gommer sur le schéma corporel, à la souris, au stylet et au doigt.
// Le tracé se retrouve après enregistrement, sans gêner les zones cliquables.

type Spot = [number, number];

/** Position à l'écran d'un point du dessin d'une silhouette. */
const onScreen = (page: Page, figure: string, [x, y]: Spot) => page.locator(`[data-figure="${figure}"]`).evaluate((node, [px, py]) => {
  const point = new DOMPoint(px, py).matrixTransform((node as unknown as SVGSVGElement).getScreenCTM()!);
  return { x: point.x, y: point.y };
}, [x, y]);

async function drag(page: Page, figure: string, spots: Spot[]): Promise<void> {
  const [first, ...rest] = await Promise.all(spots.map((spot) => onScreen(page, figure, spot)));
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const { x, y } of rest) await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.up();
}

test('schéma corporel : crayon, gomme, annulation, stylet et doigt, tracé enregistré', async ({ browser }) => {
  const instance = await startInstance();
  const context = await browser.newContext({ hasTouch: true, locale: 'fr-FR', viewport: { width: 1400, height: 1250 } });
  const page = await context.newPage();
  try {
    await createOffice(instance, 'Cabinet du tracé');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const headers = { 'x-csrf-token': (await context.cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const post = async (path: string, data: unknown) => {
      const response = await page.request.post(`${instance.baseUrl}${path}`, { data, headers });
      expect(response.status(), await response.text()).toBe(201);
      return response.json();
    };
    const { patient } = await post('/api/patients', { sex: 'Femme', lastName: 'Fictive', firstName: 'Alix', consentSigned: true });
    const { consultation } = await post(`/api/patients/${patient.id}/consultations`, {
      startedAt: '2024-03-04T09:00:00.000Z', title: 'Lombalgie', practitioner: 'Praticien',
      schemaHtml: JSON.stringify({ v: 2, model: 'adulte', zones: { lombaires: 3 } })
    });
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/${consultation.id}`);

    const back = page.locator('[data-figure="dos"]');
    const lines = back.locator('.ink:not(.halo)');
    const front = page.locator('[data-figure="face"] .ink:not(.halo)');
    const report = page.locator('app-body-chart .report p');
    await back.scrollIntoViewIfNeeded();

    // Crayon : un trait par geste, et la zone traversée n'est pas cochée.
    await page.getByRole('button', { name: 'Crayon' }).click();
    await drag(page, 'dos', [[70, 110], [100, 170], [130, 200]]);
    await page.getByRole('button', { name: 'Rouge' }).click();
    await drag(page, 'dos', [[60, 300], [140, 300]]);
    await expect(lines).toHaveCount(2);
    await expect(report).toHaveText('Zones douloureuses : lombaires (forte). Tracé à main levée : dos.');

    // Gomme : elle coupe le trait là où elle passe ; « Annuler » le rend entier.
    await page.getByRole('button', { name: 'Gomme' }).click();
    await drag(page, 'dos', [[100, 280], [100, 320]]);
    await expect(lines).toHaveCount(3);
    await page.getByRole('button', { name: 'Annuler le dernier geste' }).click();
    await expect(lines).toHaveCount(2);

    // Doigt : il dessine, et la page ne défile pas dessous.
    const cdp = await context.newCDPSession(page);
    const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', spot?: Spot) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: spot ? [await onScreen(page, 'face', spot)] : []
    });
    const fingerLine = async (x: number) => {
      await touch('touchStart', [x, 120]);
      for (const y of [140, 160, 180, 200]) await touch('touchMove', [x, y]);
      await touch('touchEnd');
    };
    await page.getByRole('button', { name: 'Crayon' }).click();
    const top = (await back.boundingBox())!.y;
    await fingerLine(90);
    await expect(front).toHaveCount(1);
    expect((await back.boundingBox())!.y).toBe(top);

    // Stylet : il dessine ; ensuite, une main posée sur l'écran ne trace plus rien.
    const pen = async (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', spot: Spot) => cdp.send('Input.dispatchMouseEvent', {
      type, ...await onScreen(page, 'face', spot), pointerType: 'pen', button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1
    });
    await pen('mousePressed', [110, 120]);
    for (const y of [140, 160, 180]) await pen('mouseMoved', [110, y]);
    await pen('mouseReleased', [110, 180]);
    await expect(front).toHaveCount(2);
    await fingerLine(120);
    await expect(front).toHaveCount(2);

    // Autre modèle : son propre dessin, celui de l'adulte revient ensuite.
    await page.getByRole('button', { name: 'Nourrisson' }).click();
    await expect(lines).toHaveCount(0);
    await page.getByRole('button', { name: 'Adulte' }).click();
    await expect(lines).toHaveCount(2);

    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    await saved;
    await page.reload();
    await expect(lines).toHaveCount(2);
    await expect(front).toHaveCount(2);
    await expect(back.locator('.ink-rouge')).toHaveCount(1);
    await expect(back.locator('.ink-noir')).toHaveCount(1);
    await expect(page.locator('.cw-schema-toggle-sub')).toContainText('1 zone · tracé');

    // Les zones restent cliquables, y compris sous un trait.
    await page.getByRole('button', { name: 'Crayon' }).click();
    await back.scrollIntoViewIfNeeded();
    const before = await onScreen(page, 'dos', [82, 300]);
    await page.getByRole('button', { name: 'Zones', exact: true }).click();
    // L'affichage suit le clic d'un instant : cliquer plus tôt toucherait encore la feuille à dessin.
    await expect(back).not.toHaveClass(/drawing/);
    const spot = await onScreen(page, 'dos', [82, 300]);
    expect(spot, 'changer d outil ne décale pas la silhouette').toEqual(before);
    await page.mouse.click(spot.x, spot.y);
    await expect(report).toContainText('creux du genou gauche (moyenne)');
    if (process.env['CAPTURE']) {
      // Gestes de souris un peu tremblés, comme à la main.
      const loop = (x: number, y: number, r: number) => Array.from({ length: 40 }, (_, i): Spot => [x + r * Math.cos(i / 6.2) + (i % 3) * 0.7, y + r * Math.sin(i / 6.2) + (i % 2) * 0.9]);
      await page.getByRole('button', { name: 'Crayon' }).click();
      await page.getByRole('button', { name: 'Bleu' }).click();
      await back.scrollIntoViewIfNeeded();
      await drag(page, 'dos', loop(70, 110, 16));
      await page.getByRole('button', { name: 'Vert' }).click();
      await drag(page, 'face', loop(118, 310, 16));
      await page.getByRole('button', { name: 'Rose' }).click();
      await drag(page, 'dos', loop(100, 170, 18));
      await drag(page, 'face', loop(82, 310, 16));
      await page.screenshot({ path: process.env['CAPTURE'] });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('app-body-chart').evaluate((node) => node.scrollIntoView());
      await page.screenshot({ path: process.env['CAPTURE'].replace('.png', '-tel.png') });
      await page.setViewportSize({ width: 1400, height: 1250 });
    }

    await page.getByRole('button', { name: 'Crayon' }).click();
    await page.getByRole('button', { name: 'Effacer le tracé' }).click();
    await expect(report).toHaveText('Zones douloureuses : lombaires (forte), creux du genou gauche (moyenne).');
  } finally {
    await context.close();
    await instance.stop();
  }
});
