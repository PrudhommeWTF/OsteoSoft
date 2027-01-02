import { createRequire } from 'node:module';

import { test, expect, type Page } from '@playwright/test';

import { login } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

const ExcelJS = createRequire(__filename)('exceljs');

// Parcours 37 : l'agenda, la liste des patients et le répertoire se téléchargent en Excel, et le fichier
// s'ouvre avec les bonnes lignes. Personnes inventées, sur sa propre instance.

test.use({ actionTimeout: 8_000, timezoneId: 'Europe/Paris' });

async function download(page: Page, open: string, button: string): Promise<string[][]> {
  await page.getByRole('button', { name: open }).click();
  const file = page.waitForEvent('download');
  await page.getByRole('dialog').getByRole('button', { name: button }).click();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(await (await file).path());
  const rows: string[][] = [];
  workbook.worksheets[0].eachRow((row: { values: unknown[] }) => rows.push(row.values.slice(1).map(String)));
  return rows;
}

test('exports Excel : agenda, patients et répertoire', async ({ browser }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des exports');
    const context = await browser.newContext({ baseURL: instance.baseUrl, locale: 'fr-FR', timezoneId: 'Europe/Paris' });
    const page = await context.newPage();
    await login(page);
    const headers = { 'x-csrf-token': (await context.cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const post = async (path: string, data: unknown) => {
      const response = await page.request.post(path, { data, headers });
      expect(response.status(), await response.text()).toBe(201);
      return response.json();
    };
    const officeId = (await (await page.request.get('/api/offices')).json()).offices[0].id;
    const { patient } = await post('/api/patients', { sex: 'Femme', lastName: 'Export', firstName: 'Alix', consentSigned: true, officeId });
    await post('/api/directory/contacts', { officeId, kind: 'person', firstName: 'Camille', lastName: 'CONTACT', role: 'Médecin' });
    const now = new Date().toISOString();
    await post('/api/appointments', { patientId: patient.id, startsAt: now, status: 'A confirmer', reason: 'Suivi' });
    await post(`/api/patients/${patient.id}/consultations`, { startedAt: now, title: 'lombalgie', practitioner: 'Praticien', reasonItems: [], officeId });

    // Samedi et dimanche affichés : le rendez-vous est aujourd'hui, et le week-end est masqué par défaut.
    const { preferences } = await (await page.request.get('/api/profile/agenda-preferences')).json();
    const saved = await page.request.put('/api/profile/agenda-preferences', { data: { ...preferences, showWeekend: true }, headers });
    expect(saved.status(), await saved.text()).toBe(200);

    await page.goto('/agenda?vue=mois');
    await expect(page.locator('.wc-month-event')).toHaveCount(1);
    const [header, row] = await download(page, 'Exporter', 'Excel');
    expect(row[header.indexOf('patient')]).toMatch(/export/i);
    expect(row[header.indexOf('titreConsultation')]).toBe('lombalgie');

    await page.goto('/patients');
    await expect(page.locator('.pat-row')).toHaveCount(1);
    expect((await download(page, 'Exporter la liste', 'Télécharger en Excel'))[1].join()).toMatch(/export/i);

    await page.goto('/repertoire');
    await expect(page.locator('.dir-card-name')).toHaveCount(1);
    expect((await download(page, 'Exporter', 'Télécharger en Excel'))[1].join()).toMatch(/contact/i);
    await context.close();
  } finally {
    instance.stop();
  }
});
