// Présence à un rendez-vous patient : venu, venu en retard, absent, absent excusé.
//
// Le statut reste « Termine » ou « Absent » (d'autres requêtes les comparent) ; la précision est à part,
// dans appointments.attendance_detail : 'late' ne vaut qu'avec « Termine », 'excused' qu'avec « Absent ».

/** @typedef {'present' | 'late' | 'absent' | 'excused'} Attendance */
/** @type {Record<Attendance, { label: string, status: string, detail: string | null }>} */
const TARGETS = {
  present: { label: 'Venu', status: 'Termine', detail: null },
  late: { label: 'Venu en retard', status: 'Termine', detail: 'late' },
  absent: { label: 'Absent', status: 'Absent', detail: null },
  excused: { label: 'Absent excusé', status: 'Absent', detail: 'excused' }
};

/**
 * Noté absent, puis reçu : la consultation l'emporte (liée, ou du même patient le même jour, comme dans l'agenda),
 * le rendez-vous se lit « Termine », sans excuse. Calculé à la lecture, sans rien réécrire : les absences déjà
 * enregistrées, importées ou restaurées sont couvertes, et l'absence revient si la consultation est supprimée.
 * @param {string} a alias de la table appointments dans la requête
 */
const seenAfterAll = (a) => `${a}.status = 'Absent' AND EXISTS (
  SELECT 1 FROM consultations seen
  WHERE seen.id = ${a}.consultation_id OR (seen.patient_id = ${a}.patient_id AND date(seen.started_at) = date(${a}.starts_at)))`;
/** Statut à lire et à compter. @param {string} a alias de la table appointments */
export const statusSql = (a) => `CASE WHEN ${seenAfterAll(a)} THEN 'Termine' ELSE ${a}.status END`;
/** Précision qui va avec statusSql. @param {string} a alias de la table appointments */
export const attendanceDetailSql = (a) => `CASE WHEN ${seenAfterAll(a)} THEN NULL ELSE ${a}.attendance_detail END`;

export const ATTENDANCES = /** @type {[Attendance, ...Attendance[]]} */ (Object.keys(TARGETS));

/**
 * Ce que devient un rendez-vous quand on note, corrige ou retire (null) une présence.
 * @param {{ starts_at: string, status: string, is_private: number }} appointment
 * @param {boolean} hasConsultation consultation liée, ou du même patient le même jour (règle de l'agenda)
 * @param {Attendance | null} attendance @param {Date} now
 * @returns {{ refusal: { status: number, message: string } } | { refusal?: undefined, label: string, status: string, detail: string | null }}
 */
export function planAttendance(appointment, hasConsultation, attendance, now) {
  const refuse = (/** @type {number} */ status, /** @type {string} */ message) => ({ refusal: { status, message } });
  if (Number(appointment.is_private) === 1) return refuse(400, 'Un créneau personnel n\'a pas de présence.');
  if (['Annule', 'Annulé'].includes(appointment.status)) return refuse(409, 'Ce rendez-vous est annulé : la présence ne se note pas.');
  if (attendance === null) {
    const noted = ['Termine', 'Absent'].includes(appointment.status);
    return { label: 'effacée', status: hasConsultation ? 'Termine' : noted ? 'A confirmer' : appointment.status, detail: null };
  }
  // Jour du cabinet : le serveur tourne dans son fuseau (time-zone.mjs).
  if (!(new Date(appointment.starts_at).setHours(0, 0, 0, 0) <= now.getTime())) {
    return refuse(400, 'La présence se note à partir du jour du rendez-vous.');
  }
  const target = TARGETS[attendance];
  if (hasConsultation && target.status === 'Absent') {
    return refuse(409, 'Ce patient a une consultation ce jour-là : le rendez-vous est terminé et ne peut pas être noté absent.');
  }
  return target;
}

/**
 * D'où vient chaque annulation, lu dans le journal d'audit : rien à enregistrer de plus, et les annulations
 * passées sont couvertes. Reste inconnue une annulation reprise de WebOsteo, sortie de la durée du journal, ou
 * faite pour toute une série avant que le journal en garde la liste (ids).
 * @param {Array<{ entity_id: string, metadata: string | null, author: string | null }>} logs du plus ancien au plus récent
 * @returns {Map<number, { source: 'doctolib' | 'osteosoft', author: string | null }>}
 */
export function cancellationOrigins(logs) {
  const origins = new Map();
  for (const { entity_id: entityId, metadata, author } of logs) {
    /** @type {any} */
    let details = null;
    try { details = JSON.parse(metadata ?? ''); } catch { /* ligne sans détail lisible */ }
    if (details?.source === 'agenda-serie-annulation') {
      for (const id of details.ids ?? []) origins.set(Number(id), { source: 'osteosoft', author });
    } else if (details?.newStatus === 'Annule' && details.previousStatus !== 'Annule') {
      // Doctolib ne dit pas qui a annulé : la personne du journal a seulement lancé la mise à jour.
      const fromDoctolib = details.source === 'doctolib';
      origins.set(Number(entityId), { source: fromDoctolib ? 'doctolib' : 'osteosoft', author: fromDoctolib ? null : author });
    }
  }
  return origins;
}

/**
 * Absences, retards et annulations d'un patient, du plus récent au plus ancien.
 * @param {Array<{ id: number, starts_at: string, status: string, attendance_detail: string | null }>} rows
 * @param {ReturnType<typeof cancellationOrigins>} origins
 */
export function summarizeAttendance(rows, origins) {
  const newestFirst = [...rows].sort((a, b) => new Date(b.starts_at).getTime() - new Date(a.starts_at).getTime());
  const dates = (/** @type {(row: any) => boolean} */ keep) => newestFirst.filter(keep).map((row) => row.starts_at);
  return {
    absent: dates((row) => row.status === 'Absent' && row.attendance_detail !== 'excused'),
    excused: dates((row) => row.status === 'Absent' && row.attendance_detail === 'excused'),
    late: dates((row) => row.status === 'Termine' && row.attendance_detail === 'late'),
    cancelled: newestFirst.filter((row) => ['Annule', 'Annulé'].includes(row.status))
      .map((row) => ({ startsAt: row.starts_at, source: null, author: null, ...origins.get(Number(row.id)) }))
  };
}
