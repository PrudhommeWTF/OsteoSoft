// Faux serveur SMTP minimal pour les tests : accepte un seul mot de passe, garde le dernier message reçu.
import net from 'node:net';

/** @param {{ password?: string }} [options] */
export function createFakeSmtp(options = {}) {
  const state = { /** @type {string[]} */ messages: [], /** @type {string[]} */ recipients: [], password: options.password ?? 'bon-mot-de-passe' };
  const server = net.createServer((socket) => {
    let buffer = '';
    let data = false;
    let awaitingLogin = '';
    const say = (/** @type {string} */ line) => socket.write(`${line}\r\n`);
    const checkPlain = (/** @type {string} */ b64) => say(Buffer.from(b64, 'base64').toString().split('\0').pop() === state.password ? '235 2.7.0 OK' : '535 5.7.8 Identifiants refuses');
    say('220 faux-smtp ESMTP');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        if (data) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          state.messages.push(buffer.slice(0, end));
          buffer = buffer.slice(end + 5);
          data = false;
          say('250 2.0.0 OK');
          continue;
        }
        const eol = buffer.indexOf('\r\n');
        if (eol < 0) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const verb = line.toUpperCase();
        if (awaitingLogin === 'user') { awaitingLogin = 'pass'; say('334 UGFzc3dvcmQ6'); }
        else if (awaitingLogin === 'pass') { awaitingLogin = ''; say(Buffer.from(line, 'base64').toString() === state.password ? '235 2.7.0 OK' : '535 5.7.8 Identifiants refuses'); }
        else if (verb.startsWith('EHLO')) { say('250-faux-smtp'); say('250 AUTH PLAIN LOGIN'); }
        else if (verb.startsWith('AUTH PLAIN ')) checkPlain(line.slice(11));
        else if (verb === 'AUTH LOGIN') { awaitingLogin = 'user'; say('334 VXNlcm5hbWU6'); }
        else if (verb.startsWith('RCPT TO:')) { state.recipients.push(line.slice(8).replace(/[<>\s]/g, '')); say('250 OK'); }
        else if (verb === 'DATA') { data = true; say('354 Envoyez'); }
        else if (verb === 'QUIT') { say('221 Au revoir'); socket.end(); }
        else say('250 OK');
      }
    });
  });
  return {
    state,
    /** @returns {Promise<number>} */
    listen: (port = 0) => new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(/** @type {any} */ (server.address()).port))),
    close: () => server.close()
  };
}
