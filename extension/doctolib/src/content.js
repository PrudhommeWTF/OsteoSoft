// Content script (contexte isolé). Rôle :
//  1. injecter injected.js dans la page pour capter la réponse /api/appointments/<id> (et l'agenda, voir agenda.js) ;
//  2. à chaque RDV capté, demander au background ce qu'OsteoSoft en sait (patient, RDV) ;
//  3. afficher un menu déroulant « OsteoSoft » regroupant les actions possibles.
//
// Nos éléments restent hors du DOM de Doctolib (React le réécrit) : un conteneur fixe,
// simplement positionné à gauche du bouton « Annuler » de la fiche (voir place()).
//
// Durcissement : un script de la page pro.doctolib.fr peut forger le message d'injected.js et
// cliquer par programme. Le menu vit donc dans une racine fantôme fermée (la page ne voit pas si la
// personne est patiente du cabinet, ni le lien de sa fiche), et ses actions n'acceptent que les clics réels (isTrusted).

(function injectPageScript() {
  const s = document.createElement('script');
  s.src = chrome.runtime.getURL('src/injected.js');
  s.async = false;
  s.onload = () => s.remove();
  (document.head || document.documentElement).appendChild(s);
})();

const ROOT = 'osteosoft-doctolib-root';
const host = document.createElement('div');
host.id = ROOT;
// Dès le début du chargement, pour entendre le premier appel de l'agenda ; nos éléments attendent la page.
const whenPageReady = (run) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', run, { once: true }) : run());
whenPageReady(() => document.documentElement.appendChild(host));
// En style en ligne : une règle de la page sur les div l'emporterait sur :host.
host.style.cssText = 'position: fixed; right: 16px; bottom: 76px; z-index: 2147483647; display: flex;'
  + 'flex-direction: column; align-items: flex-end; gap: 8px;'
  + 'font: 600 15px/1.3 system-ui, sans-serif; letter-spacing: normal; text-transform: none;';
const shadow = host.attachShadow({ mode: 'closed' });

// Styles dans la racine fantôme : rien ne déborde sur Doctolib, et ses styles globaux
// (boutons, liens) ne touchent pas nos éléments.
const style = document.createElement('style');
style.textContent = `
* { box-sizing: border-box; font: inherit; letter-spacing: inherit; text-transform: inherit; }
.osd-toggle { display: flex; align-items: center; gap: 8px; padding: 9px 14px;
  border: 1px solid #b8c6d8; border-radius: 8px; color: #14304f; background: #fff; cursor: pointer;
  font-weight: 700; box-shadow: 0 2px 6px rgba(20,48,79,.1); }
.osd-toggle:hover { background: #e8f0f9; }
.osd-logo { display: grid; place-items: center; width: 20px; height: 20px; flex: none;
  border-radius: 5px; background: #3a68a8; color: #fff; }
.osd-logo svg { width: 12px; height: 11px; }
.osd-sep { height: 1px; margin: 6px 0; background: #d5e0ec; }
.osd-menu { min-width: 280px; max-width: 340px; margin: 0; padding: 6px; background: #fff; color: #1d2a3a;
  border: 1px solid #b8c6d8; border-radius: 10px; box-shadow: 0 26px 50px -24px rgba(20,48,79,.5); }
.osd-item { display: block; width: 100%; padding: 11px 12px; border: 0; border-radius: 6px;
  background: none; color: inherit; text-align: left; text-decoration: none; cursor: pointer; }
.osd-item:first-child, .osd-item:hover, .osd-item:focus-visible {
  background: #e8f0f9; color: #2b5290; outline: none; }
.osd-item:focus-visible, .osd-toggle:focus-visible { outline: 2px solid #3a68a8; outline-offset: 2px; }
.osd-item[disabled] { cursor: progress; opacity: .6; }
.osd-note { padding: 11px 12px; color: #55657a; font-weight: 500; }
.osd-notice { max-width: 280px; padding: 9px 12px; border-radius: 8px; color: #fff; font-size: 13px; }
`;

// Affiche ou masque le conteneur, puis le colle à gauche du bouton « Annuler », bas aligné sur lui. Si Doctolib
// change ce bouton, on retombe sur l'angle bas droit, au-dessus de la barre d'actions.
function place() {
  // Visible uniquement sur la page du RDV capté (/pages/appointments/<id>) : Doctolib est
  // une SPA, sans ce test le menu resterait affiché, avec l'ancien patient, sur l'agenda etc.
  const visible = Boolean(state) && window.location.pathname.includes(String(state.appt.id));
  host.style.display = visible ? 'flex' : 'none';
  if (!visible) {
    if (menuOpen) {
      menuOpen = false;
      render();
    }
    return;
  }
  const cancel = document.querySelector('[data-test-id="cancel-consultation-button"]');
  const rect = cancel?.getBoundingClientRect();
  const found = rect && rect.width > 0;
  host.style.right = `${found ? window.innerWidth - rect.left + 12 : 16}px`;
  host.style.bottom = `${found ? window.innerHeight - rect.bottom : 76}px`;
}
// shortcut: suivi par minuterie (navigation SPA et barre d'actions sans événement fiable) ;
// passer à un ResizeObserver/MutationObserver si le décalage d'une demi-seconde gêne.
setInterval(() => { if (state) place(); }, 500);

// Dernier RDV capté et ce qu'OsteoSoft en sait :
// { appt, loading, error, check, searchUrl, note, patientId, patientUrl, appointmentExists, consultationUrl, busy }
let state = null;
let menuOpen = false;
let notice = null; // { message, ok } : retour d'une action, affiché au-dessus du bouton
let noticeTimer;

function send(type, payload) {
  return chrome.runtime.sendMessage({ type, payload });
}

function notify(message, ok) {
  notice = { message, ok };
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice = null; render(); }, 6000);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

// Lotus du logo OsteoSoft : icône « spa » de Font Awesome Free (CC BY 4.0), comme dans l'interface.
function lotusIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 576 512');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('d', 'M169.7 227.5c34.3 18.7 64.5 44.1 88.8 74.5 11.1 13.9 21 28.9 29.4 44.8 8.5-15.9 18.3-30.8 29.4-44.8 24.3-30.5 54.5-55.9 88.8-74.5 41.7-22.7 89.4-35.5 139.7-35.5l9.9 0c11.1 0 20.1 9 20.1 20.1 0 148-119.9 267.9-267.9 267.9l-40.2 0C119.9 480 0 360.1 0 212.1 0 201 9 192 20.1 192l9.9 0c50.4 0 98.1 12.8 139.7 35.5zM303.9 38c16.9 15.9 61.4 63.4 89 142.3-40.1 20.2-75.8 48.2-104.9 82.1-29.2-33.9-64.8-61.8-104.9-82.1 27.6-78.9 72.2-126.4 89-142.3 4.3-4.1 10-6 15.9-6s11.6 2 15.9 6z');
  svg.appendChild(path);
  return svg;
}

function actionItem(label, run) {
  const item = el('button', 'osd-item', label);
  item.type = 'button';
  item.setAttribute('role', 'menuitem');
  item.disabled = Boolean(state.busy);
  item.addEventListener('click', (event) => { if (event.isTrusted) run(); });
  return item;
}

function linkItem(label, url) {
  const item = el('a', 'osd-item', label);
  item.href = url;
  item.target = '_blank';
  item.rel = 'noopener';
  item.setAttribute('role', 'menuitem');
  item.addEventListener('click', (event) => {
    if (!event.isTrusted) {
      event.preventDefault();
      return;
    }
    // Clic simple : réutilise l'onglet OsteoSoft déjà ouvert. Avec Cmd/Ctrl/Maj (ou si
    // l'extension ne répond pas), le lien s'ouvre normalement dans un nouvel onglet.
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault();
      send('open', { url }).then((res) => { if (!res?.ok) window.open(url, '_blank', 'noopener'); });
    }
    menuOpen = false;
    render();
  });
  return item;
}

// Lance une action serveur sur le RDV courant ; ignore la réponse si l'utilisateur
// a ouvert un autre RDV entre-temps.
async function run(type, payload, onOk, failure) {
  const current = state;
  current.busy = true;
  render();
  const res = await send(type, payload);
  current.busy = false;
  if (state !== current) return;
  if (res?.ok) onOk(res);
  else notify(res?.error || failure, false);
  render();
}

function menuItems() {
  if (state.loading) return [el('div', 'osd-note', 'Vérification dans OsteoSoft…')];
  if (state.error) {
    return [el('div', 'osd-note', state.error), ...(state.needsConsent ? [actionItem('Ouvrir les réglages de l\'extension', () => void send('openOptions'))] : [])];
  }
  // Doute sur la personne : ni choix au hasard, ni fiche en double.
  if (state.check) {
    return [el('div', 'osd-note', `À vérifier dans OsteoSoft. ${state.check}`), linkItem('Chercher ce patient dans OsteoSoft', state.searchUrl)];
  }
  if (!state.patientId) {
    return [actionItem('Créer le patient dans OsteoSoft', () =>
      run('createPatient', { appointment: state.appt }, (res) => {
        // Le menu reste ouvert : les actions sur le patient sont proposées aussitôt.
        Object.assign(state, { patientId: res.patientId, patientUrl: res.patientUrl });
        notify('Patient créé dans OsteoSoft.', true);
      }, 'Échec de la création du patient.'))];
  }
  // La fiche patient d'abord, séparée des actions de création qui suivent.
  const separator = el('div', 'osd-sep', '');
  separator.setAttribute('role', 'separator');
  const items = [linkItem('Ouvrir la fiche OsteoSoft', state.patientUrl), separator];
  if (state.appointmentExists) {
    items.push(el('div', 'osd-note', state.note || 'RDV déjà dans OsteoSoft'));
  } else {
    items.push(actionItem('Créer le RDV dans OsteoSoft', () =>
      run('createAppointment', { appointment: state.appt, patientId: state.patientId }, () => {
        state.appointmentExists = true;
        menuOpen = false;
        notify('Rendez-vous créé dans OsteoSoft.', true);
      }, 'Échec de la création du RDV.')));
  }
  items.push(state.consultationUrl
    ? linkItem('Ouvrir la consultation OsteoSoft (déjà créée)', state.consultationUrl)
    : linkItem('Créer la consultation dans OsteoSoft', `${state.patientUrl}/consultations/nouvelle`));
  return items;
}

function render() {
  shadow.replaceChildren(style);
  if (!state) return;

  if (notice) {
    const n = el('div', 'osd-notice', notice.message);
    n.setAttribute('role', 'status');
    n.style.background = notice.ok ? '#2f7d5b' : '#b02a37';
    shadow.appendChild(n);
  }
  if (menuOpen) {
    const menu = el('div', 'osd-menu', '');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Actions OsteoSoft');
    menu.append(...menuItems());
    shadow.appendChild(menu);
  }
  const toggle = el('button', 'osd-toggle', '');
  const logo = el('span', 'osd-logo', '');
  logo.appendChild(lotusIcon());
  toggle.append(logo, menuOpen ? 'OsteoSoft ▴' : 'OsteoSoft ▾');
  toggle.type = 'button';
  toggle.setAttribute('aria-haspopup', 'menu');
  toggle.setAttribute('aria-expanded', String(menuOpen));
  toggle.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    menuOpen = !menuOpen;
    render();
    (menuOpen ? shadow.querySelector('[role="menuitem"]') : shadow.querySelector('.osd-toggle'))?.focus();
  });
  shadow.appendChild(toggle);
  place();
}

// Clavier : Échap ferme, flèches haut/bas parcourent les actions.
host.addEventListener('keydown', (event) => {
  if (!menuOpen) return;
  if (event.key === 'Escape') {
    menuOpen = false;
    render();
    shadow.querySelector('.osd-toggle')?.focus();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const items = [...shadow.querySelectorAll('[role="menuitem"]')];
    const next = items.indexOf(shadow.activeElement) + (event.key === 'ArrowDown' ? 1 : -1);
    items[(next + items.length) % items.length]?.focus();
  }
});

// Clic en dehors : ferme le menu. composedPath() et non contains() : render() remplace
// nos éléments pendant le clic, la cible n'est donc plus dans le conteneur à ce stade.
document.addEventListener('click', (event) => {
  if (menuOpen && !event.composedPath().includes(host)) {
    menuOpen = false;
    render();
  }
});

async function load(appt) {
  const current = { appt, loading: true };
  state = current;
  menuOpen = false;
  notice = null;
  render();

  const match = await send('match', { appointment: appt });
  if (state !== current) return;
  current.loading = false;
  if (!match || match.error) {
    current.error = match?.error || 'OsteoSoft injoignable. Vérifiez les réglages de l\'extension.';
    current.needsConsent = Boolean(match?.needsConsent);
    notify(current.error, false);
  } else {
    Object.assign(current, match);
  }
  render();
}

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const msg = event.data;
  if (!msg || msg.source !== 'osteosoft-doctolib' || msg.kind !== 'appointment') return;
  void load(msg.data);
});
