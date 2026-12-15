// Lecture des e-mails reçus par le faux serveur SMTP (tests) : attente, décodage, lien.

/** Attend que le faux serveur ait reçu au moins `count` messages. @param {{ state: { messages: string[] } }} fake @param {number} count */
export async function waitForMessages(fake, count, timeoutMs = 8000) {
  const start = Date.now();
  while (fake.state.messages.length < count) {
    if (Date.now() - start > timeoutMs) throw new Error(`${fake.state.messages.length} message(s) reçu(s), ${count} attendu(s)`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return fake.state.messages;
}

/** Corps lisible d'un message (quoted-printable décodé). @param {string} raw */
export function decodeMessage(raw) {
  return Buffer.from(
    raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16))),
    'latin1'
  ).toString('utf8');
}

/** Jeton du lien « /mot-de-passe#jeton=… » ou « #invitation=… ». @param {string} raw */
export function linkToken(raw) {
  return decodeMessage(raw).match(/\/mot-de-passe#(?:jeton|invitation)=([A-Za-z0-9_-]+)/)?.[1] ?? '';
}
