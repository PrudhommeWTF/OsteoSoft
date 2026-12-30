// Content script (contexte isolé, après content.js dont il reprend el, send, lotusIcon, style et whenPageReady).
// Bouton « Mettre à jour OsteoSoft » sur l'agenda Doctolib : résumé, confirmation, résultat.
//
// L'extension n'appelle jamais Doctolib : elle garde en mémoire, 10 minutes au plus, les réponses que la page a
// chargées, car Doctolib réaffiche une période déjà vue sans la redemander. Seules celles de la vue affichée
// servent. Rien ne part sans clic.
// Même durcissement que le menu : racine fantôme fermée, clics réels seulement.

// /calendar/<date ou « today »>/<vue>
const AGENDA_PAGE = /^\/calendar\/([^/]+)\/([^/]+)\/?$/;
const AGENDA_MAX_AGE_MS = 10 * 60 * 1000;
const RELOAD_MESSAGE = 'L\'agenda affiché n\'a pas encore été lu, ou sa lecture est trop ancienne. Rechargez la page Doctolib (ou changez de période, puis revenez), et réessayez.';
const LOADING_MESSAGE = 'Doctolib charge encore l\'agenda. Réessayez dans un instant ; si ce message revient, rechargez la page.';
const NO_DETAIL_MESSAGE = 'Doctolib ne donne pas le détail des rendez-vous dans cette vue. Affichez la semaine ou la journée, rechargez la page, puis réessayez.';
const CHANGED_MESSAGE = 'Doctolib a changé : l\'extension ne reconnaît plus son agenda. Rien n\'a été envoyé. Mettez l\'extension à jour, ou signalez-le.';

// --- Lecture de la réponse. Champ manquant ou forme inattendue : laissé de côté et compté, jamais deviné. ---

/**
 * Lectures gardées, par agendas et période demandés. En attente : { id, at, asked, pending } ; lue : plus
 * location, puis from, to, agendaIds, items, unreadable, unreadableIds, ou problem.
 */
const reads = new Map();
/** Même chose pour les absences, que Doctolib donne à part : lue, une lecture porte absences et partial. */
const eventReads = new Map();

const isText = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
const isOptionalText = (value, max) => value === null || value === undefined || (typeof value === 'string' && value.length <= max);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
// Coordonnées reprises pour un nouveau patient, avec les longueurs qu'accepte OsteoSoft.
const CONTACT = { biological_sex: 20, phone_number: 50, secondary_phone_number: 50, email: 150, address: 150, zipcode: 20, city: 100 };

const addDays = (day, count) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};
/** Jour (heure de l'ordinateur) d'un instant. */
const localDay = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
/** Borne de période : { day, midnight }, midnight vide pour une date seule ; null si la forme est inconnue. */
function readBound(value) {
  // Doctolib envoie « 2026-11-30 00:00:00 » (heure de l'ordinateur) ; les autres formes sont acceptées aussi.
  const [, day, time, zone] = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(value) ?? [];
  if (!day || Number.isNaN(Date.parse(zone ? value : day))) return null;
  if (!zone) return { day, midnight: time && time === '00:00' };
  const date = new Date(value);
  return { day: localDay(date), midnight: date.getHours() + date.getMinutes() === 0 };
}
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

function readItem(raw) {
  const p = raw?.patient;
  if (!isText(raw?.id, 1000) || !Number.isInteger(raw.agenda_id) || raw.type !== 'appt') return null;
  if (!INSTANT.test(raw.start_date) || Number.isNaN(Date.parse(raw.start_date))) return null;
  if (!['confirmed', 'done', 'no_show', 'no_show_but_ok', 'deleted'].includes(raw.status)) return null;
  // Supprimé d'un côté, actif de l'autre : contradictoire.
  if (raw.deleted_at && raw.status !== 'deleted') return null;
  if (!p || typeof p !== 'object' || !isText(p.last_name, 100) || !isText(p.first_name, 100) || !isOptionalText(p.maiden_name, 100)) return null;
  if (!('birthdate' in p) || !(p.birthdate === null || p.birthdate === '' || (DAY.test(p.birthdate) && !Number.isNaN(Date.parse(p.birthdate))))) return null;
  if (Object.entries(CONTACT).some(([field, max]) => !isOptionalText(p[field], max))) return null;
  return {
    id: raw.id,
    agendaId: String(raw.agenda_id),
    startsAt: new Date(raw.start_date).toISOString(),
    day: localDay(new Date(raw.start_date)),
    status: raw.status,
    patient: {
      last_name: p.last_name.trim(), first_name: p.first_name.trim(), maiden_name: p.maiden_name || '',
      birthDate: p.birthdate || '', precision: p.birthdate_precision_type ?? null, deleted: Boolean(p.deleted_at),
      ...Object.fromEntries(Object.keys(CONTACT).map((field) => [field, p[field] || '']))
    }
  };
}

/**
 * Dernier jour (exclu) de la période. Doctolib peut donner le dernier jour affiché ou le lendemain : une
 * heure lève le doute, sinon la longueur des vues (1, 3 ou 7 jours, mois) ou un rendez-vous ce jour-là.
 */
function periodEnd(from, end, items) {
  const { day, midnight } = end;
  if (midnight !== undefined) return midnight ? day : addDays(day, 1);
  const length = daysBetween(from, day);
  const isNextDay = [1, 3].includes(length) || (length > 0 && length % 7 === 0) || (length > 0 && from.endsWith('-01') && day.endsWith('-01'));
  return isNextDay && !items.some((item) => item.day === day) ? day : addDays(day, 1);
}

/** Ce que la page demande : agendas, période et vue. */
function readQuery(query) {
  const params = new URLSearchParams(query);
  const [start, end, view] = ['start_date', 'end_date', 'view'].map((name) => params.get(name) ?? '');
  const ids = [...params].filter(([name]) => /^agenda_ids(\[\d*\])?$/.test(name)).flatMap(([, value]) => value.match(/\d+/g) ?? []);
  return { ids, view, start: readBound(start), end: readBound(end), period: JSON.stringify([start, end, view]) };
}

function readAgenda({ ids, start, end }, body) {
  if (!Array.isArray(body?.data) || ids.length === 0 || !start || !end || end.day < start.day) return { problem: CHANGED_MESSAGE };
  const from = start.day;
  if (body.data.length > 0 && body.data.every((raw) => !raw || typeof raw !== 'object' || !('patient' in raw))) return { problem: NO_DETAIL_MESSAGE };
  const read = body.data.map(readItem);
  const items = read.filter(Boolean);
  if (body.data.length > 0 && items.length === 0) return { problem: CHANGED_MESSAGE };

  // Date de naissance imprécise (année ou mois seulement) : elle tombe un 1er. Le sens du code de précision
  // n'est pas connu : un 1er n'est sûrement complet que si le même code accompagne ailleurs une date complète.
  // La date part telle quelle avec cette indication : c'est OsteoSoft qui décide.
  const exactCodes = new Set(items.filter((item) => item.patient.birthDate && !item.patient.birthDate.endsWith('-01')).map((item) => item.patient.precision));
  for (const { patient } of items) {
    patient.birthDateComplete = !patient.birthDate.endsWith('-01') || (patient.precision !== null && exactCodes.has(patient.precision));
  }
  return {
    from,
    to: periodEnd(from, end, items),
    agendaIds: [...new Set([...ids, ...items.map((item) => item.agendaId)])],
    items,
    unreadable: body.data.length - items.length,
    unreadableIds: body.data.filter((raw, index) => !read[index] && isText(raw?.id, 1000)).map((raw) => raw.id)
  };
}

/**
 * Absences (type « blck ») parmi les plages de l'agenda ; « open » = heures d'ouverture, ignorées. Le titre
 * est la note de l'absence. Relevé du 30/12/2026 : une absence qui se répète porte en plus first_start_date,
 * et start_date est la date de la répétition affichée.
 * partial : une plage n'a pas pu être lue, donc OsteoSoft ne retire rien.
 */
function readEvents({ start, end }, body) {
  if (!Array.isArray(body?.data ?? body) || !start || !end) return { problem: true };
  const from = new Date(`${start.day}T00:00:00`).getTime();
  const to = new Date(`${addDays(end.day, 1)}T00:00:00`).getTime();
  let partial = false;
  const found = [];
  for (const raw of body.data ?? body) {
    if (raw?.type === 'open') continue;
    const readable = raw?.type === 'blck' && ['string', 'number'].includes(typeof raw.id) && String(raw.id) !== '' && Number.isInteger(raw.agenda_id)
      && INSTANT.test(raw.start_date) && INSTANT.test(raw.end_date) && !Number.isNaN(Date.parse(raw.start_date)) && !Number.isNaN(Date.parse(raw.end_date))
      && isOptionalText(raw.title, 5000);
    if (!readable) { partial = true; continue; }
    const starts = new Date(raw.start_date);
    const ends = new Date(raw.end_date);
    if (raw.all_day === true) {
      starts.setHours(0, 0, 0, 0);
      // Fin à minuit : déjà le lendemain, sauf si elle ne dépasse pas le début.
      if (ends <= starts || ends.getHours() + ends.getMinutes() > 0) ends.setHours(24, 0, 0, 0);
    }
    if (ends <= starts) { partial = true; continue; }
    if (ends <= from || starts >= to) {
      // Une répétition hors de la période : Doctolib ne donne alors que la règle, qui n'est pas calculée ici.
      if (raw.recurring === true) partial = true;
      continue;
    }
    found.push({ raw, day: localDay(starts), startsAt: starts.toISOString(), endsAt: ends.toISOString() });
  }
  const repeated = (id) => new Set(found.filter((item) => item.raw.id === id).map((item) => item.startsAt)).size > 1;
  const absences = new Map();
  for (const { raw, day, startsAt, endsAt } of found) {
    // Une répétition garde le même numéro : le jour la distingue.
    const id = raw.recurring === true || repeated(raw.id) ? `event:${raw.id}@${day}` : `event:${raw.id}`;
    absences.set(`${raw.agenda_id} ${id}`, { id, agendaId: String(raw.agenda_id), startsAt, endsAt, note: raw.title || '' });
  }
  return { partial, absences: [...absences.values()] };
}

const currentLocation = () => window.location.pathname + window.location.search;

/** La lecture est-elle celle de la page affichée ? Le jour de l'adresse doit être dans la période lue. */
function isDisplayed({ asked: { start, end, view }, location }) {
  const [, date, pageView] = AGENDA_PAGE.exec(window.location.pathname) ?? [];
  const day = date === 'today' ? localDay(new Date()) : DAY.test(date) ? date : null;
  if (!pageView || (day && start && end && (day < start.day || day > end.day))) return false;
  // Date de l'adresse illisible : seule l'adresse exacte de la lecture compte.
  return location === currentLocation() || (day !== null && view === pageView);
}

function forgetOldReads() {
  for (const kept of [reads, eventReads]) {
    for (const [key, read] of kept) if (Date.now() - read.at > AGENDA_MAX_AGE_MS) kept.delete(key);
  }
}

/** Absences de la même période, pour tous ces agendas ; {} si l'une des lectures manque : rien n'est alors touché. */
function currentAbsences(parts) {
  const { period } = parts[0].asked;
  const wanted = new Set(parts.flatMap((read) => read.asked.ids));
  const events = [...eventReads.values()].filter((read) => read.asked.period === period && read.asked.ids.some((id) => wanted.has(id)));
  if (events.some((read) => read.pending)) return { problem: LOADING_MESSAGE };
  const covered = new Set(events.filter((read) => !read.problem).flatMap((read) => read.asked.ids));
  if ([...wanted].some((id) => !covered.has(id))) return {};
  return {
    absences: events.filter((read) => !read.problem).sort((a, b) => a.asked.ids.join().localeCompare(b.asked.ids.join()))
      .flatMap((read) => read.absences).filter((absence) => wanted.has(absence.agendaId)),
    absencesPartial: events.some((read) => read.partial)
  };
}

/** L'agenda affiché, réuni s'il a été lu en plusieurs appels (un par agenda) ; { problem } ou null sinon. */
function currentAgenda() {
  forgetOldReads();
  const pageView = AGENDA_PAGE.exec(window.location.pathname)?.[2];
  const isPageView = (read) => Number(read.asked.view === pageView);
  // La vue de l'adresse d'abord, puis la période demandée en dernier.
  const displayed = [...reads.values()].filter(isDisplayed).sort((a, b) => isPageView(b) - isPageView(a) || b.id - a.id);
  // Toujours dans le même ordre, pour comparer deux lectures.
  const parts = displayed.filter((read) => read.asked.period === displayed[0].asked.period)
    .sort((a, b) => a.asked.ids.join().localeCompare(b.asked.ids.join()));
  if (parts.length === 0) return null;
  if (parts.some((read) => read.pending)) return { problem: LOADING_MESSAGE };
  const failed = parts.find((read) => read.problem);
  if (failed) return { problem: failed.problem };
  const absences = currentAbsences(parts);
  if (absences.problem) return absences;
  return {
    from: parts[0].from,
    to: parts.map((read) => read.to).sort().at(-1),
    agendaIds: [...new Set(parts.flatMap((read) => read.agendaIds))],
    items: parts.flatMap((read) => read.items),
    unreadable: parts.reduce((total, read) => total + read.unreadable, 0),
    unreadableIds: parts.flatMap((read) => read.unreadableIds),
    ...absences
  };
}

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== window.location.origin || event.data?.source !== 'osteosoft-doctolib') return;
  const { kind, data } = event.data;
  if (kind !== 'agenda-start' && kind !== 'agenda') return;
  const isEvents = data.content === 'events';
  const kept = isEvents ? eventReads : reads;
  const asked = readQuery(data.query);
  const key = `${asked.ids.join()} ${asked.period}`;
  if (kind === 'agenda-start') {
    // Relecture demandée : les lectures précédentes de ces agendas, pour cette période, ne valent plus.
    for (const [other, read] of kept) {
      if (read.asked.period === asked.period && read.asked.ids.some((id) => asked.ids.includes(id))) kept.delete(other);
    }
    kept.set(key, { id: data.id, at: Date.now(), asked, location: data.startLocation, pending: true });
  } else if (!(kept.get(key)?.id > data.id)) {
    // Accepté même si le début de l'appel n'a pas été entendu (tout premier appel de la page).
    // L'adresse ne désigne la lecture que si elle n'a pas changé pendant l'appel.
    const location = data.location === data.startLocation ? data.location : null;
    kept.set(key, { id: data.id, at: Date.now(), asked, location, ...(isEvents ? readEvents : readAgenda)(asked, data.body) });
  }
});

// --- Bouton et fenêtre ---

const agendaHost = document.createElement('div');
agendaHost.id = 'osteosoft-doctolib-agenda';
agendaHost.style.cssText = 'position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; display: none;'
  + 'font: 500 15px/1.4 system-ui, sans-serif; letter-spacing: normal; text-transform: none;';
const agendaShadow = agendaHost.attachShadow({ mode: 'closed' });
const agendaStyle = document.createElement('style');
agendaStyle.textContent = `${style.textContent}
.osd-dialog { width: min(560px, calc(100vw - 24px)); max-height: calc(100vh - 24px); overflow: auto; margin: auto; padding: 20px;
  border: 1px solid #b8c6d8; border-radius: 12px; background: #fff; color: #1d2a3a; }
.osd-dialog::backdrop { background: rgba(20,48,79,.45); }
.osd-dialog h2 { margin: 0 0 12px; font-size: 18px; font-weight: 700; }
.osd-dialog h3 { margin: 16px 0 4px; font-weight: 700; }
.osd-dialog p { margin: 0 0 10px; }
.osd-dialog ul { margin: 6px 0 12px; padding-left: 20px; }
.osd-dialog li { margin-bottom: 6px; }
.osd-dialog summary { cursor: pointer; padding: 6px 0; color: #2b5290; font-weight: 700; }
.osd-dialog select { width: 100%; min-height: 44px; margin: 6px 0 12px; padding: 8px; border: 1px solid #6b7c92; border-radius: 8px; background: #fff; color: inherit; }
.osd-warn { padding: 10px 12px; border-radius: 8px; background: #fff3d6; }
.osd-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; margin-top: 16px; }
.osd-btn { min-height: 44px; padding: 9px 16px; border: 1px solid #b8c6d8; border-radius: 8px; background: #fff; color: #14304f; font-weight: 700; cursor: pointer; }
.osd-primary { border-color: #3a68a8; background: #3a68a8; color: #fff; }
.osd-btn[disabled] { cursor: progress; opacity: .6; }
.osd-dialog a { color: #2b5290; font-weight: 700; }
.osd-btn:focus-visible, .osd-dialog a:focus-visible, .osd-dialog summary:focus-visible, .osd-dialog select:focus-visible { outline: 3px solid #14304f; outline-offset: 2px; }
.osd-dialog h2:focus { outline: none; }
`;

/** Bouton qui n'accepte que les clics réels : un script de la page ne peut rien lancer. */
function button(label, className, run) {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', (event) => { if (event.isTrusted) run(); });
  return node;
}

const openButton = button('Mettre à jour OsteoSoft', 'osd-toggle', () => void start());
const openLogo = el('span', 'osd-logo', '');
openLogo.appendChild(lotusIcon());
openButton.prepend(openLogo);
openButton.setAttribute('aria-haspopup', 'dialog');

const dialog = el('dialog', 'osd-dialog', '');
dialog.setAttribute('aria-labelledby', 'osd-title');
// Les raccourcis clavier de Doctolib ne doivent pas réagir à ce qui est tapé ici.
dialog.addEventListener('keydown', (event) => event.stopPropagation());
dialog.addEventListener('close', () => { dialogRun += 1; openButton.focus(); });
agendaShadow.append(agendaStyle, openButton, dialog);

/** Change à chaque ouverture, étape ou fermeture : une réponse tardive ne s'affiche pas ailleurs. */
let dialogRun = 0;

function show(title, nodes, actions = []) {
  const heading = el('h2', '', title);
  heading.id = 'osd-title';
  heading.tabIndex = -1;
  const bar = el('div', 'osd-actions', '');
  bar.append(...actions, button('Fermer', 'osd-btn', () => dialog.close()));
  dialog.replaceChildren(heading, ...nodes, bar);
  if (!dialog.open) dialog.showModal();
  // Le lecteur d'écran lit le nouveau titre à chaque étape.
  heading.focus();
}

const paragraph = (text, className = '') => el('p', className, text);
const plural = (count, one, many) => `${count} ${count > 1 ? many : one}`;
const formatDay = (day, options = { day: 'numeric', month: 'long' }) => new Intl.DateTimeFormat('fr-FR', { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`)).replace(/^1 /, '1er ');
// À l'heure de l'ordinateur.
const formatInstant = (iso) => new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

function periodLabel({ from, to }) {
  const length = daysBetween(from, to);
  if (length === 1) return `Journée du ${formatDay(from)}`;
  if (length >= 5 && length <= 7) return `Semaine du ${formatDay(from)}`;
  return `Du ${formatDay(from)} au ${formatDay(addDays(to, -1))}`;
}

const hasChanges = ({ counts, absences }) => ['create', 'move', 'cancel', 'absent', 'done', 'link'].some((kind) => counts[kind] > 0)
  || Boolean(absences && ['create', 'update', 'remove'].some((kind) => absences.counts[kind] > 0));

function sentence(counts, done) {
  const parts = [
    counts.create && plural(counts.create, done ? 'créé' : 'à créer', done ? 'créés' : 'à créer')
      + (counts.newPatients ? `, dont ${plural(counts.newPatients, 'nouveau patient', 'nouveaux patients')}` : ''),
    counts.move && plural(counts.move, 'déplacé', 'déplacés'),
    counts.cancel && plural(counts.cancel, 'annulé', 'annulés'),
    counts.absent && plural(counts.absent, 'absent', 'absents'),
    counts.done && plural(counts.done, 'terminé', 'terminés'),
    counts.link && plural(counts.link, done ? 'relié' : 'à relier', done ? 'reliés' : 'à relier') + ' (déjà dans OsteoSoft)',
    counts.same && `${counts.same} déjà à jour`,
    counts.check && `${counts.check} à vérifier`,
    counts.skipped && plural(counts.skipped, 'laissé de côté', 'laissés de côté')
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : 'aucun rendez-vous';
}

const KIND_LABELS = {
  create: 'à créer', move: 'déplacé', cancel: 'annulé', absent: 'absent', done: 'terminé',
  link: 'déjà dans OsteoSoft, à relier', same: 'déjà à jour', check: 'à vérifier', skipped: 'laissé de côté'
};

function entryLine(entry, read, done) {
  const { startsAt, patient } = read.items[entry.index];
  const label = done && entry.kind === 'create' ? 'créé' : done && entry.kind === 'link' ? 'relié' : KIND_LABELS[entry.kind];
  return el('li', '', `${formatInstant(startsAt)}, ${patient.last_name} ${patient.first_name} : ${label}`
    + (entry.newPatient ? ' (nouveau patient)' : '')
    + (entry.previousStartsAt ? ` (avant : ${formatInstant(entry.previousStartsAt)})` : '')
    + (entry.overlap ? '. Attention, chevauche un autre rendez-vous' : '')
    + (entry.reason ? `. ${entry.reason}` : ''));
}

function absenceSentence(counts, done) {
  return [
    counts.create && plural(counts.create, done ? 'créée' : 'à créer', done ? 'créées' : 'à créer'),
    counts.update && plural(counts.update, done ? 'mise à jour' : 'à mettre à jour', done ? 'mises à jour' : 'à mettre à jour'),
    counts.remove && plural(counts.remove, done ? 'retirée' : 'à retirer', done ? 'retirées' : 'à retirer'),
    counts.same && `${counts.same} déjà à jour`,
    counts.check && `${counts.check} à vérifier`,
    counts.skipped && plural(counts.skipped, 'laissée de côté', 'laissées de côté')
  ].filter(Boolean).join(', ');
}

const ABSENCE_LABELS = { create: 'à créer', update: 'à mettre à jour', same: 'déjà à jour', check: 'à vérifier', skipped: 'laissée de côté' };
const ABSENCE_DONE_LABELS = { ...ABSENCE_LABELS, create: 'créée', update: 'mise à jour' };
const absenceSpan = ({ startsAt, endsAt }) => `Absence du ${formatInstant(startsAt)} au ${formatInstant(endsAt)}`;

/** Absences : { check, others }, lignes à vérifier et lignes du détail. */
function absenceLines({ entries, removed }, read, done) {
  const line = (entry) => el('li', '', `${absenceSpan(read.absences[entry.index])} : ${(done ? ABSENCE_DONE_LABELS : ABSENCE_LABELS)[entry.kind]}${entry.reason ? `. ${entry.reason}` : ''}`);
  return {
    check: [
      ...entries.filter((entry) => entry.kind === 'check').map(line),
      ...removed.filter((absence) => absence.reason).map((absence) => el('li', '', `${absenceSpan(absence)}, plus dans Doctolib. ${absence.reason}`)),
      ...[...new Set(entries.flatMap((entry) => entry.conflicts))].sort().map((at) => el('li', '', `${formatInstant(at)}, rendez-vous pendant une absence : il est gardé.`))
    ],
    others: [
      ...entries.filter((entry) => entry.kind !== 'check').map(line),
      ...removed.filter((absence) => !absence.reason).map((absence) => el('li', '', `${absenceSpan(absence)} : ${done ? 'retirée' : 'à retirer'}, plus dans Doctolib`))
    ]
  };
}

const list = (lines) => { const node = el('ul', '', ''); node.append(...lines); return node; };

/** Corps commun au résumé et au résultat. */
function report(res, read, done) {
  const absences = res.absences ? absenceLines(res.absences, read, done) : { check: [], others: [] };
  const toCheck = [
    ...res.entries.filter((entry) => entry.kind === 'check').map((entry) => entryLine(entry, read, done)),
    ...res.missing.map(({ startsAt, reason }) => el('li', '', `${formatInstant(startsAt)}, rendez-vous OsteoSoft. ${reason}`)),
    ...absences.check
  ];
  const others = [...res.entries.filter((entry) => entry.kind !== 'check').map((entry) => entryLine(entry, read, done)), ...absences.others];
  const nodes = [paragraph(`${periodLabel(read)} : ${sentence(res.counts, done)}.`), paragraph(`Agenda OsteoSoft : ${res.calendars.join(', ')}.`)];
  const absenceText = res.absences ? absenceSentence(res.absences.counts, done) : '';
  if (absenceText) nodes.splice(1, 0, paragraph(`Absences : ${absenceText}.`));
  if (res.counts.overlap) nodes.push(paragraph(`${plural(res.counts.overlap, 'rendez-vous en chevauche', 'rendez-vous en chevauchent')} un autre : Doctolib fait foi, voyez le détail.`, 'osd-warn'));
  if (res.unlinked) nodes.push(paragraph(`${plural(res.unlinked, 'agenda Doctolib affiché n\'est pas relié : il est ignoré', 'agendas Doctolib affichés ne sont pas reliés : ils sont ignorés')}. Pour le relier, affichez-le seul et rechargez la page.`, 'osd-warn'));
  if (!read.absences) nodes.push(paragraph('Les absences n\'ont pas été lues : celles d\'OsteoSoft restent telles quelles. Rechargez la page Doctolib pour les reprendre.', 'osd-warn'));
  else if (!res.absences) nodes.push(paragraph('Les absences ne sont pas reprises : mettez OsteoSoft à jour.', 'osd-warn'));
  else if (read.absencesPartial) nodes.push(paragraph('Une partie des absences n\'a pas pu être lue : aucune absence n\'est retirée d\'OsteoSoft.', 'osd-warn'));
  if (read.unreadable) nodes.push(paragraph(`${plural(read.unreadable, 'élément de l\'agenda Doctolib n\'a pas pu être lu : il est laissé', 'éléments de l\'agenda Doctolib n\'ont pas pu être lus : ils sont laissés')} de côté.`, 'osd-warn'));
  if (toCheck.length > 0) nodes.push(el('h3', '', 'À vérifier'), list(toCheck));
  if (others.length > 0) {
    const details = el('details', '', '');
    details.append(el('summary', '', 'Voir le détail'), list(others));
    nodes.push(details);
  }
  return nodes;
}

function agendaLink(url) {
  const link = el('a', '', 'Ouvrir l\'agenda OsteoSoft');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener';
  link.addEventListener('click', (event) => {
    event.preventDefault();
    if (event.isTrusted) void send('open', { url }).then((res) => { if (!res?.ok) window.open(url, '_blank', 'noopener'); });
  });
  const line = paragraph('');
  line.appendChild(link);
  return line;
}

/** Demande au service worker, sans afficher une réponse arrivée après une fermeture. */
async function ask(type, payload, waiting) {
  dialogRun += 1;
  const current = dialogRun;
  show(waiting, [paragraph('Un instant…')]);
  const res = await send(type, payload).catch(() => null);
  if (current !== dialogRun) return null;
  if (res?.needsConsent) {
    show('Votre accord est nécessaire', [paragraph(res.error)], [button('Ouvrir les réglages', 'osd-btn osd-primary', () => void send('openOptions'))]);
    return null;
  }
  if (!res || res.error) {
    show('Mise à jour impossible', [paragraph(res?.error || 'L\'extension ne répond pas. Rechargez la page Doctolib.')]);
    return null;
  }
  return res;
}

async function start(notice) {
  const read = currentAgenda();
  if (!read || read.problem) {
    show('Mise à jour impossible', [paragraph(read ? read.problem : RELOAD_MESSAGE)]);
    return;
  }
  const res = await ask('agenda', { agenda: read }, 'Comparaison avec OsteoSoft…');
  if (res) showStep(res, read, notice);
}

function showStep(res, read, notice = res.notice) {
  if (res.step === 'one-agenda') {
    show('Choisir l\'agenda', [paragraph('Aucun des agendas affichés n\'est relié à OsteoSoft. Affichez un seul agenda Doctolib, le vôtre, rechargez la page, puis cliquez à nouveau.')]);
  } else if (res.step === 'choose') {
    showChoice(res);
  } else if (res.step === 'done') {
    show('OsteoSoft est à jour', [...report(res, read, true), agendaLink(res.agendaUrl)]);
  } else {
    const warning = notice ? [paragraph(notice, 'osd-warn')] : [];
    if (!hasChanges(res)) {
      show('Rien à mettre à jour', [...warning, ...report(res, read, false), agendaLink(res.agendaUrl)]);
    } else {
      show('Mettre à jour OsteoSoft', [...warning, ...report(res, read, false), paragraph('Rien n\'est encore écrit.')],
        [button('Confirmer', 'osd-btn osd-primary', () => void confirm(res, read))]);
    }
  }
}

async function confirm(res, read) {
  // L'agenda a pu être relu ou changer pendant la lecture du résumé.
  const now = currentAgenda();
  if (!now || now.problem) {
    show('Mise à jour impossible', [paragraph(now ? now.problem : RELOAD_MESSAGE)]);
    return;
  }
  if (JSON.stringify(now) !== JSON.stringify(read)) {
    await start('L\'agenda Doctolib a changé. Rien n\'a été écrit : vérifiez le nouveau résumé, puis confirmez.');
    return;
  }
  const newPatients = res.entries.filter((entry) => entry.newPatient).map((entry) => entry.index);
  const applied = await ask('agenda', { agenda: read, planId: res.planId, newPatients }, 'Mise à jour en cours…');
  if (applied) showStep(applied, read);
}

function showChoice({ agendaId, calendars, taken }) {
  const free = calendars.filter((calendar) => !taken.includes(calendar.id));
  if (free.length === 0) {
    show('Choisir l\'agenda', [paragraph('Aucun agenda OsteoSoft n\'est disponible : votre compte n\'en voit aucun, ou ils sont tous déjà reliés (voir les réglages de l\'extension).')]);
    return;
  }
  const label = el('label', '', `Quel agenda OsteoSoft correspond à l'agenda Doctolib affiché (n° ${agendaId}) ?`);
  const select = el('select', '', '');
  select.append(new Option('Choisir…', ''), ...free.map((calendar) => new Option(`${calendar.name} (${calendar.officeName})`, String(calendar.id))));
  label.appendChild(select);
  show('Choisir l\'agenda', [
    label,
    paragraph('Ce choix est gardé dans les réglages de l\'extension. Choisissez votre agenda, pas celui d\'un collègue.')
  ], [button('Continuer', 'osd-btn osd-primary', async () => {
    const chosen = free.find((calendar) => String(calendar.id) === select.value);
    if (!chosen) { select.focus(); return; }
    if (await ask('linkAgenda', { agendaId, calendarId: chosen.id, label: `${chosen.name} (${chosen.officeName})` }, 'Enregistrement du choix…')) await start();
  })]);
  select.focus();
}

// --- Place du bouton : jamais sur une commande de Doctolib. ---

const COMMANDS = 'button, a[href], input, select, textarea, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="combobox"]';

function coveredCommands(left, top, width, height) {
  const found = new Set();
  // Points espacés de moins que la plus petite cible tactile habituelle.
  for (let x = left; x <= left + width; x += Math.min(width, 16)) {
    for (let y = top; y <= top + height; y += Math.min(height, 12)) {
      for (const node of document.elementsFromPoint(x, y)) {
        const command = node === agendaHost || node === host ? null : node.closest(COMMANDS);
        if (command) found.add(command);
      }
    }
  }
  return found.size;
}

function placeAgendaButton() {
  const { width, height, left, top } = openButton.getBoundingClientRect();
  if (!width || coveredCommands(left, top, width, height) === 0) return;
  const lefts = [window.innerWidth - width - 16, 16, (window.innerWidth - width) / 2].map((x) => Math.max(0, x));
  let best = null;
  for (let bottom = 16; bottom + height < window.innerHeight && best?.covered !== 0; bottom += 24) {
    for (const x of lefts) {
      const covered = coveredCommands(x, window.innerHeight - bottom - height, width, height);
      if (!best || covered < best.covered) best = { covered, x, bottom };
      if (covered === 0) break;
    }
  }
  if (!best) return;
  agendaHost.style.right = `${window.innerWidth - best.x - width}px`;
  agendaHost.style.bottom = `${best.bottom}px`;
}

whenPageReady(() => {
  document.documentElement.appendChild(agendaHost);
  // shortcut: suivi par minuterie, comme place() dans content.js (navigation sans événement fiable).
  const tick = () => {
    forgetOldReads();
    const visible = AGENDA_PAGE.test(window.location.pathname);
    agendaHost.style.display = visible ? 'block' : 'none';
    if (!visible && dialog.open) dialog.close();
    if (visible && !dialog.open) placeAgendaButton();
  };
  tick();
  setInterval(tick, 500);
});
