// Content script (contexte isolé). Rôle :
//  1. injecter injected.js dans la page pour capter la réponse /api/appointments/<id> ;
//  2. à chaque RDV capté, demander au background si le patient existe dans OsteoSoft ;
//  3. afficher le bon bouton flottant (« Créer le RDV » ou « Créer le patient »).
//
// Bouton flottant volontaire : l'ancrage dans le panneau Doctolib dépend d'un DOM
// susceptible de changer. Un bouton fixe, lié au dernier RDV ouvert, est robuste.
// Évolution possible : ancrer le bouton dans le panneau une fois le sélecteur
// stabilisé sur le site réel.

(function injectPageScript() {
  const s = document.createElement('script');
  s.src = chrome.runtime.getURL('src/injected.js');
  s.onload = () => s.remove();
  (document.head || document.documentElement).appendChild(s);
})();

let currentAppointment = null;

const host = document.createElement('div');
host.id = 'osteosoft-doctolib-root';
host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;font-family:system-ui,sans-serif;';
document.documentElement.appendChild(host);

function clearUi() {
  host.replaceChildren();
}

function button(label, onClick, variant) {
  const b = document.createElement('button');
  b.textContent = label;
  const bg = variant === 'secondary' ? '#6c757d' : '#2d7d46';
  b.style.cssText = `display:block;margin-top:8px;padding:10px 14px;border:0;border-radius:8px;color:#fff;background:${bg};cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.2);font-size:14px;`;
  b.addEventListener('click', onClick);
  return b;
}

function toast(message, ok) {
  const t = document.createElement('div');
  t.textContent = message;
  t.style.cssText = `margin-top:8px;padding:8px 12px;border-radius:8px;font-size:13px;color:#fff;background:${ok ? '#2d7d46' : '#b02a37'};max-width:280px;`;
  host.appendChild(t);
}

function patientName(appt) {
  const p = appt.patient || {};
  return `${(p.last_name || '').toUpperCase()} ${p.first_name || ''}`.trim();
}

async function send(type, payload) {
  return chrome.runtime.sendMessage({ type, payload });
}

async function renderFor(appt) {
  clearUi();
  currentAppointment = appt;

  const match = await send('match', { appointment: appt });
  if (!match || match.error) {
    toast(match?.error || 'OsteoSoft injoignable. Vérifiez les réglages de l\'extension.', false);
    return;
  }

  const name = patientName(appt);
  if (match.count > 0) {
    const label = match.count === 1
      ? `Créer le RDV dans OsteoSoft — ${name}`
      : `Créer le RDV (${match.count} patients « ${name} »)`;
    host.appendChild(button(label, async () => {
      const res = await send('createAppointment', { appointment: appt, patientId: match.patientId });
      clearUi();
      toast(res?.ok ? 'Rendez-vous créé dans OsteoSoft.' : (res?.error || 'Échec de la création du RDV.'), Boolean(res?.ok));
    }));
  } else {
    host.appendChild(button(`Créer le patient dans OsteoSoft — ${name}`, async () => {
      const res = await send('createPatientAndAppointment', { appointment: appt });
      clearUi();
      toast(res?.ok ? 'Patient et RDV créés dans OsteoSoft.' : (res?.error || 'Échec de la création.'), Boolean(res?.ok));
    }, 'secondary'));
  }
}

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const msg = event.data;
  if (!msg || msg.source !== 'osteosoft-doctolib' || msg.kind !== 'appointment') return;
  void renderFor(msg.data);
});
