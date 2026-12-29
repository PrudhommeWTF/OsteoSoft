import { test, expect, type Page } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 28 : la signature se montre en image (jamais en code), se remplace et se retire, et
// s'imprime sur la facture. Signature inventée, dessinée ici. Sur sa propre instance.

test.use({ actionTimeout: 8_000 });

/** Trait inventé, dessiné dans la page : rien de réel dans ce dépôt public. */
async function drawSignature(page: Page, type: string, width: number, height: number): Promise<Buffer> {
  const url = await page.evaluate(([format, w, h]) => {
    const canvas = document.createElement('canvas');
    canvas.width = Number(w);
    canvas.height = Number(h);
    const c = canvas.getContext('2d')!;
    if (format === 'image/jpeg') { c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); }
    c.scale(canvas.width / 600, canvas.height / 240);
    c.strokeStyle = '#1b2a6b';
    c.lineWidth = 7;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(40, 170);
    c.bezierCurveTo(130, -60, 170, 60, 120, 190);
    c.bezierCurveTo(190, 80, 230, 90, 220, 160);
    c.bezierCurveTo(270, 80, 310, 90, 300, 160);
    c.bezierCurveTo(380, 40, 420, 120, 370, 170);
    c.bezierCurveTo(440, 190, 500, 130, 560, 100);
    c.moveTo(90, 205);
    c.lineTo(520, 195);
    c.stroke();
    return canvas.toDataURL(String(format));
  }, [type, width, height]);
  return Buffer.from(url.split(',')[1], 'base64');
}

test('signature en image : aperçu, remplacement, refus, retrait et facture', async ({ page }) => {
  test.setTimeout(90_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Signatures');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const profile = async () => (await (await page.request.get(`${instance.baseUrl}/api/profile/me`)).json()).profile;

    // Signature déjà enregistrée, comme après un import : une image JPEG.
    const jpeg = await drawSignature(page, 'image/jpeg', 600, 240);
    const stored = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
    const seeded = await page.request.put(`${instance.baseUrl}/api/profile/me`, { headers, data: { ...(await profile()), signatureText: stored } });
    expect(seeded.ok(), await seeded.text()).toBe(true);

    await page.goto(`${instance.baseUrl}/parametres?section=account`);
    await page.getByRole('button', { name: 'Modifier : Vos courriers et factures' }).click();
    const field = page.getByRole('group', { name: 'Signature' });
    const preview = field.getByRole('img', { name: 'Aperçu de la signature' });
    await expect(preview).toBeVisible();
    await expect(field.getByRole('textbox')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('base64');

    // Refus : ni une image, ni une image lisible, ni une image trop lourde ; la signature reste.
    const file = field.locator('input[type="file"]');
    await file.setInputFiles({ name: 'signature.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') });
    await expect(field.getByRole('alert')).toContainText('n\'est pas une image');
    await file.setInputFiles({ name: 'faux.png', mimeType: 'image/png', buffer: Buffer.from('<script>1</script>') });
    await expect(field.getByRole('alert')).toContainText('illisible');
    await file.setInputFiles({ name: 'lourd.png', mimeType: 'image/png', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
    await expect(field.getByRole('alert')).toContainText('trop lourde');
    await expect(preview).toHaveAttribute('src', stored);

    // Remplacement par une grande image : réduite, puis enregistrée.
    await file.setInputFiles({ name: 'signature.png', mimeType: 'image/png', buffer: await drawSignature(page, 'image/png', 3000, 1200) });
    await expect(field.getByRole('status')).toContainText('Nouvelle image prête');
    expect(await preview.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([600, 240]);
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText('Votre profil est enregistré.')).toBeVisible();
    const saved = (await profile()).signatureText as string;
    expect(saved).toMatch(/^data:image\/png;base64,/);

    // La facture porte l'image, pas son code.
    const officeId = (await (await page.request.get(`${instance.baseUrl}/api/offices`)).json()).offices[0].id;
    const created = await page.request.post(`${instance.baseUrl}/api/patients`, { headers, data: { sex: 'Femme', lastName: 'Roux', firstName: 'Alix', consentSigned: true, officeId } });
    const { patient } = await created.json();
    const me = await profile();
    const visit = await page.request.post(`${instance.baseUrl}/api/patients/${patient.id}/consultations`, {
      headers, data: { startedAt: '2026-03-02T09:00:00.000Z', practitioner: `${me.firstName} ${me.lastName}`.trim() || me.username, title: 'Séance', reasonItems: [], officeId }
    });
    const { consultation } = await visit.json();
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/${consultation.id}`);
    await page.getByRole('tab', { name: 'Paiement' }).click();
    await page.getByRole('button', { name: 'Facturer la consultation' }).click();
    await page.locator('input[formcontrolname="amountHt"]').fill('60');
    const sent = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/documents'));
    await page.getByRole('button', { name: 'Générer la facture acquittée' }).click();
    const bytes = Buffer.from((await sent).postDataJSON().contentBase64, 'base64');
    const pdf = bytes.toString('latin1');
    expect(pdf).toMatch(/\/Subtype \/Image\s+\/Width 600\s+\/Height 240/);
    expect(pdf).not.toContain('base64');

    // Fiche de l'utilisateur (Équipe) : même aperçu.
    await page.goto(`${instance.baseUrl}/parametres?section=user-management`);
    await page.getByRole('button', { name: `Modifier le compte ${me.username}`, exact: true }).click();
    await page.getByRole('tab', { name: 'Informations professionnelles' }).click();
    const dialogField = page.getByRole('dialog').getByRole('group', { name: 'Signature' });
    await expect(dialogField.getByRole('img', { name: 'Aperçu de la signature' })).toHaveAttribute('src', saved);

    // Retrait depuis la fiche, puis un texte à la place.
    await dialogField.getByRole('button', { name: 'Retirer la signature' }).click();
    await dialogField.getByRole('textbox').fill('Alix Démo');
    await page.getByRole('dialog').getByRole('button', { name: /Enregistrer/ }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await profile()).signatureText).toBe('Alix Démo');
  } finally {
    instance.stop();
  }
});
