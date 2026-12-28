// Règle de détection des doublons de fiches patients. Données entièrement fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findDuplicateGroups, nameSkeleton } from '../lib/patient-duplicates.mjs';

const person = (id, lastName, city, extra = {}) => ({ id, officeId: 1, firstName: 'Léa', lastName, birthDate: '1980-04-02', city, ...extra });

test('squelette : accents, casse, espaces, tirets, lettres doublées, « St »', () => {
  assert.equal(nameSkeleton('Le Gall'), nameSkeleton('LEGAL'));
  assert.equal(nameSkeleton('Dupont-Moretti'), nameSkeleton('dupont moreti'));
  assert.equal(nameSkeleton('St-Malo'), nameSkeleton('Saint Malo'));
  assert.equal(nameSkeleton('Hélène'), nameSkeleton('HELENE'));
});

test('doublons, triplons, faute de frappe, ville manquante, pivots différents', () => {
  const groups = findDuplicateGroups([
    person(1, 'Le Gall', 'Saint-Malo'),
    person(2, 'LEGALL', 'St Malo'),
    person(3, 'le gal', ''), // ville vide : rapproché, mais signalé
    person(4, 'Martin', 'Rennes'),
    person(5, 'Martinn', 'Rennes'),
    person(6, 'Martin', 'Brest'), // même nom, autre ville : pas un doublon
    person(7, 'Morvan', 'Rennes'),
    person(8, 'Martin', 'Rennes', { birthDate: '1980-04-03' }), // autre date de naissance
    person(9, 'Martin', 'Rennes', { firstName: 'Léo' }), // autre prénom
    person(10, 'Martin', 'Rennes', { officeId: 2 }), // autre cabinet
    person(11, 'Martin', 'Rennes', { birthDate: '' }), // sans date : jamais proposé
    person(12, 'Morvan', 'Rennes', { birthDate: '' }),
    person(13, 'Roux', 'Nantes'),
    person(14, 'Rous', 'Nantes'), // nom court : une lettre d'écart ne suffit pas
    person(15, 'Kerjean', 'Vannes'),
    person(16, 'Kerjean', 'Lorient'),
    person(17, 'Kerjean', ''), // sans ville, entre deux villes : ne les relie pas
    person(18, '[Non dechiffre]', 'Rennes'), // nom illisible (reprise WebOsteo) : des personnes différentes
    person(19, '[Non dechiffre]', 'Rennes')
  ]);
  assert.deepEqual(groups, [
    { ids: [1, 2, 3], missingCity: true },
    { ids: [4, 5], missingCity: false }
  ]);
});
