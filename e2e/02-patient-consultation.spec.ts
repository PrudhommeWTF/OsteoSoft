import { test, expect } from '@playwright/test';
import { ensureLoggedIn, createPatient, pickBirthDate } from './helpers/app';

// Parcours 2 : creation d'un patient puis d'une consultation.
//
// Coeur metier du logiciel. Le premier scenario cree un patient via l'assistant
// et verifie qu'il apparait dans la liste. Le second ouvre ce patient et cree une
// consultation, puis verifie qu'elle est bien rattachee au dossier.
//
// L'instance est partagee : le patient cree au premier scenario est reutilise au
// second (describe.serial). Un suffixe unique evite les collisions entre executions.

const SUFFIX = Date.now().toString().slice(-6);
const LAST_NAME = `Test${SUFFIX}`;
const FIRST_NAME = 'Camille';
// Un pixel bleu : le format des dessins faits avant le schema a zones.
const LEGACY_DRAWING = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test.describe.serial('Creation patient et consultation', () => {
  test.beforeEach(async ({ page }) => {
    await ensureLoggedIn(page);
  });

  test('creer un patient l ajoute a la liste', async ({ page }) => {
    const doctor = `Dr Roux${SUFFIX}`;
    await createPatient(page, { lastName: LAST_NAME, firstName: FIRST_NAME, sex: 'Femme', primaryDoctor: doctor });

    // La creation mene a la fiche du patient, avec la suite proposee.
    await expect(page.getByText('Que souhaitez-vous faire maintenant ?')).toBeVisible();

    // Le patient figure dans la liste, meme sans rendez-vous ni consultation.
    await page.goto('/patients');
    // Recherche par nom pour eviter la pagination, puis le patient doit apparaitre.
    await page.locator('input.pat-search-input').fill(LAST_NAME);
    await expect(page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') })).toBeVisible();

    // Le médecin traitant est entré au carnet : il est proposé dès le début de saisie pour le patient suivant.
    await page.goto('/patients/nouveau');
    await page.getByRole('button', { name: 'Homme', exact: true }).click();
    await page.locator('#lastName').fill(`Autre${SUFFIX}`);
    await page.locator('#firstName').fill('Louis');
    await pickBirthDate(page);
    await page.locator('#consentSigned').check();
    // Lien de parenté choisi par fiche, avec le lien saisi.
    await page.locator('#relatedPatientSearch').fill(LAST_NAME);
    await page.getByRole('button', { name: new RegExp(LAST_NAME, 'i') }).filter({ hasText: 'Ajouter' }).click();
    await page.getByRole('textbox', { name: new RegExp(`Lien de parenté avec ${LAST_NAME}`, 'i') }).fill('sœur');
    for (const heading of ['Coordonnées', 'Autres informations']) {
      await page.getByRole('button', { name: 'Continuer', exact: true }).click();
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    }
    await page.locator('#primaryDoctorSearch').fill(`roux${SUFFIX}`);
    await page.getByRole('button', { name: new RegExp(`Roux${SUFFIX}.*Médecin traitant`) }).click();
    await expect(page.locator('#primaryDoctorSearch')).toHaveValue(`Roux${SUFFIX}`);
    await expect(page.getByText('y sera ajouté')).toHaveCount(0);

    // Enregistre la fiche : sinon son brouillon rouvre la création à l'étape 3 pour les scénarios suivants.
    await page.getByRole('button', { name: 'Enregistrer la fiche', exact: true }).click();
    await page.waitForURL(/\/patients\/\d+\?nouveau=1$/);
    await expect(page.locator('.pd-related-list')).toContainText(LAST_NAME, { ignoreCase: true });
    await expect(page.locator('.pd-related-list')).toContainText('sœur');
    // L'icône dit si le proche est une femme ou un homme, avec le mot pour un lecteur d'écran.
    await expect(page.locator('.pd-related-list li .fa-venus')).toBeVisible();
    await expect(page.locator('.pd-related-list li')).toContainText('Femme');

    // Depuis cette fiche, la recherche du bandeau ouvre la fiche d'un autre patient (la page se recrée).
    await page.locator('input.topbar-search-input').fill(LAST_NAME);
    await page.locator('.search-result-item').first().click();
    await expect(page.locator('.pd-patient-name')).toContainText(LAST_NAME, { ignoreCase: true });
    // Le lien est revenu sur la fiche de Camille, vers celle de Louis.
    await expect(page.locator('.pd-related-list a')).toContainText(`Autre${SUFFIX}`, { ignoreCase: true });
    await expect(page.locator('.pd-related-list li .fa-mars')).toBeVisible();

    // Liste triée par nom par défaut ; un clic sur l'en-tête inverse l'ordre (gardé dans l'adresse).
    await page.goto('/patients');
    await page.locator('input.pat-search-input').fill(SUFFIX);
    const names = page.locator('.pat-row .pat-name');
    await expect(names).toHaveCount(2);
    await expect(names.first()).toContainText(`Autre${SUFFIX}`, { ignoreCase: true });
    await page.getByRole('button', { name: /^Patient·e, trié par ordre croissant/ }).click();
    await expect(names.first()).toContainText(LAST_NAME, { ignoreCase: true });
    await expect(page).toHaveURL(/tri=patient-desc/);

    // Recherche avancée : décocher « Femme » et « Indéterminé » garde Louis et écarte Camille.
    await page.goto('/patients');
    await page.locator('input.pat-search-input').fill(SUFFIX);
    await page.getByRole('button', { name: 'Recherche avancée' }).click();
    await page.locator('.pat-sex-option', { hasText: 'Femme' }).click();
    await page.locator('.pat-sex-option', { hasText: 'Indéterminé' }).click();
    await expect(page.getByRole('link', { name: new RegExp(`Autre${SUFFIX}`, 'i') })).toBeVisible();
    await expect(page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') })).toHaveCount(0);
    // Le critère s'affiche en étiquette : la retirer rend toute la liste.
    await page.getByRole('button', { name: 'Retirer le critère Homme' }).click();
    await expect(page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') })).toBeVisible();
    // Critère chiffré en base (médecin traitant), filtré par le serveur.
    await page.locator('#filter-medecin').fill(`roux${SUFFIX}`);
    await expect(page.getByText('2 patients correspondent')).toBeVisible();
  });

  test('creer une consultation la rattache au dossier patient', async ({ page }) => {
    // Ouvrir le dossier du patient cree au scenario precedent.
    await page.goto('/patients');
    await page.locator('input.pat-search-input').fill(LAST_NAME);
    await page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);

    // Le dossier n'a pas encore de consultation.
    await expect(page.getByText('Aucune consultation enregistrée')).toBeVisible();

    // Nouvelle consultation : les champs obligatoires (date/heure) sont pre-remplis.
    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await expect(page).toHaveURL(/\/consultations\/nouvelle$/);

    await page.locator('.cw-title-input').fill('Consultation de controle');
    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();

    // Retour au dossier patient, la consultation apparait.
    await expect(page).toHaveURL(/\/patients\/\d+$/);
    await expect(page.getByText('Aucune consultation enregistrée')).toBeHidden();
    await expect(page.locator('.pd-consult-card').first()).toBeVisible();
  });

  test('une saisie de consultation quittee par erreur est retrouvee dans le brouillon', async ({ page }) => {
    await page.goto('/patients');
    await page.locator('input.pat-search-input').fill(LAST_NAME);
    await page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') }).click();
    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await expect(page).toHaveURL(/\/consultations\/nouvelle$/);

    // Saisie, puis depart immediat SANS enregistrer (mauvaise manipulation) :
    // le brouillon doit etre ecrit en quittant l'ecran, sans attendre le minuteur.
    await page.getByRole('textbox', { name: 'Motif principal' }).click();
    await page.keyboard.type('Douleur lombaire depuis trois semaines');
    await page.getByRole('button', { name: 'Annuler' }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);

    // Retour sur une nouvelle consultation : la saisie est la, et l'ecran le dit.
    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await expect(page.getByText('Votre saisie a été retrouvée.')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Motif principal' })).toContainText('Douleur lombaire depuis trois semaines');
  });

  test('enregistrer et continuer puis fermer ne cree qu une seule consultation', async ({ page }) => {
    await page.goto('/patients');
    await page.locator('input.pat-search-input').fill(LAST_NAME);
    await page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') }).click();
    // Le patient a deja une consultation (test precedent) : on attend son affichage avant de compter.
    await expect(page.locator('.pd-consult-card').first()).toBeVisible();
    const before = await page.locator('.pd-consult-card').count();

    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await page.locator('.cw-title-input').fill('Consultation en deux temps');
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    // L'ecran passe en modification de la consultation creee.
    await expect(page).toHaveURL(/\/consultations\/\d+$/);

    // Schema corporel : un ancien dessin a main levee, enregistre avant les zones, reste lisible...
    const legacy = JSON.stringify({ v: 1, bg: 'adulte', drawing: LEGACY_DRAWING });
    await page.route('**/consultations/*', (route) => route.request().method() === 'PATCH'
      ? route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), schemaHtml: legacy }) })
      : route.continue());
    const savedLegacy = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    await savedLegacy;
    await page.unroute('**/consultations/*');
    await page.reload();
    const oldDrawing = page.getByRole('img', { name: /Dessin à main levée/ });
    await expect(oldDrawing).toBeVisible();

    // ... et le reste apres le choix de zones, au clic puis par leur nom.
    await page.locator('.body [data-zone="fesse-d"]').click();
    await page.getByLabel('Ajouter une zone par son nom').fill('Lombaires');
    await page.getByRole('group', { name: 'Intensité, Lombaires' }).getByRole('button', { name: 'Forte' }).click();
    const report = 'Zones douloureuses : lombaires (forte), fesse droite (moyenne).';
    await expect(page.getByText(report)).toBeVisible();
    const savedZones = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    await savedZones;
    await page.reload();
    await expect(page.getByText(report)).toBeVisible();
    await expect(oldDrawing).toHaveAttribute('src', LEGACY_DRAWING);
    //SHOT

    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);
    await expect(page.locator('.pd-consult-card')).toHaveCount(before + 1);

    // Une consultation marquee gratuite le reste apres rechargement. Meme scenario que
    // ci-dessus, et non un test a part : chaque test se reconnecte, et la suite complete
    // doit rester sous la limite de 15 connexions par 10 minutes.
    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await page.locator('.cw-title-input').fill('Seance offerte');
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    await expect(page).toHaveURL(/\/consultations\/\d+$/);

    // Onglet de paiement : le choix « gratuite » est enregistre sur la consultation.
    await page.goto(`${page.url()}?onglet=paiement`);
    const free = page.getByRole('button', { name: 'Consultation gratuite' });
    const saved = page.waitForResponse((r) => r.url().endsWith('/billable') && r.ok());
    await free.click();
    await saved;
    await page.reload();
    await expect(free).toHaveAttribute('aria-pressed', 'true');

    // Le dossier du patient le signale.
    await page.goto(page.url().replace(/\/consultations\/.*$/, ''));
    await expect(page.locator('.pd-billing-pill--free')).toHaveText('Gratuite');
  });
});
