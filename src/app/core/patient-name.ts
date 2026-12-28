// Nom et prénom d'un nom complet « NOM Prénom », même règle que splitPatientName (server/lib/patients.mjs)
// quand la fiche n'a pas ses deux parties : les premiers mots en majuscules forment le nom
// (« LEBRUN FAURE Manon », « ROUX - ÉLIE Sandrine »), sinon coupure au premier espace.

const UNDECIPHERED_NAME = '[Non dechiffre]';

export function splitPatientName(fullName: string): { lastName: string; firstName: string } {
  const full = String(fullName ?? '').trim().replace(/\s+/g, ' ');
  if (full.startsWith('[')) {
    // Noms de remplacement de la reprise WebOsteo : « [Non dechiffre] Prénom », « [Patients supprimés…] ».
    return full.startsWith(UNDECIPHERED_NAME)
      ? { lastName: UNDECIPHERED_NAME, firstName: full.slice(UNDECIPHERED_NAME.length).trim() }
      : { lastName: full, firstName: '' };
  }
  const words = full.split(' ');
  const upperWords = words.findIndex((word) => !/^[\p{Lu}'’-]+$/u.test(word) || !/\p{Lu}|-/u.test(word));
  if (upperWords > 1) return { lastName: words.slice(0, upperWords).join(' '), firstName: words.slice(upperWords).join(' ') };
  const space = full.indexOf(' ');
  return space >= 0 ? { lastName: full.slice(0, space), firstName: full.slice(space + 1) } : { lastName: full, firstName: '' };
}

/** Initiales : première lettre du nom (hors tiret) puis du prénom. */
export function patientInitials(fullName: string): string {
  const { lastName, firstName } = splitPatientName(fullName);
  const letter = (value: string) => value.replace(/[^\p{L}]/gu, '').charAt(0);
  return (letter(lastName) + letter(firstName)).toUpperCase() || '?';
}
