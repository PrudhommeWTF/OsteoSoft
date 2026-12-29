/** Jour local AAAA-MM-JJ, tel que l'attend le serveur (toISOString donnerait le jour UTC). */
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
