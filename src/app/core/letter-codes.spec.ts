import {
  LETTER_COMMON_CODES, LETTER_CONSULTATION_CODES, LetterCodeSource, fillLetterCodes, letterCodeValues, patientPostalAddress, remainingLetterCodes
} from './letter-codes';

// Patient inventé.
const source: LetterCodeSource = {
  today: new Date(2026, 11, 29, 0, 30),
  patient: { sex: 'Femme', lastName: 'ROUX', firstName: 'Alix', fullName: 'ROUX Alix', birthDate: '1985-02-03' },
  practitioner: { lastName: 'Démo', firstName: 'Camille' },
  lastConsultationAt: '2026-03-02T09:00',
  consultation: {
    startedAt: '2026-03-02T09:00', reasons: [{ label: 'Lombalgie', value: 'à droite' }, { label: 'Fatigue', value: '' }],
    motif: 'Depuis un mois', tests: 'Flexion limitée', dysfunction: 'Bassin', treatments: 'Mobilisation', remarks: 'Repos'
  },
  invoice: { totalAmount: 55.5, currency: 'EUR' }
};
const fill = (text: string, patch: Partial<LetterCodeSource> = {}) => fillLetterCodes(text, letterCodeValues({ ...source, ...patch }));
const born = (birthDate: string) => ({ patient: { ...source.patient!, birthDate } });

describe('codes des lettres types', () => {
  it('chaque code proposé dans Paramètres reçoit sa valeur', () => {
    const codes = [...LETTER_COMMON_CODES, ...LETTER_CONSULTATION_CODES].map((code) => code.token);
    const { text, empty } = fill(codes.join('|'));
    expect(text).toBe('29/12/2026|Madame|ROUX|Alix|41 ans|03/02/1985|02/03/2026|Démo|Camille|02/03/2026|'
      + 'Lombalgie (à droite), Fatigue\nDepuis un mois|Flexion limitée|Bassin|Mobilisation|Repos|55,50|EUR');
    expect(empty).toEqual([]);
    expect(remainingLetterCodes(text)).toEqual([]);
  });

  it('une valeur absente laisse un blanc propre et est signalée', () => {
    const none = { patient: { sex: 'Non renseigne', lastName: '[Non dechiffre]', firstName: 'Alix', fullName: '', birthDate: '' }, invoice: null };
    const { text, empty } = fill('Bonjour {$CIVILITE} {$NOM} {$PRENOM},\n{$NOM} suite\nâgé de {$AGE} ans.\nFin {$NOM}', none);
    expect(text).toBe('Bonjour Alix,\nsuite\nâgé de.\nFin');
    expect(empty).toEqual(['Civilité du patient', 'Nom du patient', 'Âge du patient']);
  });

  it('âge : unité comprise, sans doubler « ans » ; mois et jours pour un nourrisson', () => {
    expect(fill('{$AGE} ans, {$AGE}').text).toBe('41 ans, 41 ans');
    expect(fill('{$AGE} ans', born('2026-07-30')).text).toBe('4 mois');
    expect(fill('{$AGE}', born('2026-12-19')).text).toBe('10 jours');
    expect(fill('{$NOM} ans').text).toBe('ROUX ans');
  });

  it('le texte du dossier est inséré tel quel, jamais interprété', () => {
    const consultation = { ...source.consultation, tests: '$& $1 {$NOM} <b>&' };
    expect(fill('{$TESTCONSULTATION}', { consultation }).text).toBe('$& $1 {$NOM} <b>&');
  });

  it('adresse postale du patient : une ligne par partie, sans ligne vide', () => {
    const patient = { lastName: 'Roux', firstName: 'Alix', fullName: '', address1: '1 rue Inventée', address2: '', postalCode: '75000', city: 'Paris' };
    expect(patientPostalAddress(patient)).toBe('ROUX Alix\n1 rue Inventée\n75000 Paris');
    expect(patientPostalAddress({ ...patient, address2: 'Bâtiment B' })).toBe('ROUX Alix\n1 rue Inventée\nBâtiment B\n75000 Paris');
    expect(patientPostalAddress({ ...patient, lastName: '[Non dechiffre]', address1: '', postalCode: '', city: '' })).toBe('Alix');
    expect(patientPostalAddress(null)).toBe('');
  });

  it('codes inconnus, mal fermés ou en minuscules', () => {
    const { text } = fill('{$nom} {$INCONNU} {$NOM PATIENT} {$PRENOM');
    expect(text).toBe('ROUX {$INCONNU} {$NOM PATIENT} {$PRENOM');
    expect(remainingLetterCodes(text)).toEqual(['{$INCONNU}', '{$NOM PATIENT}', '{$PRENOM']);
    expect(remainingLetterCodes('Prix {12 $} et accolades {ici}')).toEqual([]);
  });
});
