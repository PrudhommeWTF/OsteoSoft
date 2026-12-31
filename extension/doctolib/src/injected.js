// Contexte page (pas isolé) : on écoute les appels que fait déjà le SPA Doctolib.
// Quand l'utilisateur ouvre un rendez-vous, Doctolib appelle
//   GET /api/appointments/<id signé>
// dont la réponse contient le RDV + le patient imbriqué. On ne reconstruit pas
// l'id signé (Rails message verifier) : on réutilise la réponse du SPA et on la
// relaie au content script via window.postMessage.
(() => {
  // Chargé par le manifeste (avant les scripts de la page), et par content.js pour les navigateurs qui ne
  // connaissent pas « world: MAIN » : une seule installation.
  if (window.__osteosoftListening) return;
  window.__osteosoftListening = true;

  const APPOINTMENT_DETAIL = /\/api\/appointments\/[^/?]+/;

  // Agenda : GET /calendar_display/appointments, que la page appelle à chaque changement de vue ou de
  // période, un appel par agenda, sauf si elle a déjà la réponse. On relaie le début de l'appel (l'extension
  // oublie alors la lecture précédente de cette période), puis la réponse.
  // Les absences viennent d'un second appel, sur la même période : GET /calendar_display/recurring_events.
  const AGENDA_PATHS = { '/calendar_display/appointments': 'appointments', '/calendar_display/recurring_events': 'events' };
  let agendaCalls = 0;

  function post(kind, data) {
    window.postMessage({ source: 'osteosoft-doctolib', kind, data }, window.location.origin);
  }

  /** Début d'un appel : renvoie de quoi relayer sa réponse, ou null si ce n'est pas l'agenda. */
  function agendaCall(method, rawUrl) {
    const url = new URL(String(rawUrl), window.location.href);
    if (String(method || 'GET').toUpperCase() !== 'GET' || url.origin !== window.location.origin || !Object.hasOwn(AGENDA_PATHS, url.pathname)) return null;
    // Une réponse partielle (nouveautés, page suivante) ne décrit pas toute la période.
    if ([...url.searchParams.keys()].some((name) => /since|updated|after|cursor|page|limit/i.test(name))) return null;
    const call = { id: agendaCalls += 1, content: AGENDA_PATHS[url.pathname], query: url.search, startLocation: window.location.pathname + window.location.search };
    post('agenda-start', call);
    return (text) => {
      let body = null;
      try { body = typeof text === 'string' ? JSON.parse(text) : text; } catch { /* réponse inconnue : body reste null */ }
      post('agenda', { ...call, body, location: window.location.pathname + window.location.search });
    };
  }

  function startAgendaCall(method, url) {
    try { return agendaCall(method, url); } catch { return null; }
  }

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
    const request = args[0] && typeof args[0] === 'object' && 'url' in args[0] ? args[0] : null;
    const onAgenda = startAgendaCall(args[1]?.method || request?.method, request ? request.url : args[0]);
    return originalFetch.apply(this, args).then((response) => {
      try {
        if (onAgenda && response.ok) response.clone().text().then(onAgenda).catch(() => {});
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
    this.__osteoMethod = method;
    return originalOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function patchedSend(...args) {
    const onAgenda = startAgendaCall(this.__osteoMethod, this.__osteoUrl);
    this.addEventListener('load', () => {
      try {
        if (onAgenda && this.status >= 200 && this.status < 300) {
          onAgenda(['', 'text'].includes(this.responseType) ? this.responseText : this.responseType === 'json' ? this.response : null);
        }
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
