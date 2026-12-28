// Fuseau horaire du cabinet : toutes les dates de facturation et de comptabilité (série annuelle
// des numéros de facture, mois du livre des recettes, compteurs du jour et du mois) se comptent à
// l'heure du cabinet, pas en UTC. Sans cela, une facture émise le 1er janvier à 0 h 30 (heure de
// Paris) tombait dans la série et les recettes de l'année précédente.
//
// Le serveur entier prend ce fuseau (process.env.TZ) : les calculs existants en heure locale
// (getFullYear, setHours, new Date(année, mois, jour)) suivent alors l'heure du cabinet, et les
// dates déjà enregistrées (instants UTC) ne changent pas.

export const DEFAULT_OFFICE_TIME_ZONE = 'Europe/Paris';

/**
 * Règle le fuseau du processus d'après OSTEOSOFT_TIME_ZONE (Europe/Paris par défaut).
 * Un nom de fuseau inconnu arrête le démarrage : des factures datées dans le mauvais fuseau
 * seraient pires qu'un serveur arrêté.
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function applyOfficeTimeZone(env = process.env) {
  const timeZone = String(env.OSTEOSOFT_TIME_ZONE ?? '').trim() || DEFAULT_OFFICE_TIME_ZONE;
  try {
    new Intl.DateTimeFormat('fr-FR', { timeZone });
  } catch {
    throw new Error(`OSTEOSOFT_TIME_ZONE invalide : « ${timeZone} ». Exemples : Europe/Paris, Indian/Reunion, America/Martinique.`);
  }
  process.env.TZ = timeZone;
  return timeZone;
}

/**
 * Date du jour (AAAA-MM-JJ) d'un instant, à l'heure du cabinet.
 * @param {string | number | Date} value
 * @returns {string}
 */
export function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
