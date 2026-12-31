// Service worker : seul à parler à OsteoSoft (il détient la permission d'hôte sur
// l'origine OsteoSoft). Lit la config (URL + jeton) dans chrome.storage.local,
// mappe les champs Doctolib -> OsteoSoft, et appelle les endpoints existants :
//   - reconnaissance : POST /api/integrations/doctolib/match
//   - patient        : POST /api/patients
//   - RDV            : POST /api/appointments
//   - agenda         : POST /api/integrations/doctolib/agenda/preview (résumé) puis /apply (après confirmation)
// Le jeton est un jeton d'intégration généré dans OsteoSoft (Réglages > Intégrations).

async function getConfig() {
  // Une seule adresse : celle d'OsteoSoft. L'interface y est servie, et l'API sous /api.
  const { baseUrl, token } = await chrome.storage.local.get(['baseUrl', 'token']);
  return { baseUrl: (baseUrl || '').replace(/\/+$/, ''), token: token || '' };
}

/** Version du texte d'accord des réglages (options.html) : à augmenter si les données envoyées changent. */
const CONSENT_VERSION = 1;

/** Aucune donnée ne part vers OsteoSoft sans l'accord donné dans les réglages. */
async function requireConsent() {
  const { consent } = await chrome.storage.local.get(['consent']);
  if (consent?.version !== CONSENT_VERSION) {
    throw Object.assign(new Error('Avant de continuer, donnez votre accord dans les réglages de l\'extension. Rien n\'a été envoyé.'), { needsConsent: true });
  }
}

async function osteo(method, path, body) {
  await requireConsent();
  const { baseUrl, token } = await getConfig();
  if (!baseUrl || !token) {
    throw new Error('Extension non configurée (URL OsteoSoft + jeton).');
  }
  // La version des boutiques n'a accès en http:// qu'à l'ordinateur lui-même (voir extension/package.mjs) : le dire clairement.
  if (baseUrl.startsWith('http://') && !['localhost', '127.0.0.1'].includes(new URL(baseUrl).hostname)
    && !chrome.runtime.getManifest().optional_host_permissions.includes('http://*/*')) {
    throw new Error('L\'adresse d\'OsteoSoft doit commencer par https://, sauf s\'il est installé sur cet ordinateur (http://localhost) : changez-la dans les réglages de l\'extension.');
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    cache: 'no-store',
    // Sans cookies : sinon la session OsteoSoft ouverte dans le navigateur part avec
    // la requête et le serveur exige alors un jeton CSRF au lieu du jeton d'intégration.
    credentials: 'omit',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  }).catch(() => { throw Object.assign(new Error('OsteoSoft ne répond pas. Vérifiez votre connexion et l\'adresse dans les réglages de l\'extension.'), { noAnswer: true }); });
  if (res.status === 404 && path.startsWith('/api/integrations/doctolib/')) {
    throw new Error('Cette version d\'OsteoSoft est trop ancienne pour l\'extension : mettez à jour OsteoSoft.');
  }
  if (!res.ok) {
    // Message du serveur s'il en donne un (ex. 409 « rendez-vous déjà existant »).
    const detail = await res.json().catch(() => null);
    throw Object.assign(new Error(detail?.message || detail?.error || `OsteoSoft ${res.status}`), { detail });
  }
  const text = await res.text();
  // Une page HTML en 200 = l'URL pointe sur le frontend (ex. ng serve), pas sur l'API.
  if (text && !(res.headers.get('content-type') || '').includes('json')) {
    throw new Error("Cette adresse n'est pas l'API OsteoSoft : vérifiez l'URL dans les réglages (en développement : http://localhost:4199).");
  }
  return text ? JSON.parse(text) : null;
}

// --- Correspondance des champs Doctolib -> OsteoSoft ---

function mapSex(biologicalSex) {
  const s = String(biologicalSex || '').toLowerCase();
  if (s === 'f' || s === 'female') return 'Femme';
  if (s === 'm' || s === 'male') return 'Homme';
  return 'Non renseigne';
}

function patientPayload(appt) {
  const p = appt.patient || {};
  return {
    sex: mapSex(p.biological_sex),
    lastName: p.last_name || '',
    firstName: p.first_name || '',
    birthDate: p.birthdate || '',
    mobilePhone: p.phone_number || '',
    landlinePhone: p.secondary_phone_number || '',
    email: p.email || '',
    address1: p.address || '',
    postalCode: p.zipcode || '',
    city: p.city || '',
    country: p.country || 'France',
    socialSecurityNumber: p.ssn || ''
  };
}

async function appointmentPayload(appt, patientId) {
  return {
    patientId,
    startsAt: appt.start_date,
    // Doctolib porte plusieurs statuts ; on crée en « À confirmer » par défaut.
    status: 'A confirmer',
    reason: 'Import Doctolib',
    doctolibRef: await doctolibRef(appt.id)
  };
}

/** Empreinte de l'identifiant Doctolib : OsteoSoft ne reçoit jamais l'identifiant lui-même. */
async function doctolibRef(id) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`doctolib-appointment:${id}`));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function matchPatient(appt) {
  const p = appt.patient || {};
  // En POST : le nom du patient ne passe pas dans l'adresse.
  const match = await osteo('POST', '/api/integrations/doctolib/match', {
    ref: await doctolibRef(appt.id),
    startsAt: new Date(appt.start_date).toISOString(),
    patient: {
      lastName: p.last_name || '', firstName: p.first_name || '', birthName: p.maiden_name || '', birthDate: p.birthdate || '',
      // Un 1er du mois peut remplacer un jour inconnu, et rien ici ne prouve le contraire : OsteoSoft décide.
      birthDateComplete: !String(p.birthdate || '').endsWith('-01')
    }
  });
  const { baseUrl } = await getConfig();
  const { patientId, check, note, consultationId, appointmentExists } = match;
  return {
    patientId,
    check,
    note,
    searchUrl: `${baseUrl}/patients`,
    patientUrl: patientId ? `${baseUrl}/patients/${patientId}` : null,
    consultationUrl: consultationId ? `${baseUrl}/patients/${patientId}/consultations/${consultationId}` : null,
    appointmentExists
  };
}

async function createPatient(appt) {
  const created = await osteo('POST', '/api/patients', patientPayload(appt));
  return created?.patient?.id ?? null;
}

async function createAppointment(appt, patientId) {
  await osteo('POST', '/api/appointments', await appointmentPayload(appt, patientId));
  return true;
}

// --- Agenda affiché dans Doctolib -> OsteoSoft (voir agenda.js) ---

/** Agendas reliés : { [agenda Doctolib]: { calendarId, label } }. Aucune donnée de patient. */
async function getAgendaLinks() {
  const { agendaLinks } = await chrome.storage.local.get(['agendaLinks']);
  return agendaLinks || {};
}

/**
 * Résumé (planId absent) ou application du résumé confirmé. Seuls partent les agendas reliés et les champs
 * utiles ; les coordonnées, seulement à l'application et pour les nouveaux patients (`newPatients`).
 */
/**
 * Absences des agendas reliés. La note n'est envoyée que si OsteoSoft dit que le cabinet ne la masque pas ;
 * sans réponse claire (ancienne version d'OsteoSoft), elle ne part pas.
 */
async function absencePayload(absences, links) {
  let shown = new Set();
  if (absences.some((absence) => absence.note)) {
    const { calendars } = await osteo('POST', '/api/integrations/doctolib/agenda/preview', { agendas: [] });
    shown = new Set(calendars.filter((calendar) => calendar.hideAbsenceNotes === false).map((calendar) => calendar.id));
  }
  return Promise.all(absences.map(async ({ id, agendaId, startsAt, endsAt, note }) => ({
    ref: await doctolibRef(id), agendaId, startsAt, endsAt,
    title: shown.has(links[agendaId].calendarId) ? String(note || '').replace(/\s+/g, ' ').trim().slice(0, 180) : ''
  })));
}

async function syncAgenda({ agenda, planId, newPatients = [] }) {
  const links = await getAgendaLinks();
  const linked = agenda.agendaIds.filter((id) => links[id]);
  const unlinked = agenda.agendaIds.filter((id) => !links[id]);
  const { baseUrl } = await getConfig();
  const common = { agendaUrl: `${baseUrl}/agenda`, unlinked: unlinked.length };
  if (linked.length === 0) {
    if (agenda.agendaIds.length > 1) return { ...common, step: 'one-agenda' };
    const { calendars } = await osteo('POST', '/api/integrations/doctolib/agenda/preview', { agendas: [] });
    return { ...common, step: 'choose', agendaId: unlinked[0], calendars, taken: Object.values(links).map((link) => link.calendarId) };
  }
  // Position dans l'envoi -> position dans l'agenda lu : le résumé revient par position, sans nom.
  const indexes = agenda.items.flatMap((item, index) => (linked.includes(item.agendaId) ? [index] : []));
  // Pas d'absences dans la lecture : le champ n'est pas envoyé, et OsteoSoft ne touche pas à celles déjà reprises.
  const absenceIndexes = (agenda.absences ?? []).flatMap((absence, index) => (linked.includes(absence.agendaId) ? [index] : []));
  const body = {
    ...(agenda.absences ? { absences: await absencePayload(absenceIndexes.map((index) => agenda.absences[index]), links), absencesComplete: !agenda.absencesPartial } : {}),
    ...(planId ? { planId } : {}),
    from: agenda.from,
    to: agenda.to,
    agendas: linked.map((id) => ({ id, calendarId: links[id].calendarId })),
    unreadableRefs: await Promise.all(agenda.unreadableIds.map(doctolibRef)),
    appointments: await Promise.all(indexes.map(async (index) => {
      const { id, agendaId, startsAt, status, patient } = agenda.items[index];
      const { lastName, firstName, birthDate: _birthDate, country: _country, socialSecurityNumber: _ssn, ...contact } = patientPayload({ patient });
      return {
        ref: await doctolibRef(id),
        agendaId,
        startsAt,
        status,
        patient: {
          lastName, firstName, birthName: patient.maiden_name || '', birthDate: patient.birthDate, birthDateComplete: patient.birthDateComplete,
          deleted: patient.deleted,
          ...(planId && newPatients.includes(index) ? { contact } : {})
        }
      };
    }))
  };
  const describe = (result) => ({
    ...common,
    planId: result.planId,
    counts: result.counts,
    entries: result.entries.map((entry) => ({ ...entry, index: indexes[entry.index] })),
    missing: result.missing,
    ...(result.absences ? { absences: { ...result.absences, entries: result.absences.entries.map((entry) => ({ ...entry, index: absenceIndexes[entry.index] })) } } : {}),
    calendars: linked.map((id) => links[id].label)
  });
  try {
    return { ...describe(await osteo('POST', `/api/integrations/doctolib/agenda/${planId ? 'apply' : 'preview'}`, body)), step: planId ? 'done' : 'summary' };
  } catch (error) {
    const detail = error.detail;
    if (detail?.code === 'PLAN_CHANGED') return { ...describe(detail), step: 'summary', notice: detail.message };
    if (detail?.code === 'CALENDAR_UNAVAILABLE') {
      const known = new Set(detail.calendars.map((calendar) => calendar.id));
      await chrome.storage.local.set({ agendaLinks: Object.fromEntries(Object.entries(links).filter(([, link]) => known.has(link.calendarId))) });
      throw new Error('L\'agenda OsteoSoft relié n\'est plus accessible. Affichez un seul agenda Doctolib et cliquez à nouveau pour en choisir un autre.');
    }
    // La demande est peut-être arrivée : on ne sait pas si elle a été appliquée.
    if (planId && error.noAnswer) throw new Error('OsteoSoft n\'a pas répondu : la mise à jour a peut-être été faite. Cliquez à nouveau sur « Mettre à jour OsteoSoft » pour le savoir ; rien ne sera créé en double.');
    throw error;
  }
}

async function linkAgenda({ agendaId, calendarId, label }) {
  const links = await getAgendaLinks();
  await chrome.storage.local.set({ agendaLinks: { ...links, [agendaId]: { calendarId, label } } });
}

// Amène l'onglet OsteoSoft déjà ouvert au premier plan (et sur `url` si fournie) ;
// sans onglet ouvert, en crée un.
async function showOsteoSoft(baseUrl, url) {
  // Motif sans port (les ports ne sont pas admis partout), puis filtre exact sur l'adresse.
  const { protocol, hostname } = new URL(baseUrl);
  const tabs = await chrome.tabs.query({ url: `${protocol}//${hostname}/*` });
  const tab = tabs.find((t) => (t.url || '').startsWith(baseUrl));
  if (!tab) {
    await chrome.tabs.create({ url: url || baseUrl });
    return;
  }
  await chrome.tabs.update(tab.id, { active: true, ...(url && url !== tab.url ? { url } : {}) });
  await chrome.windows.update(tab.windowId, { focused: true });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      const appt = message?.payload?.appointment;
      switch (message?.type) {
        case 'match':
          sendResponse(await matchPatient(appt));
          break;
        case 'createAppointment': {
          await createAppointment(appt, message.payload.patientId);
          sendResponse({ ok: true });
          break;
        }
        case 'createPatient': {
          const patientId = await createPatient(appt);
          if (!patientId) throw new Error('Patient non créé');
          const { baseUrl } = await getConfig();
          sendResponse({ ok: true, patientId, patientUrl: `${baseUrl}/patients/${patientId}` });
          break;
        }
        case 'agenda':
          sendResponse(await syncAgenda(message.payload));
          break;
        case 'linkAgenda':
          await linkAgenda(message.payload);
          sendResponse({ ok: true });
          break;
        case 'openOptions':
          await chrome.runtime.openOptionsPage();
          sendResponse({ ok: true });
          break;
        case 'open': {
          // Uniquement vers OsteoSoft : le message vient d'une page Doctolib.
          const { baseUrl } = await getConfig();
          const url = String(message.payload?.url || '');
          if (!baseUrl || !url.startsWith(`${baseUrl}/`)) throw new Error('Adresse refusée');
          await showOsteoSoft(baseUrl, url);
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ error: 'Action inconnue' });
      }
    } catch (err) {
      sendResponse({ error: err instanceof Error ? err.message : 'Erreur inconnue', needsConsent: Boolean(err?.needsConsent) });
    }
  })();
  return true; // réponse asynchrone
});

// À l'installation, et après une mise à jour qui demande un nouvel accord : ouvre les réglages.
chrome.runtime.onInstalled.addListener(async () => {
  const { consent } = await chrome.storage.local.get(['consent']);
  if (consent?.version !== CONSENT_VERSION) await chrome.runtime.openOptionsPage();
});

// Clic gauche sur l'icône : va sur l'onglet OsteoSoft déjà ouvert, sinon en ouvre un.
// Les réglages restent accessibles par le clic droit (entrée « Options » du navigateur).
chrome.action.onClicked.addListener(async () => {
  const { baseUrl } = await getConfig();
  if (!baseUrl) {
    // Pas encore configurée : rien à ouvrir, on amène l'utilisateur aux réglages.
    chrome.runtime.openOptionsPage();
    return;
  }
  await showOsteoSoft(baseUrl, null);
});
