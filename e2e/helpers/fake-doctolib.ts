import type { BrowserContext, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { REPO_ROOT } from './instance';

// Fausse page Doctolib (donnees inventees) avec la vraie extension : content.js, agenda.js et injected.js
// dans la page, background.js dans un onglet a part, relies par une fausse API « chrome ». Rien ne sort :
// tout https://pro.doctolib.fr est servi ici, et chaque appel est note.
// Comme le vrai site (releve du 28/12/2026) : adresse /calendar/<date ou « today »>/<vue>, bornes « AAAA-MM-JJ HH:MM:SS »,
// un appel par agenda, et une periode deja vue reaffichee sans appel.
// injected.js est charge avant la page, comme par le manifeste (« world: MAIN »).
// Seule difference avec le navigateur : la racine fantome, fermee, est ouverte pour que le test la lise.

const source = (name: string): string => readFileSync(join(REPO_ROOT, 'extension', 'doctolib', 'src', name), 'utf8');
export const DOCTOLIB = 'https://pro.doctolib.fr';

export type FakeAppointment = Record<string, unknown> & { id: string; patient?: Record<string, unknown> };

export function fakeAppointment(id: string, start: string, lastName: string, firstName: string, more: Record<string, unknown> = {}, patient: Record<string, unknown> = {}): FakeAppointment {
  return {
    id, agenda_id: 11, type: 'appt', start_date: start, end_date: start, updated_at: start, read_only: false, new_patient: false, visit_motive_id: 5, status: 'confirmed',
    patient: {
      first_name: firstName, last_name: lastName, maiden_name: null, birthdate: '1980-05-17', birthdate_precision_type: 0, biological_sex: 'F', phone_number: '0600000001',
      secondary_phone_number: null, email: 'test@example.org', address: '1 rue des Tests', zipcode: '29000', city: 'Quimper', is_temporary: false, deleted_at: null, ...patient
    },
    ...more
  };
}

/** Plage de l'agenda, comme GET /calendar_display/recurring_events (releve du 30/12/2026) : « blck » absence, « open » ouverture. */
export function fakeEvent(id: number, start: string, end: string, more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, agenda_id: 11, all_day: false, visit_motive_ids: [], all_visit_motives: true, on: [], recurring: false, until: start.slice(0, 10), color: '#cccccc', created_at: start,
    use_advanced_configuration: false, start_date: start, end_date: end, exceptions: [], starts: start.slice(0, 10), week_frequency: 1, kind: 'blck', insurance_by_visit_motive_ids: {}, type: 'blck', ...more
  };
}

const page = (monday: string): string => `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Faux Doctolib</title>
<style>body { margin: 0; font: 15px sans-serif; } header { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px; } main { height: 60vh; padding: 8px; background: #eef; white-space: pre; }
#help { position: fixed; right: 12px; bottom: 12px; width: 64px; height: 48px; }</style></head><body>
<header><button data-view="day">Jour</button><button data-view="3days">3 jours</button><button data-view="week">Semaine</button><button data-view="month">Mois</button>
<button id="next">Suivant</button><button id="previous">Précédent</button><button id="unread">Mois sans appel</button><button id="other">Autre agenda</button><button id="patients">Patients</button></header><main></main><button id="help">Aide</button>
<script>
  const state = { ids: '11', view: location.pathname.split('/')[3] || 'week', shift: 0 };
  const seen = new Set();
  const LENGTHS = { day: 1, '3days': 3, week: 7, month: 35 };
  const day = (count) => new Date(Date.parse('${monday}') + count * 86400000).toISOString().slice(0, 10);
  async function load(useXhr) {
    const length = LENGTHS[state.view]; const from = state.shift * length;
    await Promise.all(state.ids.split(',').map(async (id) => {
      const query = new URLSearchParams({ agenda_ids: id, start_date: day(from) + ' 00:00:00', end_date: day(from + length - 1) + ' 23:59:59', view: state.view });
      const url = '/calendar_display/appointments?' + query;
      if (seen.has(url)) return;
      seen.add(url);
      await fetch('/calendar_display/recurring_events?' + query).then((r) => r.text()).catch(() => {});
      if (useXhr) await new Promise((done) => { const x = new XMLHttpRequest(); x.open('GET', url); x.responseType = 'json'; x.onloadend = done; x.send(); });
      else await fetch(url).then((r) => r.text()).catch(() => {});
    }));
    const body = await fetch('/demo/liste').then((r) => r.json());
    document.querySelector('main').textContent = (body.data || []).map((a) => a.start_date + ' ' + (a.patient ? a.patient.last_name + ' ' + a.patient.first_name + ' ' + a.status : '')).join('\\n');
    document.body.dataset.loaded = String(Number(document.body.dataset.loaded || 0) + 1);
  }
  const go = (path) => history.pushState({}, '', path);
  const goAgenda = (view = state.view) => go('/calendar/' + day(state.shift * LENGTHS[state.view]) + '/' + view);
  for (const node of document.querySelectorAll('[data-view]')) node.onclick = () => { state.view = node.dataset.view; goAgenda(); load(true); };
  next.onclick = () => { state.shift += 1; goAgenda(); load(false); };
  previous.onclick = () => { state.shift -= 1; goAgenda(); load(false); };
  unread.onclick = () => goAgenda('month');
  other.onclick = () => { state.ids = '12'; load(false); };
  patients.onclick = () => go('/patients');
  if (location.pathname.startsWith('/calendar/')) { state.ids = new URLSearchParams(location.search).get('ids') || '11'; load(false); }
  fetch('/calendar_display/stats');
  if (location.pathname.startsWith('/pages/appointments/')) fetch('/api/appointments/' + location.pathname.split('/')[3]);
</script></body></html>`;

export type FakeDoctolib = {
  page: Page;
  /** Appels recus par le faux Doctolib : « METHODE chemin ». */
  calls: string[];
  /** Reponse de GET /calendar_display/appointments, filtree sur l'agenda demande. */
  respond: (body: unknown) => void;
  /** Reponse de GET /calendar_display/recurring_events, filtree sur l'agenda demande. */
  respondEvents: (body: unknown) => void;
  open: (path: string) => Promise<void>;
  storage: () => Promise<Record<string, unknown>>;
};

export async function openFakeDoctolib(context: BrowserContext, osteosoftUrl: string, token: string, options: { detail?: FakeAppointment; monday?: string; consent?: boolean } = {}): Promise<FakeDoctolib> {
  const calls: string[] = [];
  let body: unknown = { data: [], meta: {} };
  let events: unknown = [];
  await context.route(`${DOCTOLIB}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/__extension/injected.js') return route.fulfill({ contentType: 'text/javascript', body: source('injected.js') });
    if (url.pathname === '/demo/liste') return route.fulfill({ json: body as object }); // affichage de la fausse page
    calls.push(`${route.request().method()} ${url.pathname}`);
    if (url.pathname === '/calendar_display/appointments') {
      const { data } = body as { data?: FakeAppointment[] };
      const asked = Number(url.searchParams.get('agenda_ids'));
      return route.fulfill({ json: (Array.isArray(data) ? { ...(body as object), data: data.filter((item) => !('agenda_id' in item) || item['agenda_id'] === asked) } : body) as object });
    }
    if (url.pathname === '/calendar_display/recurring_events') {
      const asked = Number(url.searchParams.get('agenda_ids'));
      return route.fulfill({ json: (Array.isArray(events) ? events.filter((item) => item.agenda_id === asked) : events) as object });
    }
    if (url.pathname.startsWith('/api/appointments/')) {
      const listed = ((body as { data?: FakeAppointment[] }).data ?? []).find((item) => url.pathname.endsWith(`/${item.id}`));
      return route.fulfill({ json: (options.detail ?? listed) as object });
    }
    if (url.pathname === '/calendar_display/stats') return route.fulfill({ json: { data: [{ id: 'x', type: 'autre' }] } });
    return route.fulfill({ contentType: 'text/html', body: page(options.monday ?? '2035-01-01') });
  });

  // Service worker : meme code, dans un onglet a l'adresse d'OsteoSoft.
  const worker = await context.newPage();
  await worker.addInitScript(`(() => {
    const store = ${JSON.stringify({ baseUrl: osteosoftUrl, token, ...(options.consent === false ? {} : { consent: { version: 1 } }) })};
    window.__store = store;
    window.chrome = {
      storage: { local: {
        get: async (keys) => Object.fromEntries(keys.filter((key) => key in store).map((key) => [key, JSON.parse(JSON.stringify(store[key]))])),
        set: async (values) => { Object.assign(store, JSON.parse(JSON.stringify(values))); }
      } },
      runtime: { getManifest: () => (${readFileSync(join(REPO_ROOT, 'extension', 'doctolib', 'manifest.json'), 'utf8')}), onInstalled: { addListener() {} }, openOptionsPage: async () => { window.__optionsOpened = true; }, onMessage: { addListener: (listener) => { window.__send = (message) => new Promise((done) => listener(message, {}, done)); } } },
      action: { onClicked: { addListener() {} } }
    };
    ${source('background.js')}
  })();`);
  await worker.goto(`${osteosoftUrl}/api/setup/status`);

  const tab = await context.newPage();
  await tab.exposeFunction('__extensionSend', (message: unknown) => worker.evaluate((m) => (window as unknown as { __send: (v: unknown) => Promise<unknown> }).__send(m), message));
  await tab.addInitScript(`(() => {
    const attach = Element.prototype.attachShadow;
    window.__shadowModes = [];
    Element.prototype.attachShadow = function (options) { window.__shadowModes.push(options.mode); return attach.call(this, { ...options, mode: 'open' }); };
    window.chrome = { runtime: { getURL: () => '${DOCTOLIB}/__extension/injected.js', sendMessage: (message) => window.__extensionSend(message) } };
    ${source('injected.js')}
    const run = () => { ${source('content.js')}\n${source('agenda.js')} };
    // Comme « document_start » : des que l'element racine existe.
    if (document.documentElement) run();
    else new MutationObserver((_list, observer) => { if (document.documentElement) { observer.disconnect(); run(); } }).observe(document, { childList: true });
  })();`);
  return {
    page: tab,
    calls,
    respond: (next) => { body = next; },
    respondEvents: (next) => { events = next; },
    open: async (path) => { await tab.goto(`${DOCTOLIB}${path}`); },
    storage: () => worker.evaluate(() => (window as unknown as { __store: Record<string, unknown> }).__store)
  };
}
