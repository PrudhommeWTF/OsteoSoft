// Contexte page (pas isolé) : on écoute les appels que fait déjà le SPA Doctolib.
// Quand l'utilisateur ouvre un rendez-vous, Doctolib appelle
//   GET /api/appointments/<id signé>
// dont la réponse contient le RDV + le patient imbriqué. On ne reconstruit pas
// l'id signé (Rails message verifier) : on réutilise la réponse du SPA et on la
// relaie au content script via window.postMessage.
(() => {
  const APPOINTMENT_DETAIL = /\/api\/appointments\/[^/?]+/;

  function relay(url, text) {
    if (!APPOINTMENT_DETAIL.test(url)) return;
    try {
      const data = JSON.parse(text);
      // L'endpoint détail porte un patient imbriqué ; la liste (/api/appointments)
      // ne matche pas la regex ci-dessus (pas de segment après le /).
      if (data && data.patient && data.start_date) {
        window.postMessage({ source: 'osteosoft-doctolib', kind: 'appointment', data }, window.location.origin);
      }
    } catch {
      /* réponse non-JSON ou partielle : ignorée */
    }
  }

  // fetch
  const originalFetch = window.fetch;
  window.fetch = function patchedFetch(...args) {
    return originalFetch.apply(this, args).then((response) => {
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (APPOINTMENT_DETAIL.test(url)) {
          response.clone().text().then((t) => relay(url, t)).catch(() => {});
        }
      } catch {
        /* ne jamais casser l'appel d'origine */
      }
      return response;
    });
  };

  // XMLHttpRequest
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function patchedOpen(method, url, ...rest) {
    this.__osteoUrl = url;
    return originalOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function patchedSend(...args) {
    this.addEventListener('load', () => {
      try {
        if (this.__osteoUrl && APPOINTMENT_DETAIL.test(this.__osteoUrl) && this.responseType === '') {
          relay(this.__osteoUrl, this.responseText);
        }
      } catch {
        /* idem */
      }
    });
    return originalSend.apply(this, args);
  };
})();
