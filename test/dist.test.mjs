import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import test from 'node:test';

const MAX_HTML = 150 * 1024;
const PAGE_SIZE = 20;
const FAMILY_WORDS = [null, 'Une', 'Deux', 'Trois', 'Quatre', 'Cinq', 'Six', 'Sept', 'Huit', 'Neuf', 'Dix', 'Onze', 'Douze'];

test('built site hides the admin and keeps the public catalogue light', () => {
  const built = spawnSync(process.execPath, ['build.mjs'], { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr || built.stdout);

  const read = (path) => readFileSync(path, 'utf8');
  const produits = read('dist/produits.html');
  const admin = read('dist/admin.html');
  const index = read('dist/index.html');
  const robots = read('dist/robots.txt');
  const sitemap = read('dist/sitemap.xml');
  const headers = read('dist/_headers');
  const htaccess = read('dist/.htaccess');
  const catalogue = JSON.parse(read('src/data/produits.json'));
  const searchIndex = JSON.parse(read('dist/data/produits-index.json'));

  assert.equal(produits.includes('class="pitem"'), false, 'overview must not inline the full catalogue');
  assert.equal(produits.includes('<img decoding="async" src="assets/img/produits/'), false);
  const familyCount = catalogue.categories.length;
  const heading = familyCount <= 1
    ? 'Une famille, un seul fournisseur.'
    : `${FAMILY_WORDS[familyCount] || familyCount} familles, un seul fournisseur.`;
  assert.match(produits, new RegExp(heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(produits, /Prumysl Solaire/);
  assert.match(produits, /href="prumysl-solaire"/);
  assert.match(produits, /rel="canonical" href="https:\/\/prumysl\.ma\/produits"/);
  assert.match(produits, /data-catalogue-search/);
  assert.match(produits, /data\/produits-index\.json\?v=/);
  assert.match(produits, /assets\/js\/catalogue-ui\.js\?v=/);
  assert.doesNotMatch(produits, /admin\.html/);
  assert.ok(statSync('dist/produits.html').size < MAX_HTML);

  for (const cat of catalogue.categories) {
    const file = `produits-${cat.id}.html`;
    const dataFile = `data/produits-${cat.id}.json`;
    const html = read(`dist/${file}`);
    const data = JSON.parse(read(`dist/${dataFile}`));
    const expected = catalogue.products.filter((p) => p.cat === cat.id);
    const first = Math.min(PAGE_SIZE, expected.length);

    assert.ok(statSync(`dist/${file}`).size < MAX_HTML, `${file} is too large`);
    assert.equal(html.split('class="pitem"').length - 1, first);
    assert.match(html, /assets\/js\/catalogue-ui\.js\?v=/);
    assert.match(html, new RegExp(`data/produits-${cat.id}\\.json\\?v=`));
    assert.match(sitemap, new RegExp(`produits-${cat.id}</loc>`));
    assert.doesNotMatch(html, /href="[^"]*\.html/);
    assert.equal(data.id, cat.id);
    assert.equal(data.products.length, expected.length);
    assert.deepEqual(data.products.map((p) => p.id), expected.map((p) => p.id));
    assert.match(html, /data-add-quote/);
    assert.match(html, /data-quote-drawer/);
    assert.match(html, /data-catalogue-pager/);
    assert.match(html, /aria-label="Pagination du catalogue"/);
    assert.doesNotMatch(html, /Charger plus/);
    assert.doesNotMatch(html, /data-load-more/);
  }

  // Homepage still reaches at least the original families; leftover #cat- hashes should be gone.
  assert.match(index, /href="produits-cables"/);
  assert.match(index, /href="\.\/"/);
  assert.match(index, /rel="canonical" href="https:\/\/prumysl\.ma\/"/);
  assert.doesNotMatch(index, /href="[^"]*\.html/);
  assert.doesNotMatch(index, /produits\.html#cat-/);
  assert.doesNotMatch(sitemap, /\.html/);
  assert.doesNotMatch(index, /admin\.html/);
  assert.doesNotMatch(index, /api\.github\.com/);
  assert.doesNotMatch(index, /\{\{extra\}\}/);

  const ext = read('dist/produits-eclairage-ext.html');
  assert.match(ext, /Projecteur solaire/);
  assert.match(ext, /id="p-projecteur-solaire"/);

  assert.equal(searchIndex.p.length, catalogue.products.length);
  assert.ok(gzipSync(readFileSync('dist/data/produits-index.json')).length < 200 * 1024);

  assert.match(admin, /<meta name="robots" content="noindex">/);
  assert.match(admin, /connect-src 'self';/);
  assert.doesNotMatch(admin, /api\.github\.com/);
  assert.match(admin, /img-src 'self' data: blob:/);
  assert.match(admin, /assets\/js\/admin\.js\?v=/);
  assert.match(admin, /assets\/css\/admin\.css\?v=/);
  assert.doesNotMatch(admin, /<nav class="nav"/);
  assert.doesNotMatch(admin, /\{\{extra\}\}/);
  assert.ok(statSync('dist/admin.html').size < 80 * 1024, 'admin.html must stay a shell');

  const adminJs = read('dist/assets/js/admin.js');
  assert.ok(adminJs.length < 120 * 1024, `admin.js inlined the catalogue (${adminJs.length} bytes)`);
  assert.match(adminJs, /const SEED = null;/);
  assert.doesNotMatch(adminJs, /const SEED = \{/);
  assert.match(adminJs, /data\/produits\.json\?v=/);
  assert.doesNotMatch(adminJs, /__CATALOGUE_URL__/);
  assert.match(adminJs, /Pagination du catalogue/);
  const published = JSON.parse(read('dist/data/produits.json'));
  assert.equal(published.categories.length, catalogue.categories.length);
  assert.equal(published.products.length, catalogue.products.length);
  assert.equal(published.products.find((p) => p.id === 'projecteur-solaire').cat, 'eclairage-ext');

  // robots.txt is public: it must not point to the admin page (noindex covers it).
  assert.doesNotMatch(robots, /admin/);
  assert.match(robots, /Sitemap: https:\/\/prumysl\.ma\/sitemap\.xml/);
  assert.doesNotMatch(sitemap, /admin\.html/);
  assert.match(headers, /\/admin\.html\n {2}Content-Security-Policy:.*img-src 'self' data: blob:.*connect-src 'self';/);
  assert.doesNotMatch(headers, /api\.github\.com/);
  assert.doesNotMatch(htaccess, /api\.github\.com/);
  assert.match(headers, /\/data\/\*/);
  assert.match(htaccess, /<Files "admin\.html">/);
  assert.match(htaccess, /AddType application\/json \.json/);
  assert.match(read('dist/assets/js/admin.js'), /from '\.\/catalogue\.js\?v=/);
  assert.match(read('dist/assets/js/admin.js'), /https:\/\/prumysl\.ma/);
});

test('public pages make no third-party requests and resist framing', () => {
  const built = spawnSync(process.execPath, ['build.mjs'], { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr || built.stdout);
  const pages = readdirSync('dist').filter((f) => f.endsWith('.html'));
  assert.ok(pages.length > 10);
  for (const file of pages) {
    const html = readFileSync(`dist/${file}`, 'utf8');
    const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
    assert.ok(csp, `${file}: CSP missing`);
    assert.match(csp, /script-src 'self' 'sha256-[^']+'(;|$)/, `${file}: scripts must come from this site only`);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /base-uri 'self'/);
    assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr|unpkg|googletagmanager|google-analytics/, `${file}: third-party asset`);
    assert.doesNotMatch(html, /<script[^>]+src="https?:/, `${file}: external script`);
    assert.match(html, /<meta name="referrer" content="same-origin">/);
    assert.match(html, /window\.top!==window\.self/, `${file}: frame-busting missing`);
    for (const a of html.match(/<a [^>]*target="_blank"[^>]*>/g) || []) {
      assert.match(a, /rel="noopener noreferrer"/, `${file}: ${a}`);
    }
  }
  const sec = readFileSync('dist/.well-known/security.txt', 'utf8');
  assert.match(sec, /^Contact: /m);
  assert.match(sec, /^Expires: \d{4}-\d\d-\d\dT/m);
  assert.ok(statSync('dist/assets/vendor/three.module.min.js').size > 100000);
  assert.ok(statSync('dist/assets/fonts/archivo-latin.woff2').size > 10000);
  assert.ok(statSync('dist/assets/fonts/archivo-latin-ext.woff2').size > 10000);
});

const TEXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.md', '.txt', '.xml', '.yml', '.yaml', '.svg', '.webmanifest', '']);
const SKIP = new Set(['.git', 'node_modules']);

function textFiles(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) textFiles(path, found);
    else if (TEXT.has(extname(name).toLowerCase())) found.push(path);
  }
  return found;
}

const ADMIN_JS = ['assets/js/admin.js', 'dist/assets/js/admin.js'];

test('admin signs in through the Cloudflare Worker, never with a GitHub token', () => {
  // Runs after the build test above (tests in one file run in order).
  for (const file of ADMIN_JS) {
    const js = readFileSync(file, 'utf8');
    // No direct GitHub calls, no token in the page or in browser storage.
    assert.doesNotMatch(js, /api\.github\.com/, `${file}: must not call GitHub directly`);
    assert.doesNotMatch(js, /Authorization/, `${file}: must not send an Authorization header`);
    assert.doesNotMatch(js, /Bearer/, `${file}: no bearer token`);
    assert.doesNotMatch(js, /github_pat_|ghp_/, `${file}: no GitHub token or token instructions`);
    assert.doesNotMatch(js, /name="token"/, `${file}: no token field`);
    assert.doesNotMatch(js, /localStorage\.(setItem|getItem)/, `${file}: nothing kept in localStorage`);
    assert.doesNotMatch(js, /const GATE = \{/, `${file}: the old in-page hash is gone`);
    // Real mode goes to the same-origin Worker with the session cookie.
    assert.match(js, /const API = '\/api\/admin';/);
    assert.match(js, /api\(method, `\/github\$\{path\}`, body\)/);
    assert.match(js, /credentials: 'same-origin'/);
    assert.match(js, /'X-Prumysl-Admin': '1'/);
    assert.match(js, /api\('POST', '\/login', \{ proof \}\)/);
    assert.match(js, /api\('POST', '\/logout'\)/);
    // The browser derives the proof; the password is never sent.
    assert.match(js, /crypto\.subtle\.deriveBits/);
    assert.match(js, /name: 'PBKDF2', hash: 'SHA-256'/);
    assert.doesNotMatch(js, /\{ password \}|password: /, `${file}: the password must not be posted`);
    // Password screen first; Déconnexion ends the server session.
    assert.match(js, /function renderGate\(/);
    assert.match(js, /<span>Mot de passe<\/span>/);
    assert.match(js, /Mot de passe incorrect/);
    assert.match(js, /async function boot\(\) \{/);
    assert.match(js, /if \(!isUnlocked\(\)\) \{\s*renderGate\(\);/);
    assert.match(js, /data-logout/);
    // Demo mode keeps working without the Worker.
    assert.match(js, /if \(mockMode\) \{\s*await prepareMock\(\);\s*return mockRequest\(method, path, body\);/);
  }
});

const SECRET_PATTERNS = [
  [/github_pat_[A-Za-z0-9_]{20,}/, 'fine-grained GitHub token'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'classic GitHub token'],
  [/Bearer\s+[A-Za-z0-9_\-.=]{20,}/, 'bearer token'],
  [/"(?:GITHUB_TOKEN|SESSION_SECRET|ADMIN_PASSWORD_HASH|ADMIN_PASSWORD_SALT)"\s*:\s*"[^"]+"/, 'secret value in config'],
];

test('no token or secret value is committed or published', () => {
  const files = textFiles('.');
  assert.ok(files.some((f) => f.startsWith('dist')), 'dist/ must be built');
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    for (const [pattern, label] of SECRET_PATTERNS) {
      assert.doesNotMatch(content, pattern, `${file}: ${label}`);
    }
  }
  // The Worker stays out of the published site.
  assert.equal(existsSync('dist/workers'), false);
  for (const file of textFiles('dist')) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /GITHUB_TOKEN|SESSION_SECRET|ADMIN_PASSWORD_HASH/, `${file}: Worker code in dist`);
  }
  // Wrangler config declares no secret values.
  const wrangler = readFileSync('workers/admin-api/wrangler.jsonc', 'utf8');
  assert.match(wrangler, /"pattern": "prumysl\.ma\/api\/admin\*"/);
  assert.doesNotMatch(wrangler, /"(GITHUB_TOKEN|SESSION_SECRET|ADMIN_PASSWORD_HASH|ADMIN_PASSWORD_SALT)"\s*:/);
});

test('the admin password itself is not published anywhere', () => {
  const files = textFiles('.');
  assert.ok(files.some((f) => f.startsWith('dist')), 'dist/ must be built');

  // No literal comparison against a typed password in the shipped code.
  for (const file of [...ADMIN_JS, 'workers/admin-api/src/index.mjs']) {
    const js = readFileSync(file, 'utf8');
    assert.doesNotMatch(js, /password\s*[!=]==?\s*['"`][^'"`]/i);
    assert.doesNotMatch(js, /['"`][^'"`]+['"`]\s*[!=]==?\s*password/i);
  }

  // The plaintext is never committed. Locally, set PRUMYSL_ADMIN_PASSWORD to check it and its variants.
  const secret = process.env.PRUMYSL_ADMIN_PASSWORD;
  if (!secret) return;
  const variants = [...new Set([
    secret,
    secret.toLowerCase(),
    secret.toUpperCase(),
    secret.replace(/[^A-Za-z0-9]/g, ''),
    secret.replace(/[^A-Za-z0-9]/g, '').toLowerCase(),
    [...secret].reverse().join(''),
    encodeURIComponent(secret),
    Buffer.from(secret).toString('base64'),
    Buffer.from(secret).toString('hex'),
  ])].filter((v) => v.length >= 6);
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    const lower = content.toLowerCase();
    variants.forEach((variant, i) => {
      const hit = i === 0 || variant === variant.toLowerCase() ? lower.includes(variant.toLowerCase()) : content.includes(variant);
      assert.ok(!hit, `password variant #${i} found in ${file}`);
    });
  }
});
