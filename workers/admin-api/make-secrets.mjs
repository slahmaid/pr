// Prints the three admin secrets for the Cloudflare Worker, on this computer only.
//
//   node workers/admin-api/make-secrets.mjs
//
// It asks for the admin password twice (nothing is shown while you type), then
// prints ADMIN_PASSWORD_SALT, ADMIN_PASSWORD_HASH and SESSION_SECRET. Copy each
// value into Cloudflare as a Secret. The password itself is never printed or saved.
// Run it again to change the password: a new salt is drawn every time.
import { createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { PASSWORD_ITERATIONS, RETIRED_SALTS } from './src/index.mjs';

function ask(question) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) {
      reject(new Error('Lancez ce script dans un terminal (PowerShell), pas dans un fichier.'));
      return;
    }
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const done = (result, error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      stdout.write('\n');
      if (error) reject(error);
      else resolve(result);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(value);
        if (ch === '\u0003') return done('', new Error('Annulé.'));
        if (ch === '\u0008' || ch === '\u007f') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
      return undefined;
    };
    stdin.on('data', onData);
  });
}

const password = await ask('Nouveau mot de passe admin : ');
if (!password) {
  console.error('Mot de passe vide. Rien n’a été créé.');
  process.exit(1);
}
if (password.length < 12) console.warn('Conseil : 12 caractères ou plus, c’est plus sûr.');
if (password !== await ask('Retapez-le : ')) {
  console.error('Les deux saisies sont différentes. Rien n’a été créé.');
  process.exit(1);
}

let salt;
do salt = randomBytes(16).toString('base64');
while (RETIRED_SALTS.includes(salt));
const proof = pbkdf2Sync(password.normalize('NFC'), Buffer.from(salt, 'base64'), PASSWORD_ITERATIONS, 32, 'sha256');
const hash = createHash('sha256').update(proof).digest('base64');
const session = randomBytes(32).toString('base64url');

console.log('\nAjoutez ces trois valeurs dans Cloudflare, type Secret (une ligne = un secret) :\n');
console.log(`ADMIN_PASSWORD_SALT   ${salt}`);
console.log(`ADMIN_PASSWORD_HASH   ${hash}`);
console.log(`SESSION_SECRET        ${session}`);
console.log('\nNe les mettez dans aucun fichier du site. Fermez ensuite cette fenêtre.');
