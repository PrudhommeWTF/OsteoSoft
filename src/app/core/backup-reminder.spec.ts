import { backupReminder } from './backup-reminder';

describe('rappel de sauvegarde', () => {
  const now = Date.parse('2027-03-31T10:00:00Z');
  const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();

  it('suit la fréquence réglée', () => {
    for (const [frequency, days] of [['Toutes les semaines', 7], ['Tous les mois', 30], ['Tous les 3 mois', 90]] as const) {
      expect(backupReminder(daysAgo(days - 1), frequency, now)).toBe('');
      expect(backupReminder(daysAgo(days), frequency, now)).toContain(`${days} jours`);
    }
  });

  it('prévient tant qu’aucune sauvegarde n’a été faite', () => {
    expect(backupReminder(null, 'Tous les 3 mois', now)).toContain('aucune sauvegarde chiffrée');
  });
});
