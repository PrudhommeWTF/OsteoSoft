// Réglages : stocke l'URL OsteoSoft + le jeton, et demande la permission d'hôte
// (optional_host_permissions) sur l'origine OsteoSoft pour autoriser les appels
// cross-origin du service worker.
const $ = (id) => document.getElementById(id);

function setStatus(message, ok) {
  const el = $('status');
  el.textContent = message;
  el.className = `status ${ok ? 'ok' : 'err'}`;
}

async function load() {
  const { baseUrl, appUrl, token } = await chrome.storage.local.get(['baseUrl', 'appUrl', 'token']);
  if (baseUrl) $('baseUrl').value = baseUrl;
  if (appUrl) $('appUrl').value = appUrl;
  if (token) $('token').value = token;
}

async function save() {
  const baseUrl = $('baseUrl').value.trim().replace(/\/+$/, '');
  const appUrl = $('appUrl').value.trim().replace(/\/+$/, '');
  const token = $('token').value.trim();

  if (!/^https?:\/\//.test(baseUrl) || (appUrl && !/^https?:\/\//.test(appUrl))) {
    setStatus('Adresse invalide (http:// ou https:// attendu).', false);
    return;
  }
  if (!token.startsWith('osteo_dl_')) {
    setStatus('Jeton invalide (il commence par « osteo_dl_ »).', false);
    return;
  }

  // Autorise les appels vers l'origine OsteoSoft.
  // L'origine de l'interface sert à retrouver l'onglet OsteoSoft ouvert (clic sur l'icône).
  let origins;
  try {
    origins = [...new Set([baseUrl, appUrl || baseUrl].map((u) => `${new URL(u).origin}/*`))];
  } catch {
    setStatus('Adresse invalide.', false);
    return;
  }
  const granted = await chrome.permissions.request({ origins });
  if (!granted) {
    setStatus('Permission d\'accès à OsteoSoft refusée.', false);
    return;
  }

  await chrome.storage.local.set({ baseUrl, appUrl, token });
  setStatus('Réglages enregistrés.', true);
}

$('save').addEventListener('click', save);
void load();
