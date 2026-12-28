// Import WebOsteo (server/lib/webosteo-import.mjs) : fonctions pures de conversion
// des formats WebOsteo. L'import complet lié à la base est couvert par le test
// d'intégration webosteo-import.test.mjs.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { parseWeoDate, parseWeoDateTime, weoHtmlToText, weoLocalTimeToUtc, readWeoTimeZone, mapMaritalStatus, mapSex, splitWeoDisplayName, parseWeoAddress } from '../lib/webosteo-import.mjs';

describe('Texte saisi en HTML dans WebOsteo', () => {
  test('weoHtmlToText : retours à la ligne, balises retirées, entités décodées', () => {
    assert.equal(
      weoHtmlToText('<p>Suivi fictif&nbsp;</p><p>T: 1m70<br>P/ 60 kg<br/>r&eacute;&shy;ponse &#233;l&#xE8;ve &amp; co</p>'),
      'Suivi fictif\nT: 1m70\nP/ 60 kg\nré&shy;ponse élève & co'
    );
    assert.equal(weoHtmlToText('DUPONT Fictif<br>06 00 00 00 00'), 'DUPONT Fictif\n06 00 00 00 00');
    assert.equal(weoHtmlToText('texte simple'), 'texte simple');
    assert.equal(weoHtmlToText(null), '');
  });
});

describe('Conversion des dates WebOsteo', () => {
  test('weoLocalTimeToUtc : sans fuseau, l heure de Paris de WebOsteo devient la vraie heure UTC', () => {
    assert.equal(weoLocalTimeToUtc('2016-09-07T10:00:00.000Z'), '2016-09-07T08:00:00.000Z', 'été : UTC+2');
    assert.equal(weoLocalTimeToUtc('2024-01-15T10:00:00.000Z'), '2024-01-15T09:00:00.000Z', 'hiver : UTC+1');
    assert.equal(weoLocalTimeToUtc('2024-03-31T03:00:00.000Z'), '2024-03-31T01:00:00.000Z', 'juste après le passage à l heure d été');
    assert.equal(weoLocalTimeToUtc('2024-10-27T03:30:00.000Z'), '2024-10-27T02:30:00.000Z', 'juste après le retour à l heure d hiver');
    assert.equal(weoLocalTimeToUtc('2024-01-01T00:30:00.000Z'), '2023-12-31T23:30:00.000Z', 'peu après minuit');
  });

  test('weoLocalTimeToUtc : un autre fuseau réglé dans WebOsteo est respecté', () => {
    assert.equal(weoLocalTimeToUtc('2024-07-15T10:00:00.000Z', 'Indian/Reunion'), '2024-07-15T06:00:00.000Z', 'La Réunion : UTC+4');
    assert.equal(weoLocalTimeToUtc('2024-07-15T10:00:00.000Z', 'America/Martinique'), '2024-07-15T14:00:00.000Z', 'Martinique : UTC-4');
    assert.equal(weoLocalTimeToUtc('2024-01-15T10:00:00.000Z', 'America/Montreal'), '2024-01-15T15:00:00.000Z', 'Montréal, hiver : UTC-5');
    assert.equal(weoLocalTimeToUtc('2024-07-15T10:00:00.000Z', 'America/Montreal'), '2024-07-15T14:00:00.000Z', 'Montréal, été : UTC-4');
  });

  test('readWeoTimeZone : réglage agenda_timezone, Paris s il manque ou est inconnu', () => {
    const weoDb = new Database(':memory:');
    assert.equal(readWeoTimeZone(weoDb), 'Europe/Paris', 'pas de table config');
    weoDb.exec('CREATE TABLE config (nom TEXT, valeur TEXT, updated TEXT)');
    assert.equal(readWeoTimeZone(weoDb), 'Europe/Paris', 'pas de réglage');
    weoDb.prepare('INSERT INTO config (nom, valeur) VALUES (?, ?)').run('agenda_timezone', 'Indian/Reunion');
    assert.equal(readWeoTimeZone(weoDb), 'Indian/Reunion');
    weoDb.prepare('UPDATE config SET valeur = ?').run('Mars/Olympus');
    assert.equal(readWeoTimeZone(weoDb), 'Europe/Paris', 'fuseau inconnu');
  });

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
