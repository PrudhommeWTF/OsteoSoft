import { join } from 'node:path';

import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { REPO_ROOT, createOffice, startInstance } from './helpers/instance';

// Parcours 32 : les codes d'une lettre type sont remplacés dès le choix du modèle, le texte se relit, un code
// inconnu bloque l'enregistrement, et le PDF envoyé ne contient aucun code. Patiente inventée, faux serveur d'envoi.

test.use({ actionTimeout: 8_000 });

const pdfText = (base64: string) => [...Buffer.from(base64, 'base64').toString('latin1').matchAll(/\((.*)\) Tj/g)].map((line) => line[1]).join(' ');

test('codes des courriers : modèle, relecture, code inconnu, PDF, envoi et relance', async ({ page }) => {
  test.setTimeout(90_000);
  const { createFakeSmtp } = await import(join(REPO_ROOT, 'server', 'test', 'helpers', 'fake-smtp.mjs'));
  const fake = createFakeSmtp();
  const smtpPort: number = await fake.listen();
  const instance = await startInstance({ OSTEOSOFT_SMTP_ALLOW_INSECURE: '1' });
  try {
    const base = instance.baseUrl;
    await createOffice(instance, 'Cabinet du Test');
    await page.goto(`${base}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(base)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const { profile } = await (await page.request.get(`${base}/api/profile/me`)).json();
    expect((await page.request.put(`${base}/api/profile/me`, { headers, data: { ...profile, lastName: 'Démo', firstName: 'Camille' } })).ok()).toBe(true);
    expect((await page.request.put(`${base}/api/integrations/smtp`, {
      headers, data: { host: '127.0.0.1', port: smtpPort, security: 'none', username: 'cabinet@exemple.fr', password: 'bon-mot-de-passe', email: 'cabinet@exemple.fr', displayName: 'Cabinet' }
    })).status()).toBe(200);

    // Le modèle est écrit dans Paramètres, avec tous les codes proposés, plus un code inconnu.
    await page.goto(`${base}/parametres`);
    await page.getByRole('button', { name: 'Modifier : Lettres types', exact: true }).click();
    const editor = page.getByRole('group', { name: 'Lettres types', exact: true });
    await editor.getByRole('button', { name: 'Nouvelle lettre' }).click();
    await page.locator('#office-patient-letter-title').fill('Suivi de {$PRENOM} {$NOM}');
    const field = page.locator('#office-patient-letter-content');
    await field.fill('Code {$INCONNU}\n');
    const codes = editor.locator('#office-patient-letter-content ~ div button');
    const proposed = (await codes.allTextContents()).map((text) => text.trim());
    expect(proposed.length).toBeGreaterThan(14);
    for (let index = 0; index < proposed.length; index += 1) {
      await codes.nth(index).click();
      await expect(field).toHaveValue(new RegExp(`${proposed[index].replace(/[{}$]/g, '\\$&')}$`));
      await field.fill(`${await field.inputValue()}\n`);
    }
    await editor.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(editor).toHaveCount(0);

    const officeId = (await (await page.request.get(`${base}/api/offices`)).json()).offices[0].id;
    const { patient } = await (await page.request.post(`${base}/api/patients`, {
      headers, data: { sex: 'Femme', lastName: 'Roux', firstName: 'Alix', birthDate: '1985-02-03', email: 'alix.roux@exemple.fr', consentSigned: true, officeId }
    })).json();
    const { consultation } = await (await page.request.post(`${base}/api/patients/${patient.id}/consultations`, {
      headers, data: {
        startedAt: '2026-03-02T09:00:00.000Z', practitioner: 'Camille Démo', title: 'Séance', officeId,
        reasonItems: [{ label: 'Lombalgie', value: 'à droite', important: false }],
        motifMainHtml: '<p>Depuis un mois</p>', testsHtml: '<p>Flexion limitée &lt;b&gt;</p>', dysfunctionHtml: '<p>Bassin en torsion</p>',
        treatmentsHtml: `<p>${'Mobilisation douce. '.repeat(400)}Fin du traitement</p>`, remarksHtml: ''
      }
    })).json();

    await page.goto(`${base}/patients/${patient.id}/consultations/${consultation.id}`);
    await page.getByRole('tab', { name: 'Courriers sortants' }).click();
    await page.getByRole('button', { name: 'Nouveau courrier' }).click();
    const template = page.locator('#cw-letter-template');
    const content = page.locator('#cw-letter-content');
    await template.selectOption({ label: 'Suivi de {$PRENOM} {$NOM}' });

    // Remplacés tout de suite, dans le texte que l'on relit.
    await expect(page.locator('#cw-letter-subject')).toHaveValue(/^Suivi de Alix Roux$/i);
    const filled = await content.inputValue();
    for (const expected of [/Madame/, /Roux/i, /03\/02\/1985/, /\d+ ans/, /Démo/, /Camille/, /02\/03\/2026/, /Lombalgie \(à droite\)/, /Depuis un mois/, /Flexion limitée <b>/, /Bassin en torsion/, /Fin du traitement/]) {
      expect(filled).toMatch(expected);
    }
    expect(filled.match(/\{\$[^}]*\}/g)).toEqual(['{$INCONNU}']);
    await expect(page.getByText('Laissé vide, car absent du dossier')).toContainText('Remarques et conseils sur la consultation, Montant facturé pour la consultation');

    // Code inconnu : signalé, et rien n'est enregistré tant qu'il est là.
    const posts: string[] = [];
    page.on('request', (request) => { if (request.method() === 'POST' && request.url().endsWith('/documents')) posts.push(request.postDataJSON().contentBase64); });
    await expect(page.getByText('À corriger avant d\'enregistrer')).toContainText('{$INCONNU}');
    await page.getByRole('button', { name: 'Enregistrer en PDF' }).click();
    await expect(page.getByRole('alert')).toContainText('Courrier non enregistré');
    expect(posts).toEqual([]);

    // Corrigé à la main : enregistré, sur deux pages, sans code.
    await content.fill(filled.replace('Code {$INCONNU}', 'Texte relu'));
    await expect(page.getByText('À corriger avant d\'enregistrer')).toHaveCount(0);
    await page.getByRole('button', { name: 'Enregistrer en PDF' }).click();
    await expect(page.locator('.cw-doc-item')).toHaveCount(1);
    const pdf = pdfText(posts[0]);
    expect(pdf).toContain('Texte relu');
    expect(pdf).toContain('Fin du traitement');
    expect(pdf).not.toContain('{$');
    expect(Buffer.from(posts[0], 'base64').toString('latin1').match(/\/Type \/Page\b/g)?.length).toBeGreaterThan(1);

    // Envoi au faux serveur : la pièce jointe est ce PDF.
    await page.getByRole('button', { name: /^Envoyer par e-mail/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Destinataire')).toHaveValue('alix.roux@exemple.fr');
    await dialog.getByRole('button', { name: 'Envoyer', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('E-mail envoyé');
    expect(fake.state.recipients).toContain('alix.roux@exemple.fr');
    expect(fake.state.messages[0].replace(/\r\n/g, '')).toContain(posts[0].slice(0, 2_000));
    await dialog.getByRole('button', { name: 'Fermer' }).last().click();

    // Relance de paiement : proposée elle aussi, avec le montant de la facture.
    await page.getByRole('tab', { name: 'Paiement' }).click();
    await page.getByRole('button', { name: 'Facturer la consultation' }).click();
    await page.locator('input[formcontrolname="amountHt"]').fill('55.5');
    await page.getByRole('button', { name: /^Générer la facture/ }).click();
    await expect(page.getByText(/Facture n°/).first()).toBeVisible();
    await page.getByRole('tab', { name: 'Courriers sortants' }).click();
    await page.getByRole('button', { name: 'Nouveau courrier' }).click();
    await template.selectOption({ label: 'Relance de règlement' });
    await expect(content).toHaveValue(/^Madame,\n[\s\S]*du 02\/03\/2026, il apparaît que la somme de 55,50 EUR n'a pas/);
  } finally {
    instance.stop();
    fake.close();
  }
});
