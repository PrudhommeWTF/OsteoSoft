// Import WebOsteo : taille de l'envoi, contrôlée avant de lire et d'envoyer les fichiers.

/** Limite du serveur quand il ne l'annonce pas (API_LARGE_BODY_LIMIT par défaut). */
const DEFAULT_LIMIT_BYTES = 200 * 1024 * 1024;
/** Ce que l'envoi contient en plus des deux fichiers (noms, cabinet, choix). */
const ENVELOPE_BYTES = 4096;

const MB = 1024 * 1024;
const megabytes = (bytes: number, round: (value: number) => number): string =>
  `${(round((bytes / MB) * 10) / 10).toLocaleString('fr-FR', { maximumFractionDigits: 1 })}\u00a0Mo`;

export type WebosteoUploadFile = { name: string; size: number };

/** Message si les fichiers ne tiennent pas dans un seul envoi, sinon chaîne vide. */
export function webosteoUploadSizeError(
  { backup, listing }: { backup?: WebosteoUploadFile | null; listing?: WebosteoUploadFile | null },
  limitBytes: number | null | undefined
): string {
  const limit = limitBytes || DEFAULT_LIMIT_BYTES;
  // Les fichiers partent encodés en base64 : 4 octets pour 3.
  const fits = (...files: WebosteoUploadFile[]) => files.reduce((sum, file) => sum + 4 * Math.ceil(file.size / 3), ENVELOPE_BYTES) <= limit;
  const usable = megabytes(((limit - ENVELOPE_BYTES) * 3) / 4, Math.floor);

  for (const file of [backup, listing]) {
    if (file && !fits(file)) {
      return `Le fichier « ${file.name} » est trop volumineux : ${megabytes(file.size, Math.round)}, pour une limite d'environ ${usable} par envoi. `
        + 'Demandez à la personne qui gère votre installation d\'OsteoSoft de relever cette limite.';
    }
  }
  if (!backup || !listing || fits(backup, listing)) return '';
  const listingLabel = listing.name.toLowerCase().endsWith('.xlsx') ? 'liste patients' : 'base déchiffrée';
  return `Les deux fichiers sont trop volumineux pour un seul envoi : sauvegarde ${megabytes(backup.size, Math.round)} et ${listingLabel} ${megabytes(listing.size, Math.round)}, `
    + `soit ${megabytes(backup.size + listing.size, Math.round)}, pour une limite d'environ ${usable}. `
    + 'Importez d\'abord la sauvegarde seule. Ensuite, dans Paramètres, « Données », « Depuis WebOsteo », importez la base déchiffrée seule, à la place de la sauvegarde, en choisissant « Compléter ».';
}
