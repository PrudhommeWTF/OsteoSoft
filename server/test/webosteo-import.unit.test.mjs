// Import WebOsteo (server/lib/webosteo-import.mjs) : fonctions pures de conversion
// des formats WebOsteo. L'import complet lié à la base est couvert par le test
// d'intégration webosteo-import.test.mjs.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseWeoDate, parseWeoDateTime, mapMaritalStatus, mapSex, splitWeoDisplayName, parseWeoAddress } from '../lib/webosteo-import.mjs';

describe('Conversion des dates WebOsteo', () => {
  test('parseWeoDate convertit YYYYMMDD en YYYY-MM-DD', () => {
    assert.equal(parseWeoDate('20240115'), '2024-01-15');
  });

  test('parseWeoDate renvoie null pour une entrée invalide', () => {
    assert.equal(parseWeoDate('2024'), null);
    assert.equal(parseWeoDate('abcdefgh'), null);
    assert.equal(parseWeoDate(''), null);
    assert.equal(parseWeoDate(null), null);
  });

  test('parseWeoDateTime convertit YYYYMMDDHHmm en ISO UTC', () => {
    assert.equal(parseWeoDateTime('202401151430'), '2024-01-15T14:30:00.000Z');
  });

  test('parseWeoDateTime applique une heure par défaut à une date seule', () => {
    assert.equal(parseWeoDateTime('20240115'), '2024-01-15T08:00:00.000Z');
  });

  test('parseWeoDateTime renvoie null pour une entrée invalide', () => {
    assert.equal(parseWeoDateTime('2024'), null);
    assert.equal(parseWeoDateTime(''), null);
  });
});

describe('Traduction des vocabulaires WebOsteo', () => {
  test('mapMaritalStatus couvre les codes connus et leurs variantes', () => {
    assert.equal(mapMaritalStatus('c'), 'Celibataire');
    assert.equal(mapMaritalStatus('celibataire'), 'Celibataire');
    assert.equal(mapMaritalStatus('M'), 'Marie(e)');
    assert.equal(mapMaritalStatus('pacse'), 'Pacse(e)');
    assert.equal(mapMaritalStatus('div'), 'Divorce(e)');
    assert.equal(mapMaritalStatus('veuve'), 'Veuf(ve)');
    // Codes réellement rangés par WebOsteo.
    assert.equal(mapMaritalStatus('mariage'), 'Marie(e)');
    assert.equal(mapMaritalStatus('celibat'), 'Celibataire');
    assert.equal(mapMaritalStatus('veuvage'), 'Veuf(ve)');
    assert.equal(mapMaritalStatus('couple'), 'Non renseigne');
  });

  test('mapMaritalStatus retombe sur Non renseigne si inconnu', () => {
    assert.equal(mapMaritalStatus('xyz'), 'Non renseigne');
    assert.equal(mapMaritalStatus(''), 'Non renseigne');
    assert.equal(mapMaritalStatus(null), 'Non renseigne');
  });

  test('mapSex reconnaît F et M, insensible à la casse', () => {
    assert.equal(mapSex('F'), 'F');
    assert.equal(mapSex('f'), 'F');
    assert.equal(mapSex('m'), 'M');
    assert.equal(mapSex('autre'), 'Non renseigne');
    assert.equal(mapSex(null), 'Non renseigne');
  });
});

describe('splitWeoDisplayName (nom de payeur / libellé agenda)', () => {
  test('sépare NOM majuscule et prénom', () => {
    assert.deepEqual(splitWeoDisplayName('VANDORME Jean-Rudy'), { nom: 'VANDORME', prenom: 'Jean-Rudy' });
  });

  test('gère un nom composé en plusieurs mots majuscules', () => {
    assert.deepEqual(splitWeoDisplayName('DE ARA Pascal'), { nom: 'DE ARA', prenom: 'Pascal' });
    assert.deepEqual(splitWeoDisplayName("D'ROZA Alexandre"), { nom: "D'ROZA", prenom: 'Alexandre' });
  });

  test('ignore le commentaire après « - »', () => {
    assert.deepEqual(splitWeoDisplayName('LEFEBVRE Camille - annulé'), { nom: 'LEFEBVRE', prenom: 'Camille' });
  });

  test('renvoie null si nom seul ou format inexploitable', () => {
    assert.equal(splitWeoDisplayName('VANDORME'), null);
    assert.equal(splitWeoDisplayName('jean dupont'), null);
    assert.equal(splitWeoDisplayName(''), null);
    assert.equal(splitWeoDisplayName(null), null);
  });
});

describe('parseWeoAddress (instantané de paiement)', () => {
  test('découpe rue / code postal / ville', () => {
    assert.deepEqual(
      parseWeoAddress('34 rue de boissy saint léger\n91480 Quincy-sous-sénart'),
      { address1: '34 rue de boissy saint léger', postalCode: '91480', city: 'Quincy-sous-sénart' }
    );
  });

  test('code postal en tête : rue vide, ville après', () => {
    assert.deepEqual(parseWeoAddress('91480 Quincy-sous-sénart'), { address1: '', postalCode: '91480', city: 'Quincy-sous-sénart' });
  });

  test('sans code postal : tout dans la rue', () => {
    assert.deepEqual(parseWeoAddress('Varenne jarcy'), { address1: 'Varenne jarcy', postalCode: '', city: '' });
  });

  test('entrée vide', () => {
    assert.deepEqual(parseWeoAddress(''), { address1: '', postalCode: '', city: '' });
    assert.deepEqual(parseWeoAddress(null), { address1: '', postalCode: '', city: '' });
  });
});
