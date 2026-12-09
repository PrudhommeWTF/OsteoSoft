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
  const { baseUrl, token } = await chrome.storage.local.get(['baseUrl', 'token']);
  if (baseUrl) $('baseUrl').value = baseUrl;
  if (token) $('token').value = token;
}

async function save() {
  const baseUrl = $('baseUrl').value.trim().replace(/\/+$/, '');
  const token = $('token').value.trim();

  if (!/^https?:\/\//.test(baseUrl)) {
    setStatus('Adresse invalide (http:// ou https:// attendu).', false);
    return;
  }
  if (!token.startsWith('osteo_dl_')) {
    setStatus('Jeton invalide (il commence par « osteo_dl_ »).', false);
    return;
  }

  // Autorise les appels vers l'origine OsteoSoft.
  let origin;
  try {
    origin = `${new URL(baseUrl).origin}/*`;
  } catch {
    setStatus('Adresse invalide.', false);
    return;
  }
  const granted = await chrome.permissions.request({ origins: [origin] });
  if (!granted) {
    setStatus('Permission d\'accès à OsteoSoft refusée.', false);
    return;
  }

  await chrome.storage.local.set({ baseUrl, token });
  setStatus('Réglages enregistrés.', true);
}

$('save').addEventListener('click', save);
void load();
