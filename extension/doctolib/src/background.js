// Service worker : seul à parler à OsteoSoft (il détient la permission d'hôte sur
// l'origine OsteoSoft). Lit la config (URL + jeton) dans chrome.storage.local,
// mappe les champs Doctolib -> OsteoSoft, et appelle les endpoints existants :
//   - recherche : GET  /api/patients?search=
//   - patient   : POST /api/patients
//   - RDV       : POST /api/appointments
// Le jeton est un jeton d'intégration généré dans OsteoSoft (Réglages > Intégrations).

async function getConfig() {
  const { baseUrl, token } = await chrome.storage.local.get(['baseUrl', 'token']);
  return { baseUrl: (baseUrl || '').replace(/\/+$/, ''), token: token || '' };
}

async function osteo(method, path, body) {
  const { baseUrl, token } = await getConfig();
  if (!baseUrl || !token) {
    throw new Error('Extension non configurée (URL OsteoSoft + jeton).');
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    throw new Error(`OsteoSoft ${res.status}`);
  }
  const text = await res.text();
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
  return { count: patients.length, patientId: patients[0]?.id ?? null };
}

async function createPatient(appt) {
  const created = await osteo('POST', '/api/patients', patientPayload(appt));
  return created?.patient?.id ?? null;
}

async function createAppointment(appt, patientId) {
  await osteo('POST', '/api/appointments', appointmentPayload(appt, patientId));
  return true;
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
        case 'createPatientAndAppointment': {
          const patientId = await createPatient(appt);
          if (!patientId) throw new Error('Patient non créé');
          await createAppointment(appt, patientId);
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

// Clic sur l'icône de la barre d'outils : ouvre les réglages.
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
