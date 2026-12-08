import { test, expect } from '@playwright/test';
import { ensureLoggedIn, pickCalendarDay } from './helpers/app';

// Parcours 4 : agenda et rendez-vous.
//
// On cree un rendez-vous prive (sans dependance a un patient) depuis l'agenda,
// et on verifie qu'il est accepte puis affiche dans le calendrier.

const SUFFIX = Date.now().toString().slice(-6);
const REASON = `Reunion ${SUFFIX}`;

test.describe.serial('Agenda et rendez-vous', () => {
  test.beforeEach(async ({ page }) => {
    await ensureLoggedIn(page);
  });

  test('creer un rendez-vous prive l affiche dans le calendrier', async ({ page }) => {
    await page.goto('/agenda');

    await page.getByRole('button', { name: 'Nouveau rendez-vous' }).click();
    await expect(page.locator('#create-appointment-modal-title')).toBeVisible();

    // Rendez-vous prive : evite la dependance a un patient existant.
    await page.getByRole('button', { name: 'Créneau personnel' }).click();
    await page.locator('#create-private-reason').fill(REASON);

    // Date (selecteur calendrier) et heure : renseignent le creneau (startsAt).
    await pickCalendarDay(page, 'create-slot-date');
    await page.locator('#create-slot-time').fill('10:00');

    // On ne renseigne PAS le motif : il est facultatif (interface et serveur).
    await page.getByRole('button', { name: 'Créer le rendez-vous' }).click();

    // La creation est confirmee par le serveur.
    await expect(page.getByText('Rendez-vous créé avec succès.')).toBeVisible();

    // Le rendez-vous (le 15 du mois courant) apparait dans la vue mensuelle.
    // On cible par le libelle visible : bsTooltip deplace l'attribut title vers
    // data-bs-original-title, un selecteur [title=...] ne matcherait plus.
    await page.getByRole('button', { name: 'Mois', exact: true }).click();
    await expect(page.locator('.wc-month-event').first()).toBeVisible();
  });

  test('fermer un rendez-vous en cours de saisie demande confirmation', async ({ page }) => {
    await page.goto('/agenda');
    await page.getByRole('button', { name: 'Nouveau rendez-vous' }).click();
    const title = page.locator('#create-appointment-modal-title');
    await expect(title).toBeVisible();

    // Fenetre intacte : elle se ferme sans question.
    let dialogs = 0;
    page.on('dialog', () => { dialogs += 1; });
    await page.locator('.ag-modal-wrap').getByRole('button', { name: 'Annuler' }).click();
    await expect(title).toBeHidden();
    expect(dialogs).toBe(0);
    page.removeAllListeners('dialog');

    // Fenetre remplie : refuser la confirmation garde la saisie.
    await page.getByRole('button', { name: 'Nouveau rendez-vous' }).click();
    await page.getByRole('button', { name: 'Créneau personnel' }).click();
    await page.locator('#create-private-reason').fill('Saisie a ne pas perdre');
    page.once('dialog', (dialog) => {
      expect(dialog.message()).toContain('Fermer sans enregistrer');
      void dialog.dismiss();
    });
    await page.locator('.ag-modal-wrap').getByRole('button', { name: 'Annuler' }).click();
    await expect(title).toBeVisible();
    await expect(page.locator('#create-private-reason')).toHaveValue('Saisie a ne pas perdre');

    // Accepter ferme la fenetre.
    page.once('dialog', (dialog) => void dialog.accept());
    await page.locator('.ag-modal-wrap').getByRole('button', { name: 'Annuler' }).click();
    await expect(title).toBeHidden();
  });
});
