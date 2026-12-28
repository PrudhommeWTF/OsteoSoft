import { defineConfig } from '@playwright/test';

// Essai a la main de l'extension Doctolib : npm run demo:doctolib (voir doctolib-demo.ts).
export default defineConfig({
  testDir: '.',
  testMatch: 'doctolib-demo.ts',
  timeout: 0,
  reporter: 'line',
  use: { channel: 'chrome', headless: !!process.env['DEMO_HEADLESS'], viewport: null, locale: 'fr-FR' }
});
