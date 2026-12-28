import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderPatientEmailHtml } from '../lib/patient-email-template.mjs';

const base = {
  subject: 'Votre facture <F-1>',
  body: 'Bonjour,\n\nVoici <b>votre</b> facture.\nÀ bientôt.',
  date: new Date('2026-12-11T10:00:00Z'),
  office: { name: 'Cabinet des Lilas', addressLine1: '12 rue des Lilas', postalCode: '35000', city: 'Rennes', phone: '02 99 00 00 00', email: 'contact@cabinet.example' },
  practitioner: { name: 'Camille Martin', title: 'Ostéopathe D.O.' },
  attachments: [{ fileName: 'facture "F-1".pdf', mimeType: 'application/pdf' }]
};

test('le texte saisi est échappé et mis en paragraphes', () => {
  const html = renderPatientEmailHtml(base);
  assert.ok(!html.includes('<b>votre</b>'));
  assert.ok(html.includes('Voici &#60;b&#62;votre&#60;/b&#62; facture.<br>À bientôt.'));
  assert.ok(html.includes('Votre facture &#60;F-1&#62;</h1>'));
  assert.ok(html.includes('facture &#34;F-1&#34;.pdf'));
});

test('en-tête, pièce jointe, signature et coordonnées du cabinet', () => {
  const html = renderPatientEmailHtml(base);
  assert.ok(html.includes('Rennes, le 11 décembre 2026'));
  assert.ok(html.includes('En pièce jointe de cet e-mail'));
  assert.ok(html.includes('Cordialement,'));
  assert.ok(html.includes('href="tel:0299000000"'));
  assert.ok(html.includes('href="mailto:contact@cabinet.example"'));
  assert.ok(html.includes('35000 Rennes'));
});

test('aucune ressource distante : ouvrir le message ne contacte aucun tiers', () => {
  const html = renderPatientEmailHtml(base);
  assert.equal(/https?:\/\//.test(html), false);
  assert.equal(/<img|<link|@import|url\(/i.test(html), false);
});

test('cabinet sans coordonnées et praticien sans nom : pas de bloc vide', () => {
  const html = renderPatientEmailHtml({ subject: 'Objet', body: 'Texte', date: base.date, attachments: [{ fileName: 'a.pdf' }, { fileName: 'b.pdf' }] });
  assert.ok(html.includes('Le 11 décembre 2026'));
  assert.ok(html.includes('En pièces jointes de cet e-mail'));
  assert.ok(!html.includes('Cordialement'));
  assert.ok(!html.includes('href='));
});
