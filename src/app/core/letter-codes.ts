import { splitPatientName } from './patient-name';

/** Relance proposée tant que le cabinet n'a pas écrit la sienne. */
export const DEFAULT_PAYMENT_REMINDER_LETTER_TITLE = 'Relance de règlement';
export const DEFAULT_PAYMENT_REMINDER_LETTER_CONTENT = `{$CIVILITE},

Suite à la consultation ostéopathique du {$DATECONSULTATION}, il apparaît que la somme de {$MONTANTCONSULTATION} {$DEVISE} n'a pas été réglée à ce jour. Si ceci n'est pas une erreur de ma part, je vous prie de bien vouloir régulariser cette situation par retour de courrier.

Je vous remercie par avance, et vous prie d'agréer mes sincères salutations.`;

/** Codes des lettres types (« {$NOM} »). Paramètres ne propose que ceux de ces deux listes, et chacun a sa valeur ci-dessous. */
export const LETTER_COMMON_CODES = [
  { token: '{$DATE}', description: 'Date du jour' },
  { token: '{$CIVILITE}', description: 'Civilité du patient (Monsieur ou Madame)' },
  { token: '{$NOM}', description: 'Nom du patient' },
  { token: '{$PRENOM}', description: 'Prénom du patient' },
  { token: '{$AGE}', description: 'Âge du patient (42 ans, 5 mois)' },
  { token: '{$DATE_NAISSANCE}', description: 'Date de naissance du patient' },
  { token: '{$DATE_DERNIERE_CONSULTATION}', description: 'Date de la dernière consultation enregistrée' },
  { token: '{$NOMPRATICIEN}', description: 'Nom du praticien connecté' },
  { token: '{$PRENOMPRATICIEN}', description: 'Prénom du praticien connecté' }
] as const;

export const LETTER_CONSULTATION_CODES = [
  { token: '{$DATECONSULTATION}', description: 'Date de la consultation' },
  { token: '{$MOTIFSCONSULTATION}', description: 'Motifs de la consultation' },
  { token: '{$TESTCONSULTATION}', description: 'Tests effectués lors de la consultation' },
  { token: '{$SCHEMADYSFONCTIONNEL}', description: 'Schéma dysfonctionnel de la consultation' },
  { token: '{$TRAITEMENTCONSULTATION}', description: 'Traitement effectué lors de la consultation' },
  { token: '{$REMARQUECONSULTATION}', description: 'Remarques et conseils sur la consultation' },
  { token: '{$MONTANTCONSULTATION}', description: 'Montant facturé pour la consultation' },
  { token: '{$DEVISE}', description: 'Devise de la facture (EUR)' }
] as const;

const ALL_CODES = [...LETTER_COMMON_CODES, ...LETTER_CONSULTATION_CODES];

type CodeName<T> = T extends `{$${infer Name}}` ? Name : never;
/** Une valeur par code proposé : en ajouter un sans sa valeur ne compile pas. */
export type LetterCodeValues = Record<CodeName<(typeof ALL_CODES)[number]['token']>, string>;

export type LetterCodeSource = {
  today: Date;
  patient: { sex: string; lastName: string; firstName: string; fullName: string; birthDate: string } | null;
  practitioner: { lastName: string; firstName: string } | null;
  lastConsultationAt: string | null;
  consultation: {
    startedAt: string; reasons: ReadonlyArray<{ label: string; value?: string | null }>;
    motif: string; tests: string; dysfunction: string; treatments: string; remarks: string;
  };
  invoice: { totalAmount: number; currency: string } | null;
};

function frenchDate(value: Date | string | null): string {
  // « AAAA-MM-JJ » seul est un jour, pas un instant UTC.
  const day = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (day) return `${day[3]}/${day[2]}/${day[1]}`;
  const date = new Date(value ?? '');
  return Number.isNaN(date.getTime())
    ? ''
    : new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
}

/** « 42 ans » ; en mois avant 2 ans, en jours avant 1 mois. */
function ageText(birthDate: string, today: Date): string {
  const [year, month, day] = birthDate.split('-').map(Number);
  const birth = new Date(year, month - 1, day);
  if (Number.isNaN(birth.getTime()) || birth > today) return '';
  const months = (today.getFullYear() - year) * 12 + today.getMonth() + 1 - month - (today.getDate() < day ? 1 : 0);
  if (months >= 24) return `${Math.floor(months / 12)} ans`;
  if (months >= 1) return `${months} mois`;
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - birth.getTime()) / 86_400_000);
  return `${days} jour${days > 1 ? 's' : ''}`;
}

/** « [Non dechiffre] » et autres noms de remplacement ne vont jamais dans un courrier. */
function realName(value: string): string {
  return value.trim().startsWith('[') ? '' : value.trim();
}

/** Destinataire proposé : « NOM Prénom », adresse, « code postal ville ». Une ligne sans information est omise. */
export function patientPostalAddress(
  patient: { lastName: string; firstName: string; fullName: string; address1: string; address2: string; postalCode: string; city: string } | null
): string {
  if (!patient) return '';
  const split = splitPatientName(patient.fullName);
  const join = (...parts: string[]) => parts.map((part) => part.trim()).filter(Boolean).join(' ');
  return [
    join(realName(patient.lastName || split.lastName).toUpperCase(), realName(patient.firstName || split.firstName)),
    patient.address1.trim(),
    patient.address2.trim(),
    join(patient.postalCode, patient.city)
  ].filter(Boolean).join('\n');
}

export function letterCodeValues(source: LetterCodeSource): LetterCodeValues {
  const { patient, consultation, invoice, today } = source;
  const split = splitPatientName(patient?.fullName ?? '');
  const amount = invoice?.totalAmount ?? 0;
  return {
    DATE: frenchDate(today),
    CIVILITE: patient?.sex === 'Homme' ? 'Monsieur' : patient?.sex === 'Femme' ? 'Madame' : '',
    NOM: realName(patient?.lastName || split.lastName),
    PRENOM: realName(patient?.firstName || split.firstName),
    AGE: ageText(patient?.birthDate ?? '', today),
    DATE_NAISSANCE: frenchDate(patient?.birthDate ?? ''),
    DATE_DERNIERE_CONSULTATION: frenchDate(source.lastConsultationAt),
    NOMPRATICIEN: source.practitioner?.lastName ?? '',
    PRENOMPRATICIEN: source.practitioner?.firstName ?? '',
    DATECONSULTATION: frenchDate(consultation.startedAt),
    MOTIFSCONSULTATION: [
      consultation.reasons.map((item) => (item.value?.trim() ? `${item.label} (${item.value.trim()})` : item.label)).join(', '),
      consultation.motif
    ].filter((part) => part.trim()).join('\n'),
    TESTCONSULTATION: consultation.tests,
    SCHEMADYSFONCTIONNEL: consultation.dysfunction,
    TRAITEMENTCONSULTATION: consultation.treatments,
    REMARQUECONSULTATION: consultation.remarks,
    MONTANTCONSULTATION: amount > 0 ? (Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace('.', ',')) : '',
    DEVISE: invoice?.currency ?? ''
  };
}

/**
 * Remplace les codes connus, en un seul passage : une valeur du dossier n'est jamais relue comme un code.
 * Une valeur absente ne laisse ni code ni double espace ; `empty` dit lesquelles. Un code inconnu reste
 * dans le texte, où remainingLetterCodes le retrouve.
 */
export function fillLetterCodes(template: string, values: LetterCodeValues): { text: string; empty: string[] } {
  const empty = new Set<string>();
  const blank = '\u0000';
  const text = template
    .replaceAll(blank, '')
    // « {$AGE} ans » : la valeur porte déjà son unité (« 5 mois »).
    .replace(/\{\s*\$\s*([a-z_]+)\s*\}([ \u00a0]*ans?(?!\p{L}))?/giu, (match, rawName: string, unit = '') => {
      const name = rawName.toUpperCase();
      if (!Object.keys(values).includes(name)) return match;
      const suffix = name === 'AGE' ? '' : unit;
      const value = values[name as keyof LetterCodeValues].replaceAll(blank, '').trim();
      if (value) return value + suffix;
      const code = ALL_CODES.find((item) => item.token === `{$${name}}`);
      empty.add((code?.description ?? name).replace(/ \(.*\)$/, ''));
      return blank + suffix;
    })
    .replace(/(^|\n)(?:\u0000[ \u00a0]*)+/g, '$1')
    .replace(/[ \u00a0]*\u0000(?=[ \u00a0,.)\n\u0000]|$)/g, '')
    .replaceAll(blank, '');
  return { text, empty: [...empty] };
}

/** Codes encore présents, même mal fermés : inconnus, mal écrits ou tapés à la main. */
export function remainingLetterCodes(text: string): string[] {
  return [...new Set(text.match(/\{\s*\$[^\s{}]*(?:[^{}\n]*\})?/g) ?? [])];
}
