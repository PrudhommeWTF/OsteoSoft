// Journal d'audit inviolable (RGPD Art. 30).
//
// Chaîne à l'épreuve de l'altération : chaque ligne porte un HMAC sur ses champs
// IMMUABLES (action, entity, entity_id, created_at) plus le hash de la ligne
// précédente. Signé avec la clé serveur : toute altération (édition d'une ligne,
// suppression au milieu de la chaîne) est détectable et infalsifiable sans la clé.
// user_id est volontairement exclu, car effacé légitimement ensuite (anonymisation).
//
// Auteur (actor_name) : nom de la personne au moment de l'action, gardé après la
// suppression ou le renommage de son compte. Il entre dans le hash des lignes
// écrites depuis son ajout, reconnues à leur hash préfixé « v2: ». Les lignes plus
// anciennes (hash sans préfixe) ont reçu leur auteur après coup, par la migration :
// leur hash reste calculé sans lui, et se vérifie donc comme avant. Retirer ou
// ajouter le préfixe change la valeur stockée, que la ligne suivante a enchaînée :
// la rupture se voit.
//
// Détail (metadata) : couvert par les lignes « v3: », en plus de l'auteur. Les lignes
// plus anciennes ne le couvrent pas, car des migrations l'ont réécrit (chiffrement
// rétroactif, titres de séance retirés). Une migration ne doit donc plus modifier le
// metadata d'une ligne « v3: » ; un changement de clé la re-signe (lib/backup-rekey.mjs).
//
// db est typé de façon lâche (any) : better-sqlite3 n'expose pas de types.

import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

/** Contexte de la requête en cours : { integration: 'Doctolib' } pour une action faite par un jeton d'intégration. */
export const auditRequestContext = new AsyncLocalStorage();

const AUDIT_HASH_V2 = 'v2:';
const AUDIT_HASH_V3 = 'v3:';
/** Lignes contrôlées d'une traite (une quinzaine de millisecondes). */
const AUDIT_CHECK_BATCH = 2000;

/**
 * Auteur tel qu'enregistré : l'identifiant, puis le prénom et le nom s'ils sont renseignés.
 * Même règle que AUDIT_ACTOR_FROM_USER_SQL.
 * @param {{ username?: unknown, first_name?: unknown, last_name?: unknown }} user
 */
export function formatAuditActor(user) {
  const fullName = `${user.first_name ?? ''} ${user.last_name ?? ''}`.replace(/^ +| +$/g, '');
  return `${user.username}${fullName ? ` (${fullName})` : ''}`;
}

/** formatAuditActor en SQL, sur une ligne de users aliasée « u ». */
const AUDIT_ACTOR_FROM_USER_SQL = `u.username || CASE WHEN trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) <> ''
  THEN ' (' || trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) || ')' ELSE '' END`;

/**
 * Auteur affiché d'une ligne du journal (alias l = audit_logs, u = users en LEFT JOIN) : le nom
 * enregistré au moment de l'action, suivi de « (compte supprimé) » si le compte n'existe plus ;
 * sans nom enregistré, le compte actuel, sinon NULL (affiché « system »).
 */
export const AUDIT_AUTHOR_SQL = `CASE WHEN l.actor_name IS NOT NULL AND l.actor_name <> ''
  THEN l.actor_name || CASE WHEN u.id IS NULL THEN ' (compte supprimé)' ELSE '' END
  ELSE u.username END AS username`;

/**
 * Renseigne, depuis la table users, l'auteur des lignes qui n'en ont pas : lignes d'avant la
 * colonne (migration) ou d'une sauvegarde d'une version antérieure (restauration). Jamais une
 * ligne « v2: », dont le hash couvre l'auteur. Les lignes sans compte restent « system ».
 * @param {Db} db
 */
export function backfillAuditActorNames(db) {
  return db.prepare(
    `UPDATE audit_logs
     SET actor_name = (SELECT ${AUDIT_ACTOR_FROM_USER_SQL} FROM users u WHERE u.id = audit_logs.user_id)
     WHERE actor_name IS NULL AND user_id IS NOT NULL
       AND (integrity_hash IS NULL OR (integrity_hash NOT LIKE '${AUDIT_HASH_V2}%' AND integrity_hash NOT LIKE '${AUDIT_HASH_V3}%'))`
  ).run().changes;
}

/** @typedef {any} Db */

/**
 * Formate une ligne d'audit pour l'API. Fonction pure.
 * @param {any} row
 */
export function mapAuditLogRow(row) {
  let metadata = null;
  try {
    const parsed = row.metadata ? JSON.parse(row.metadata) : null;
    metadata = parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    metadata = null;
  }
  return {
    id: row.id,
    createdAt: row.created_at,
    username: row.username ?? 'system',
    action: row.action,
    entity: row.entity,
    entityId: row.entity_id ?? null,
    metadata
  };
}

/**
 * Maillon de la chaîne d'intégrité : HMAC de la ligne précédente et des champs immuables.
 * Fonction pure, partagée avec le rechiffrement d'une sauvegarde (lib/backup-rekey.mjs).
 * @param {Buffer} key
 * @param {string} prevHash
 * @param {string} action
 * @param {string} entity
 * @param {string|number|null} entityId
 * @param {string} createdAt
 * @param {string|null} [actorName] auteur ; donné (même null), maillon « v2: » qui le couvre
 * @param {string|null} [metadata] détail en JSON, tel que stocké ; donné (même null), maillon « v3: » qui couvre l'auteur et le détail
 * @returns {string}
 */
export function auditIntegrityHash(key, prevHash, action, entity, entityId, createdAt, actorName, metadata) {
  const fields = [prevHash ?? '', action ?? '', entity ?? '', entityId ?? '', createdAt ?? ''];
  // Avec un auteur (même vide), maillon « v2: » qui le couvre ; sans, maillon d'origine.
  if (actorName !== undefined || metadata !== undefined) fields.push(actorName ?? '');
  if (metadata !== undefined) fields.push(metadata ?? '', AUDIT_HASH_V3);
  const digest = crypto
    .createHmac('sha256', key)
    // Séparateur NUL (comme l'original) : il ne peut pas apparaître dans les
    // champs, ce qui évite toute ambiguïté d'assemblage avant le HMAC.
    .update(fields.join('\0'))
    .digest('hex');
  if (metadata !== undefined) return `${AUDIT_HASH_V3}${digest}`;
  return actorName !== undefined ? `${AUDIT_HASH_V2}${digest}` : digest;
}

/**
 * Maillon attendu d'une ligne stockée, dans le format de son hash (« v2: » : auteur compris, « v3: » : auteur et détail).
 * @param {Buffer} key
 * @param {string} prevHash
 * @param {{ action: string, entity: string, entity_id?: string|number|null, created_at: string, actor_name?: string|null, metadata?: string|null, integrity_hash?: string|null }} row
 */
export function auditRowIntegrityHash(key, prevHash, row) {
  const hash = String(row.integrity_hash ?? '');
  const withMetadata = hash.startsWith(AUDIT_HASH_V3);
  const withActor = withMetadata || hash.startsWith(AUDIT_HASH_V2);
  return auditIntegrityHash(key, prevHash, row.action, row.entity, row.entity_id ?? null, row.created_at,
    withActor ? (row.actor_name ?? '') : undefined, withMetadata ? (row.metadata ?? '') : undefined);
}

/**
 * Crée les primitives du journal d'audit liées à une base et une clé.
 * @param {Db} db
 * @param {() => Buffer} getKey Getter de la clé courante (redéfinissable au runtime).
 */
export function createAuditLog(db, getKey) {
  /**
   * @param {string} prevHash
   * @param {string} action
   * @param {string} entity
   * @param {string|null} entityId
   * @param {string} createdAt
   * @param {string|null} actorName
   * @param {string|null} metadata
   * @returns {string}
   */
  function computeAuditIntegrityHash(prevHash, action, entity, entityId, createdAt, actorName, metadata) {
    return auditIntegrityHash(getKey(), prevHash, action, entity, entityId, createdAt, actorName, metadata);
  }

  /**
   * Écrit une entrée d'audit, chaînée par HMAC à la précédente.
   * @param {number|null} userId
   * @param {string} action
   * @param {string} entity
   * @param {string|number|bigint|null} [entityId]
   * @param {Record<string, unknown>|null} [metadata]
   */
  function writeAuditLog(userId, action, entity, entityId, metadata = null) {
    const createdAt = new Date().toISOString();
    // Une seule forme, en texte, pour le hash et pour la base : un nombre (2) serait haché « 2 » mais
    // enregistré « 2.0 », et la chaîne paraîtrait rompue à la vérification.
    const storedEntityId = entityId == null ? null : String(entityId);
    const prev = db
      .prepare('SELECT integrity_hash FROM audit_logs WHERE integrity_hash IS NOT NULL ORDER BY id DESC LIMIT 1')
      .get();
    // Auteur au moment de l'action : gardé même si le compte est ensuite supprimé ou renommé.
    /** @type {any} */
    const user = userId != null ? db.prepare('SELECT username, first_name, last_name FROM users WHERE id = ?').get(userId) : null;
    const integration = auditRequestContext.getStore()?.integration;
    const actorName = user ? `${formatAuditActor(user)}${integration ? `, via l'intégration ${integration}` : ''}` : null;
    const storedMetadata = metadata ? JSON.stringify(metadata) : null;
    const integrityHash = computeAuditIntegrityHash(prev?.integrity_hash ?? '', action, entity, storedEntityId, createdAt, actorName, storedMetadata);
    db.prepare(
      'INSERT INTO audit_logs (user_id, actor_name, action, entity, entity_id, metadata, created_at, integrity_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(userId ?? null, actorName, action, entity, storedEntityId, storedMetadata, createdAt, integrityHash);
  }

  /**
   * Journalise un évènement de sécurité d'authentification (entrée d'audit SECURITY).
   * @param {any} req Requête Express.
   * @param {string} event
   * @param {Record<string, unknown>} [details]
   */
  function writeAuthSecurityLog(req, event, details = {}) {
    try {
      const route = String(req.originalUrl ?? '').split('?')[0] || null;
      const remoteAddress = String(req.socket?.remoteAddress ?? req.ip ?? '').trim() || null;
      const forwardedFor = String(req.headers?.['x-forwarded-for'] ?? '').trim() || null;
      const userAgent = String(req.headers?.['user-agent'] ?? '').trim() || null;

      writeAuditLog(null, 'SECURITY', 'auth', null, {
        event,
        method: String(req.method ?? '').toUpperCase(),
        route,
        remoteAddress,
        forwardedFor,
        userAgent,
        ...details
      });
    } catch (error) {
      console.warn('Unable to write auth security log:', error instanceof Error ? error.message : error);
    }
  }

  /**
   * Vérifie la chaîne d'intégrité. Chaque ligne est contrôlée contre le hash
   * stocké de la précédente ; une rupture signale une édition ou une suppression.
   * Lue par lots, en rendant la main entre deux : un long journal ne bloque pas le cabinet.
   * @returns {Promise<{ checkedRows: number, brokenLinks: Array<{id: number, createdAt: string, action: string, entity: string}>, intact: boolean }>}
   */
  async function verifyAuditLogChain() {
    const nextRows = db.prepare(
      `SELECT id, action, entity, entity_id, created_at, actor_name, metadata, integrity_hash FROM audit_logs
       WHERE integrity_hash IS NOT NULL AND id > ? ORDER BY id ASC LIMIT ${AUDIT_CHECK_BATCH}`
    );
    /** @type {Array<{id: number, createdAt: string, action: string, entity: string}>} */
    const brokenLinks = [];
    /** @type {string|null} */
    let prevHash = null;
    let checkedRows = 0;
    let lastId = 0;
    for (;;) {
      const rows = nextRows.all(lastId);
      for (const row of rows) {
        if (prevHash !== null && auditRowIntegrityHash(getKey(), prevHash, row) !== row.integrity_hash) {
          brokenLinks.push({ id: Number(row.id), createdAt: row.created_at, action: row.action, entity: row.entity });
        }
        prevHash = row.integrity_hash;
        lastId = Number(row.id);
      }
      checkedRows += rows.length;
      if (rows.length < AUDIT_CHECK_BATCH) return { checkedRows, brokenLinks, intact: brokenLinks.length === 0 };
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  return { writeAuditLog, writeAuthSecurityLog, verifyAuditLogChain };
}
