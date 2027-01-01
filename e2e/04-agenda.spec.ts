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

  test('absence sur plusieurs creneaux, puis serie de rendez-vous', async ({ page }) => {
    await page.goto('/agenda');
    await page.getByRole('button', { name: 'Nouveau rendez-vous' }).click();
    await page.getByRole('button', { name: 'Créneau personnel' }).click();
    await page.locator('#create-private-reason').fill(`Absence ${SUFFIX}`);
    await pickCalendarDay(page, 'create-slot-date', '16');
    await page.locator('#create-slot-time').fill('14:00');
    await page.locator('#create-slot-end-time').fill('18:00');

    // L'aide annonce le nombre de creneaux avant la creation.
    await expect(page.locator('#create-slot-end-hint')).toContainText(/\d+ créneaux de .+ seront bloqués, de 14:00 à 18:00/);
    await page.getByRole('button', { name: 'Créer le rendez-vous' }).click();
    await expect(page.getByText(/^\s*\d+ créneaux personnels créés\.\s*$/)).toBeVisible();
    await expect(page.locator('#create-appointment-modal-title')).toBeHidden();

    // L'absence se modifie d'un bloc : fin avancee et titre change.
    const slotsOf = (reason: string) => page.locator('button').filter({ hasText: reason });
    await page.getByRole('button', { name: 'Jour', exact: true }).click();
    const absence = slotsOf(`Absence ${SUFFIX}`);
    const daysTo16 = 16 - new Date().getDate();
    for (let i = 0; i < Math.abs(daysTo16); i += 1) {
      await page.getByRole('button', { name: daysTo16 > 0 ? 'Période suivante' : 'Période précédente' }).click();
    }
    await expect(absence.first()).toBeVisible();
    const before = await absence.count();
    await absence.first().click();
    await expect(page.getByRole('button', { name: 'Annuler le rendez-vous' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Modifier', exact: true }).click();
    await expect(page.locator('#personal-slot-start')).toHaveValue('14:00');
    await page.locator('#personal-slot-end').fill('16:00');
    await page.locator('#personal-slot-label').fill(`Conge ${SUFFIX}`);
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    const edited = slotsOf(`Conge ${SUFFIX}`);
    await expect(edited).not.toHaveCount(0);
    await expect(absence).toHaveCount(0);
    const after = await edited.count();
    expect(after).toBeLessThan(before);

    // Un creneau, puis toute l'absence : supprimes pour de bon, sans motif.
    await edited.first().click();
    await page.getByRole('button', { name: 'Supprimer', exact: true }).click();
    await expect(page.getByRole('radio', { name: /Ce créneau/ })).toBeChecked();
    await page.getByRole('radio', { name: /Toute l'absence/ }).check();
    await page.getByRole('button', { name: `Supprimer ${after} créneaux` }).click();
    await expect(edited).toHaveCount(0);

    // Serie : apercu avec conflit, puis deplacement et annulation groupes. Dans le meme test : une
    // connexion de plus depasserait la limite de l'instance partagee (15 en 10 minutes).
    // Tout se passe le mois prochain : une action groupee ne touche que les rendez-vous a venir.
    // Des lundis : la vue mois masque les jours de fermeture du cabinet.
    const today = new Date();
    const monday = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    monday.setDate(1 + ((8 - monday.getDay()) % 7));
    const pickMonday = async (hostId: string, week: number, hour?: string) => {
      const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7 * week);
      await page.locator(`#${hostId} .os-dp-field`).click();
      await page.locator('.os-dp-popup').getByRole('button', { name: 'Mois suivant' }).click();
      // Par le libelle complet : la grille du mois precedent peut encore etre affichee.
      await page.locator('.os-dp-popup').getByRole('button', {
        name: new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date)
      }).click();
      if (hour) await page.getByLabel('Heure', { exact: true }).selectOption({ label: hour });
      await page.getByRole('button', { name: 'Valider' }).click();
    };
    const newPersonalSlot = async (reason: string, week: number) => {
      await page.getByRole('button', { name: 'Nouveau rendez-vous' }).click();
      await page.getByRole('button', { name: 'Créneau personnel' }).click();
      await page.locator('#create-private-reason').fill(reason);
      await pickMonday('create-slot-date', week);
      await page.locator('#create-slot-time').fill('11:00');
    };
    const modalTitle = page.locator('#create-appointment-modal-title');
    await page.goto('/agenda');

    // Un rendez-vous simple occupe deja la deuxieme date de la serie.
    await newPersonalSlot(`Occupe ${SUFFIX}`, 1);
    await page.getByRole('button', { name: 'Créer le rendez-vous' }).click();
    await expect(modalTitle).toBeHidden();

    await newPersonalSlot(`Serie ${SUFFIX}`, 0);
    await page.getByLabel('Répéter').check();
    await page.locator('#create-repeat-count').fill('4');
    await page.getByRole('button', { name: 'Voir les dates' }).click();
    const rows = page.locator('app-occurrence-list input[type=checkbox]');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(1)).not.toBeChecked();
    await expect(page.locator('app-occurrence-list li').nth(1)).toContainText('Créneau déjà occupé');
    await page.getByRole('button', { name: 'Créer 3 rendez-vous' }).click();
    await expect(page.getByText('3 rendez-vous créés.')).toBeVisible();
    await expect(modalTitle).toBeHidden();

    await page.getByRole('button', { name: 'Mois', exact: true }).click();
    await page.getByRole('button', { name: 'Période suivante' }).click();
    const series = page.getByRole('button', { name: /rendez-vous récurrent/ });
    await expect(series).toHaveCount(3);

    // Deplacer « celui-ci et les suivants » depuis le deuxieme : le premier ne bouge pas.
    await series.nth(1).click();
    await expect(page.getByText('Fait partie d\'une série de rendez-vous')).toBeVisible();
    await page.getByRole('button', { name: 'Reprogrammer' }).click();
    await expect(page.getByLabel('Ce rendez-vous', { exact: true })).toBeChecked();
    await page.getByLabel('Celui-ci et les suivants').check();
    await pickMonday('reschedule-datetime', 2, '15');
    await page.getByRole('button', { name: 'Voir les dates' }).click();
    await expect(rows).toHaveCount(2);
    await page.getByRole('button', { name: 'Déplacer 2 rendez-vous' }).click();
    await expect(page.getByRole('button', { name: /15:00.*rendez-vous récurrent/ })).toHaveCount(2);
    await expect(page.getByRole('button', { name: /11:00.*rendez-vous récurrent/ })).toHaveCount(1);

    // Supprimer toute la repetition : le bouton annonce le nombre, le creneau simple reste.
    await series.first().click();
    await page.getByRole('button', { name: 'Supprimer', exact: true }).click();
    await page.getByRole('radio', { name: 'Toute la répétition à venir' }).check();
    await page.getByRole('button', { name: 'Supprimer 3 créneaux' }).click();
    await expect(series).toHaveCount(0);
    await expect(page.locator('.wc-month-event')).toHaveCount(1);
  });

  test('balayer des creneaux en vue semaine ouvre un creneau personnel sur la plage', async ({ page }) => {
    await page.goto('/agenda');
    await page.getByRole('button', { name: 'Semaine', exact: true }).click();

    // Premiere colonne de la semaine : du 1er au 4e creneau.
    const slots = page.locator('.wc-day-col').first().locator('.wc-slot');
    const start = await slots.nth(0).getAttribute('data-slot-time');
    const from = await slots.nth(0).boundingBox();
    const to = await slots.nth(3).boundingBox();
    if (!from || !to || !start) throw new Error('creneaux de la grille introuvables');
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await expect(page.locator('.wc-slot--selecting')).toHaveCount(4);
    await page.mouse.up();

    await expect(page.locator('#create-appointment-modal-title')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Créneau personnel' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#create-slot-time')).toHaveValue(start);
    // Fin exclue : apres le dernier creneau balaye, donc strictement apres le debut.
    const end = await page.locator('#create-slot-end-time').inputValue();
    expect(end > start).toBe(true);

    page.once('dialog', (dialog) => void dialog.accept());
    await page.locator('.ag-modal-wrap').getByRole('button', { name: 'Annuler' }).click();
  });
});
