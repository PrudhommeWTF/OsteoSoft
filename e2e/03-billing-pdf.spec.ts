import { test, expect } from '@playwright/test';
import { ensureLoggedIn, createPatient } from './helpers/app';

// Parcours 3 : facturation d'une consultation et telechargement du PDF.
//
// On cree un patient et une consultation, on facture la consultation depuis
// l'onglet Paiement (numerotation serveur, cf. PR #118), puis on verifie que la
// facture est generee (numero attribue) et que son PDF est telechargeable.

const SUFFIX = Date.now().toString().slice(-6);
const LAST_NAME = `Factu${SUFFIX}`;
const FIRST_NAME = 'Louis';

test.describe.serial('Facturation et PDF', () => {
  test.beforeEach(async ({ page }) => {
    await ensureLoggedIn(page);
  });

  test('facturer une consultation genere une facture numerotee et telechargeable', async ({ page }) => {
    // Patient + acces a une nouvelle consultation.
    await createPatient(page, { lastName: LAST_NAME, firstName: FIRST_NAME, sex: 'Homme' });
    // La creation mene directement a la fiche du patient.
    await expect(page).toHaveURL(/\/patients\/\d+\?nouveau=1$/);

    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await expect(page).toHaveURL(/\/consultations\/nouvelle$/);
    await page.locator('.cw-title-input').fill('Consultation a facturer');

    // Onglet Paiement : facturer la consultation.
    await page.getByRole('tab', { name: 'Paiement' }).click();
    await page.getByRole('button', { name: 'Facturer la consultation' }).click();

    // Montant de la prestation, puis generation (la consultation est sauvegardee
    // automatiquement pour obtenir un identifiant, cf. generateInvoice).
    // Le total et le restant suivent chaque changement : c'est ce total qui est enregistre.
    const total = page.locator('.cw-billing-total');
    await page.locator('input[formcontrolname="amountHt"]').fill('60');
    await expect(total).toContainText('60,00');
    await page.locator('input[formcontrolname="tvaRate"]').fill('20');
    await expect(total).toContainText('72,00');
    await page.locator('input[formcontrolname="tvaRate"]').fill('0');
    await page.locator('input[formcontrolname="amountHt"]').fill('50');
    await expect(total).toContainText('50,00');
    await page.getByLabel('Moyen de paiement du règlement 1').selectOption({ index: 1 });
    await page.getByLabel('Montant en euros du règlement 1').fill('50');
    await expect(page.getByText('Soldé')).toBeVisible();

    // Informations du patient : reprises de la fiche, completees ici pour cette facture.
    await expect(page.getByLabel('Nom', { exact: true })).toHaveValue(new RegExp(LAST_NAME, 'i'));
    await page.getByLabel('Adresse', { exact: true }).fill('12 rue des Tilleuls');
    await page.getByLabel('N° de Sécurité sociale').fill('1 85 01 99 999 999 99');
    await page.getByLabel(/Mentions supplémentaires/).fill('Mention de test');

    // Sans nom, rien n'est enregistre.
    await page.getByLabel('Nom', { exact: true }).fill('');
    await page.getByRole('button', { name: 'Générer la facture acquittée' }).click();
    await expect(page.getByRole('alert')).toContainText('Indiquez le nom du patient');
    await page.getByLabel('Nom', { exact: true }).fill(LAST_NAME);

    const documentRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/documents'));
    const invoiceRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/billing/invoices'));
    await page.getByRole('button', { name: 'Générer la facture acquittée' }).click();
    const invoice = (await invoiceRequest).postDataJSON();
    expect(invoice.amountCents).toBe(5000);
    expect(invoice.status).toBe('payee');

    // Le PDF porte le patient, le reglement et la mention.
    const pdf = Buffer.from((await documentRequest).postDataJSON().contentBase64, 'base64').toString('latin1');
    for (const text of [LAST_NAME, FIRST_NAME, '12 rue des Tilleuls', '1 85 01 99 999 999 99', '50 EUR', 'Facture acquittée', 'Mention de test']) {
      expect(pdf).toContain(text);
    }
    expect(pdf).not.toContain('Aucun paiement');

    // La facture est generee : un numero est attribue et le PDF est disponible.
    await expect(page.getByText(/Facture n°/)).toBeVisible();

    // « Visualiser » ouvre un onglet et lui donne un vrai PDF. Le navigateur sans ecran
    // n'a pas toujours de lecteur : on controle le type du fichier remis a l'onglet.
    const noteFileType = () => {
      const create = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (file: Blob | MediaSource) => {
        document.documentElement.dataset['fichier'] = (file as Blob).type;
        return create(file);
      };
    };
    await page.evaluate(noteFileType);
    const popupPromise = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Visualiser la facture' }).click();
    await popupPromise;
    await expect(page.locator('html')).toHaveAttribute('data-fichier', 'application/pdf');
    await expect(page.locator('.cw-error-inline')).toHaveCount(0);

    // « Télécharger » est dans le menu a cote, au clavier aussi, et enregistre le fichier directement.
    await page.bringToFront();
    const download = page.getByRole('button', { name: 'Télécharger la facture' });
    await expect(download).toBeHidden();
    await page.getByRole('button', { name: 'Autres actions sur la facture' }).press('Enter');
    await expect(download).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(download).toBeHidden();
    await page.keyboard.press('Enter');
    await expect(download).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await download.press('Enter');
    expect((await downloadPromise).suggestedFilename()).toMatch(/\.pdf$/);
    await expect(download).toBeHidden();

    // Facture sans PDF enregistre (reprise de WebOsteo) : reconstruite, avec les deux memes actions.
    await page.route(/\/api\/patients\/\d+\/documents$/, (route) => route.fulfill({ json: { documents: [] } }));
    page.on('dialog', (dialog) => void dialog.accept());
    await page.addInitScript(noteFileType);
    await page.goto(`/patients/${invoice.patientId}/consultations/${invoice.consultationId}`);
    await page.getByRole('tab', { name: 'Paiement' }).click();
    const rebuiltPopup = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Visualiser la facture' }).click();
    await rebuiltPopup;
    await expect(page.locator('html')).toHaveAttribute('data-fichier', 'application/pdf');
    await page.bringToFront();
    await page.getByRole('button', { name: 'Autres actions sur la facture' }).click();
    const rebuiltDownload = page.waitForEvent('download');
    await download.click();
    expect((await rebuiltDownload).suggestedFilename()).toMatch(/^facture-.+\.pdf$/);
    await expect(page.locator('.cw-error-inline')).toHaveCount(0);
  });
});
