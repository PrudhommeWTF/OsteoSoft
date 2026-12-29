const DAY_MS = 86_400_000;

/** Délai, en jours, de chaque fréquence proposée dans Paramètres > Données > Rappel de sauvegarde. */
const REMINDER_DAYS: Record<string, number> = {
  'Toutes les semaines': 7,
  'Tous les mois': 30,
  'Tous les 3 mois': 90
};

/**
 * Rappel à afficher quand la dernière sauvegarde chiffrée dépasse le délai réglé ; vide sinon.
 * Une fréquence inconnue vaut « Tous les mois », comme côté serveur.
 */
export function backupReminder(lastBackupAt: string | null, frequency: string, now = Date.now()): string {
  const last = lastBackupAt ? Date.parse(lastBackupAt) : NaN;
  if (Number.isNaN(last)) return 'Attention, vous n\'avez encore fait aucune sauvegarde chiffrée.';
  const days = Math.floor((now - last) / DAY_MS);
  return days >= (REMINDER_DAYS[frequency] ?? 30) ? `Attention, cela fait ${days} jours que vous n'avez pas fait de sauvegarde chiffrée.` : '';
}
