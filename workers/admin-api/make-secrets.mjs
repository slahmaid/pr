// Prints the three admin secrets for the Cloudflare Worker, on this computer only.
//
// Windows PowerShell (shows stars while you type):
//   powershell -ExecutionPolicy Bypass -File workers\admin-api\make-secrets.ps1
//
// Or:
//   node workers/admin-api/make-secrets.mjs
//
// It asks for the admin password twice, then prints ADMIN_PASSWORD_SALT,
// ADMIN_PASSWORD_HASH and SESSION_SECRET. Copy each value into Cloudflare as a
// Secret. The password itself is never printed or saved.
// Run it again to change the password: a new salt is drawn every time.
import readline from 'node:readline';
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
    readline.emitKeypressEvents(stdin);
    let raw = false;
    try {
      stdin.setRawMode(true);
      raw = true;
    } catch {
      raw = false;
    }
    stdin.resume();
    let value = '';
    let finished = false;
    const done = (result, error) => {
      if (finished) return;
      finished = true;
      stdin.off('keypress', onKeypress);
      stdin.off('data', onData);
      if (raw) {
        try { stdin.setRawMode(false); } catch { /* already restored */ }
      }
      stdin.pause();
      stdout.write('\n');
      if (error) reject(error);
      else resolve(result);
    };
    const onChar = (ch) => {
      if (!ch) return;
      if (ch === '\r' || ch === '\n') return done(value);
      if (ch === '\u0003') return done('', new Error('Annulé.'));
      if (ch === '\u0008' || ch === '\u007f') {
        if (value.length) {
          value = value.slice(0, -1);
          if (raw) stdout.write('\b \b');
        }
        return;
      }
      if (ch >= ' ') {
        value += ch;
        if (raw) stdout.write('*');
      }
    };
    const onKeypress = (str) => onChar(str || '');
    const onData = (chunk) => {
      if (raw) return;
      for (const ch of String(chunk)) onChar(ch);
    };
    stdin.on('keypress', onKeypress);
    stdin.on('data', onData);
  });
}

function readStdinPassword() {
  return new Promise((resolve, reject) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { text += chunk; });
    process.stdin.on('end', () => resolve(text.replace(/\r?\n$/, '')));
    process.stdin.on('error', reject);
  });
}

const fromStdin = process.argv.includes('--from-stdin');
const password = fromStdin ? await readStdinPassword() : await ask('Nouveau mot de passe admin : ');
if (!password) {
  console.error('Mot de passe vide. Rien n’a été créé.');
  process.exit(1);
}
if (password.length < 12) console.warn('Conseil : 12 caractères ou plus, c’est plus sûr.');
if (!fromStdin && password !== await ask('Retapez-le : ')) {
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
