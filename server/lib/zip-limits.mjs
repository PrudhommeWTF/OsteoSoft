/**
 * Garde-fous contre les archives piégées (« bombes zip ») : une petite archive qui se décompresse en
 * centaines de méga-octets. Deux contrôles :
 *  - avant d'extraire, les tailles décompressées annoncées par le répertoire central sont additionnées ;
 *  - pendant l'extraction, les octets réellement produits sont recomptés : un en-tête qui ment
 *    n'y échappe pas, l'extraction s'arrête dès que le plafond est dépassé.
 */

const MIB = 1024 * 1024;

/** Plafond de l'ensemble décompressé d'une archive importée (WebOsteo, Excel, sauvegarde). */
export const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 500 * MIB;

/** Archive refusée parce qu'elle dépasse un plafond ; `statusCode` est le code HTTP à renvoyer. */
export class ArchiveTooLargeError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.statusCode = 413;
  }
}

const toMiB = (/** @type {number} */ bytes) => Math.ceil(bytes / MIB);

/**
 * Tailles décompressées annoncées par le répertoire central d'un zip, sans rien décompresser.
 * Renvoie null si le fichier n'est pas un zip lisible (le lecteur appelé ensuite le refusera).
 * Une taille au format ZIP64 (0xFFFFFFFF) est comptée comme infinie : jamais légitime ici.
 * @param {Buffer} buffer
 * @returns {Array<{ name: string, size: number }> | null}
 */
export function declaredZipEntries(buffer) {
  const minEocd = 22;
  if (!Buffer.isBuffer(buffer) || buffer.length < minEocd) return null;
  // L'enregistrement de fin est dans les derniers 64 Kio + 22 octets (commentaire de fin compris).
  const start = Math.max(0, buffer.length - (0xffff + minEocd));
  let eocd = -1;
  for (let i = buffer.length - minEocd; i >= start; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) return null;
    const rawSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    entries.push({ name, size: rawSize === 0xffffffff ? Number.POSITIVE_INFINITY : rawSize });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/**
 * Refuse, avant toute extraction, une archive dont les tailles annoncées dépassent les plafonds.
 * @param {Buffer} buffer
 * @param {{ label: string, maxTotal?: number, maxEntry?: number, entryFilter?: (name: string) => boolean }} options
 *   label : nom du fichier pour le message (« Archive WebOsteo ») ;
 *   maxEntry et entryFilter : plafond par fichier, appliqué aux seuls fichiers retenus par le filtre.
 */
export function assertDeclaredZipSize(buffer, { label, maxTotal = MAX_ARCHIVE_UNCOMPRESSED_BYTES, maxEntry, entryFilter }) {
  const entries = declaredZipEntries(buffer);
  if (!entries) return;
  let total = 0;
  for (const entry of entries) {
    total += entry.size;
    if (maxEntry !== undefined && (!entryFilter || entryFilter(entry.name)) && entry.size > maxEntry) {
      throw new ArchiveTooLargeError(documentTooLargeMessage(label, entry.name, maxEntry));
    }
  }
  if (total > maxTotal) {
    throw new ArchiveTooLargeError(totalTooLargeMessage(label, maxTotal));
  }
}

function totalTooLargeMessage(/** @type {string} */ label, /** @type {number} */ maxTotal) {
  return `${label} : contenu trop volumineux une fois décompressé (plus de ${toMiB(maxTotal)} Mo au total). Rien n'a été modifié.`;
}

function documentTooLargeMessage(/** @type {string} */ label, /** @type {string} */ name, /** @type {number} */ maxEntry) {
  const shortName = String(name).split('/').pop() || name;
  return `${label} : le document « ${shortName} » est trop volumineux (plus de ${toMiB(maxEntry)} Mo). Rien n'a été modifié.`;
}

/**
 * Compteur partagé par toutes les extractions d'une même archive : le total réellement décompressé.
 * @param {{ label: string, maxTotal?: number }} options
 */
export function createExtractionBudget({ label, maxTotal = MAX_ARCHIVE_UNCOMPRESSED_BYTES }) {
  let used = 0;
  return {
    /** @param {number} bytes */
    take(bytes) {
      used += bytes;
      if (used > maxTotal) throw new ArchiveTooLargeError(totalTooLargeMessage(label, maxTotal));
    }
  };
}

/**
 * Décompresse une entrée JSZip en comptant les octets produits ; s'arrête dès qu'un plafond est dépassé.
 * @param {any} entry entrée JSZip (zip.file(nom))
 * @param {{ budget: ReturnType<typeof createExtractionBudget>, label: string, maxEntry?: number, tooLargeMessage?: string }} options
 * @returns {Promise<Buffer>}
 */
export function extractZipEntryLimited(entry, { budget, label, maxEntry, tooLargeMessage }) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let done = false;
    const helper = entry.internalStream('nodebuffer');
    const fail = (/** @type {unknown} */ error) => {
      if (done) return;
      done = true;
      helper.pause();
      chunks.length = 0;
      reject(error);
    };
    helper
      .on('data', (/** @type {Buffer} */ chunk) => {
        if (done) return;
        size += chunk.length;
        try {
          if (maxEntry !== undefined && size > maxEntry) {
            throw new ArchiveTooLargeError(tooLargeMessage ?? documentTooLargeMessage(label, entry.name, maxEntry));
          }
          budget.take(chunk.length);
        } catch (error) {
          fail(error);
          return;
        }
        chunks.push(chunk);
      })
      .on('error', fail)
      .on('end', () => {
        if (done) return;
        done = true;
        resolve(Buffer.concat(chunks, size));
      })
      .resume();
  });
}

/**
 * Pour un lecteur qui décompresse lui-même (exceljs) : contrôle les tailles annoncées puis
 * décompresse chaque entrée en comptant, sans rien garder, avant de lui passer l'archive.
 * @param {any} JSZip
 * @param {Buffer} buffer
 * @param {{ label: string, maxTotal?: number }} options
 */
export async function assertZipExtractsWithinLimit(JSZip, buffer, { label, maxTotal = MAX_ARCHIVE_UNCOMPRESSED_BYTES }) {
  assertDeclaredZipSize(buffer, { label, maxTotal });
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    return; // pas un zip lisible : le lecteur appelé ensuite le refusera avec son propre message
  }
  const budget = createExtractionBudget({ label, maxTotal });
  for (const entry of Object.values(zip.files)) {
    if (/** @type {any} */ (entry).dir) continue;
    await new Promise((resolve, reject) => {
      let finished = false;
      const helper = /** @type {any} */ (entry).internalStream('nodebuffer');
      helper
        .on('data', (/** @type {Buffer} */ chunk) => {
          if (finished) return;
          try {
            budget.take(chunk.length);
          } catch (error) {
            finished = true;
            helper.pause();
            reject(error);
          }
        })
        .on('error', (/** @type {unknown} */ error) => { if (!finished) { finished = true; reject(error); } })
        .on('end', () => { if (!finished) { finished = true; resolve(undefined); } })
        .resume();
    });
  }
}
