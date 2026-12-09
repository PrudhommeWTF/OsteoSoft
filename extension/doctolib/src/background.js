// Service worker : seul à parler à OsteoSoft (il détient la permission d'hôte sur
// l'origine OsteoSoft). Lit la config (URL + jeton) dans chrome.storage.local,
// mappe les champs Doctolib -> OsteoSoft, et appelle les endpoints existants :
//   - recherche : GET  /api/patients?search=
//   - doublon   : GET  /api/integrations/doctolib/appointment-exists
//   - patient   : POST /api/patients
//   - RDV       : POST /api/appointments
// Le jeton est un jeton d'intégration généré dans OsteoSoft (Réglages > Intégrations).

async function getConfig() {
  const { baseUrl, appUrl, token } = await chrome.storage.local.get(['baseUrl', 'appUrl', 'token']);
  const api = (baseUrl || '').replace(/\/+$/, '');
  // appUrl : adresse de l'interface, si elle diffère de l'API (ex. ng serve en développement).
  return { baseUrl: api, appUrl: (appUrl || '').replace(/\/+$/, '') || api, token: token || '' };
}

async function osteo(method, path, body) {
  const { baseUrl, token } = await getConfig();
  if (!baseUrl || !token) {
    throw new Error('Extension non configurée (URL OsteoSoft + jeton).');
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    // Sans cookies : sinon la session OsteoSoft ouverte dans le navigateur part avec
    // la requête et le serveur exige alors un jeton CSRF au lieu du jeton d'intégration.
    credentials: 'omit',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    // Message du serveur s'il en donne un (ex. 409 « rendez-vous déjà existant »).
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.message || detail?.error || `OsteoSoft ${res.status}`);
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

function appointmentPayload(appt, patientId) {
  return {
    patientId,
    startsAt: appt.start_date,
    // Doctolib porte plusieurs statuts ; on crée en « À confirmer » par défaut.
    status: 'A confirmer',
    reason: 'Import Doctolib'
  };
}

async function matchPatient(appt) {
  const p = appt.patient || {};
  const search = `${p.last_name || ''} ${p.first_name || ''}`.trim();
  const result = await osteo('GET', `/api/patients?search=${encodeURIComponent(search)}`);
  const patients = (result && result.patients) || [];
  const patientId = patients[0]?.id ?? null;
  // Le RDV et sa consultation sont-ils déjà dans OsteoSoft ? (évite de proposer un doublon)
  let appointmentExists = false;
  let consultationId = null;
  if (patientId && appt.start_date) {
    const check = await osteo(
      'GET',
      `/api/integrations/doctolib/appointment-exists?patientId=${patientId}&startsAt=${encodeURIComponent(appt.start_date)}`
    );
    appointmentExists = Boolean(check?.exists);
    consultationId = check?.consultationId ?? null;
  }
  const { appUrl } = await getConfig();
  return {
    count: patients.length,
    patientId,
    patientUrl: patientId ? `${appUrl}/patients/${patientId}` : null,
    consultationUrl: consultationId ? `${appUrl}/patients/${patientId}/consultations/${consultationId}` : null,
    appointmentExists
  };
}

async function createPatient(appt) {
  const created = await osteo('POST', '/api/patients', patientPayload(appt));
  return created?.patient?.id ?? null;
}

async function createAppointment(appt, patientId) {
  await osteo('POST', '/api/appointments', appointmentPayload(appt, patientId));
  return true;
}

// Amène l'onglet OsteoSoft déjà ouvert au premier plan (et sur `url` si fournie) ;
// sans onglet ouvert, en crée un.
async function showOsteoSoft(appUrl, url) {
  // Motif sans port (les ports ne sont pas admis partout), puis filtre exact sur l'adresse.
  const { protocol, hostname } = new URL(appUrl);
  const tabs = await chrome.tabs.query({ url: `${protocol}//${hostname}/*` });
  const tab = tabs.find((t) => (t.url || '').startsWith(appUrl));
  if (!tab) {
    await chrome.tabs.create({ url: url || appUrl });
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
          const { appUrl } = await getConfig();
          sendResponse({ ok: true, patientId, patientUrl: `${appUrl}/patients/${patientId}` });
          break;
        }
        case 'open': {
          // Uniquement vers OsteoSoft : le message vient d'une page Doctolib.
          const { appUrl } = await getConfig();
          const url = String(message.payload?.url || '');
          if (!appUrl || !url.startsWith(`${appUrl}/`)) throw new Error('Adresse refusée');
          await showOsteoSoft(appUrl, url);
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ error: 'Action inconnue' });
      }
    } catch (err) {
      sendResponse({ error: err instanceof Error ? err.message : 'Erreur inconnue' });
    }
  })();
  return true; // réponse asynchrone
});

// Clic gauche sur l'icône : va sur l'onglet OsteoSoft déjà ouvert, sinon en ouvre un.
// Les réglages restent accessibles par le clic droit (entrée « Options » du navigateur).
chrome.action.onClicked.addListener(async () => {
  const { appUrl } = await getConfig();
  if (!appUrl) {
    // Pas encore configurée : rien à ouvrir, on amène l'utilisateur aux réglages.
    chrome.runtime.openOptionsPage();
    return;
  }
  await showOsteoSoft(appUrl, null);
});
