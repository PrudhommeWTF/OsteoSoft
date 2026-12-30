// Réglages : stocke l'URL OsteoSoft + le jeton, et demande la permission d'hôte
// (optional_host_permissions) sur l'origine OsteoSoft pour autoriser les appels
// cross-origin du service worker.
/** Même valeur que dans background.js. */
const CONSENT_VERSION = 1;
// La version des boutiques n'accepte http:// que vers cet ordinateur ; celle téléchargée depuis OsteoSoft, partout (voir extension/package.mjs).
const HTTP_ALLOWED = chrome.runtime.getManifest().optional_host_permissions.includes('http://*/*');
const $ = (id) => document.getElementById(id);
/** Adresse http:// d'un autre ordinateur : les données passeraient en clair sur le réseau. */
const isClearText = (baseUrl) => /^http:/.test(baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(baseUrl);
/** Sans le port : Firefox le refuse dans les demandes d'accès. */
const originPattern = (baseUrl) => { const { protocol, hostname } = new URL(baseUrl); return `${protocol}//${hostname}/*`; };

function setStatus(message, ok) {
  const el = $('status');
  el.textContent = message;
  el.className = `status ${ok ? 'ok' : 'err'}`;
}

/** Agendas Doctolib reliés à un agenda OsteoSoft, avec de quoi retirer chaque lien. */
async function renderAgendas() {
  const { agendaLinks = {} } = await chrome.storage.local.get(['agendaLinks']);
  const rows = Object.entries(agendaLinks).map(([id, link]) => {
    const row = document.createElement('li');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Retirer';
    remove.setAttribute('aria-label', `Retirer le lien de l'agenda Doctolib n° ${id}`);
    remove.addEventListener('click', async () => {
      const { agendaLinks: { [id]: _removed, ...rest } = {} } = await chrome.storage.local.get(['agendaLinks']);
      await chrome.storage.local.set({ agendaLinks: rest });
      await renderAgendas();
      setStatus('Lien retiré.', true);
    });
    row.append(`Agenda Doctolib n° ${id} → ${link.label}`, remove);
    return row;
  });
  $('agendas').replaceChildren(...rows);
  if (rows.length === 0) $('agendas').textContent = 'Aucun agenda relié.';
}

async function renderConsent() {
  const { consent } = await chrome.storage.local.get(['consent']);
  const given = consent?.version === CONSENT_VERSION;
  $('consent').checked = given;
  $('withdraw').hidden = !given;
}

/** Retrait de l'accord : plus rien ne part, et l'adresse, le jeton et les agendas reliés sont effacés. */
async function withdraw() {
  const { baseUrl } = await chrome.storage.local.get(['baseUrl']);
  await chrome.storage.local.clear();
  if (baseUrl) await chrome.permissions.remove({ origins: [originPattern(baseUrl)] }).catch(() => false);
  $('baseUrl').value = '';
  $('token').value = '';
  await renderConsent();
  await renderAgendas();
  setStatus('Accord retiré : l\'extension n\'envoie plus rien. Pensez à révoquer le jeton dans OsteoSoft.', true);
}

async function load() {
  void renderAgendas();
  const { baseUrl, token } = await chrome.storage.local.get(['baseUrl', 'token']);
  await renderConsent();
  $('http-hint').textContent = HTTP_ALLOWED
    ? 'OsteoSoft est installé sur cet ordinateur : http://localhost:4199 convient. Sinon, préférez https:// : en http://, les données des patients circulent en clair sur le réseau.'
    : 'Si OsteoSoft est installé sur cet ordinateur : http://localhost:4199. Sinon, elle doit commencer par https://.';
  if (baseUrl) $('baseUrl').value = baseUrl;
  if (token) $('token').value = token;
}

async function save() {
  const baseUrl = $('baseUrl').value.trim().replace(/\/+$/, '');
  const token = $('token').value.trim();

  if (!$('consent').checked) {
    setStatus('Cochez d\'abord votre accord, en haut de la page.', false);
    $('consent').focus();
    return;
  }
  if (!HTTP_ALLOWED && isClearText(baseUrl)) {
    setStatus('L\'adresse doit commencer par https://. Seul un OsteoSoft installé sur cet ordinateur peut garder http://localhost.', false);
    return;
  }
  if (!/^https?:\/\//.test(baseUrl)) {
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
    origins = [originPattern(baseUrl)];
  } catch {
    setStatus('Adresse invalide.', false);
    return;
  }
  const granted = await chrome.permissions.request({ origins });
  if (!granted) {
    setStatus('Permission d\'accès à OsteoSoft refusée.', false);
    return;
  }

  // Autre adresse : les agendas choisis n'y existent pas, ou en désignent d'autres.
  const previous = await chrome.storage.local.get(['baseUrl']);
  if (previous.baseUrl && previous.baseUrl !== baseUrl) await chrome.storage.local.remove('agendaLinks');
  await chrome.storage.local.set({ baseUrl, token, consent: { version: CONSENT_VERSION, at: new Date().toISOString() } });
  await renderConsent();
  await renderAgendas();
  await chrome.storage.local.remove('appUrl'); // ancien réglage « adresse de l'interface »
  setStatus(isClearText(baseUrl) ? 'Réglages enregistrés. Attention : cette adresse n\'est pas chiffrée.' : 'Réglages enregistrés.', true);
}

$('save').addEventListener('click', save);
$('withdraw').addEventListener('click', withdraw);
void load();
