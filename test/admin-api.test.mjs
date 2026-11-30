// Unit tests for the admin Worker (workers/admin-api). No Cloudflare account,
// no real secrets: every value here is random and made up for the test.
import assert from 'node:assert/strict';
import { createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import test from 'node:test';
import worker, {
  PASSWORD_ITERATIONS,
  RETIRED_SALTS,
  SESSION_COOKIE,
  allowGithubRequest,
  cleanBody,
  configProblems,
  createSession,
  resetLoginLimits,
  verifySession,
} from '../workers/admin-api/src/index.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const R = '/repos/slahmaid/pr';
const ORIGIN = 'https://prumysl.ma';

// Fake test-only secrets. Small iteration count is irrelevant here: the Worker only hashes the proof.
const testPassword = randomBytes(12).toString('hex');
const salt = randomBytes(16).toString('base64');
const proofFor = (pw) => pbkdf2Sync(pw, Buffer.from(salt, 'base64'), PASSWORD_ITERATIONS, 32, 'sha256').toString('base64');
const goodProof = proofFor(testPassword);
const env = {
  ADMIN_PASSWORD_SALT: salt,
  ADMIN_PASSWORD_HASH: createHash('sha256').update(Buffer.from(goodProof, 'base64')).digest('base64'),
  SESSION_SECRET: randomBytes(32).toString('base64url'),
  GITHUB_TOKEN: `test-${randomBytes(16).toString('hex')}`,
  ALLOWED_ORIGIN: ORIGIN,
};

function req(path, { method = 'GET', body, cookie, origin = ORIGIN, header = true, site = 'same-origin', ip = '203.0.113.9' } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (origin && method !== 'GET') headers.Origin = origin;
  if (site) headers['Sec-Fetch-Site'] = site;
  if (header) headers['X-Prumysl-Admin'] = '1';
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function login(proof = goodProof, ip) {
  const res = await worker.fetch(req('/api/admin/login', { method: 'POST', body: { proof }, ip }), env);
  const set = res.headers.get('Set-Cookie') || '';
  return { res, set, cookie: set.split(';')[0] };
}

function withFetch(fake, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  return fn().finally(() => { globalThis.fetch = real; });
}

test('allowlist: only the admin page’s GitHub calls on slahmaid/pr main', () => {
  const ok = [
    ['GET', R],
    ['GET', `${R}/contents/src/data/produits.json?ref=main`],
    ['GET', `${R}/contents/assets/img/produits/cable-r2v.webp?ref=main`],
    ['GET', `${R}/git/blobs/${SHA_A}`],
    ['GET', `${R}/git/ref/heads/main`],
    ['GET', `${R}/git/commits/${SHA_A}`],
    ['GET', `${R}/git/trees/${SHA_A}?recursive=1`],
    ['GET', `${R}/actions/runs?head_sha=${SHA_A}&per_page=5`],
    ['POST', `${R}/git/blobs`],
    ['POST', `${R}/git/trees`],
    ['POST', `${R}/git/commits`],
    ['PATCH', `${R}/git/refs/heads/main`],
  ];
  for (const [method, target] of ok) assert.ok(allowGithubRequest(method, target), `${method} ${target} should pass`);

  const rejected = [
    ['GET', '/user'],
    ['GET', '/repos/slahmaid/other'],
    ['GET', '/repos/someone/pr'],
    ['GET', '/repos/slahmaid/pr2'],
    ['GET', `${R}/contents/.github/workflows/pages.yml?ref=main`],
    ['GET', `${R}/contents/src/data/produits.json?ref=dev`],
    ['GET', `${R}/contents/assets/img/produits/../../../build.mjs`],
    ['GET', `${R}/contents/assets/img/produits/%2e%2e/x.webp`],
    ['GET', `${R}/git/ref/heads/dev`],
    ['GET', `${R}/git/trees/${SHA_A}?recursive=1&x=1`],
    ['GET', `${R}/git/blobs/not-a-sha`],
    ['GET', `${R}/actions/runs`],
    ['GET', `${R}/actions/runs?head_sha=${SHA_A}&per_page=100`],
    ['GET', `${R}/actions/secrets`],
    ['GET', `${R}/collaborators`],
    ['DELETE', `${R}/git/refs/heads/main`],
    ['PUT', `${R}/contents/src/data/produits.json`],
    ['POST', `${R}/git/refs`],
    ['POST', `${R}/git/blobs?x=1`],
    ['PATCH', `${R}/git/refs/heads/dev`],
    ['PATCH', R],
    ['POST', `${R}/dispatches`],
    ['GET', `${R}//git/ref/heads/main`],
  ];
  for (const [method, target] of rejected) assert.equal(allowGithubRequest(method, target), null, `${method} ${target} should be rejected`);
});

test('write bodies can only touch the catalogue and product photos, never force-push', () => {
  const trees = `${R}/git/trees`;
  const entry = (path, sha = SHA_B) => ({ path, mode: '100644', type: 'blob', sha });
  assert.ok(cleanBody('POST', trees, { base_tree: SHA_A, tree: [entry('src/data/produits.json'), entry('assets/img/produits/x.webp', null)] }));
  assert.equal(cleanBody('POST', trees, { base_tree: SHA_A, tree: [entry('.github/workflows/pages.yml')] }), null);
  assert.equal(cleanBody('POST', trees, { base_tree: SHA_A, tree: [entry('assets/js/admin.js')] }), null);
  assert.equal(cleanBody('POST', trees, { base_tree: SHA_A, tree: [{ ...entry('src/data/produits.json'), mode: '100755' }] }), null);
  assert.equal(cleanBody('POST', trees, { base_tree: SHA_A, tree: [entry('src/data/produits.json', null)] }), null);
  assert.equal(cleanBody('POST', trees, { tree: [entry('src/data/produits.json')] }), null);

  const commits = `${R}/git/commits`;
  assert.ok(cleanBody('POST', commits, { message: 'Catalogue', tree: SHA_A, parents: [SHA_B] }));
  assert.equal(cleanBody('POST', commits, { message: 'x', tree: SHA_A, parents: [SHA_B], author: { name: 'x' } }), null);
  assert.equal(cleanBody('POST', commits, { message: 'x', tree: SHA_A, parents: [SHA_A, SHA_B] }), null);

  const ref = `${R}/git/refs/heads/main`;
  assert.deepEqual(cleanBody('PATCH', ref, { sha: SHA_A }), { sha: SHA_A, force: false });
  assert.equal(cleanBody('PATCH', ref, { sha: SHA_A, force: true }), null);

  const blobs = `${R}/git/blobs`;
  assert.ok(cleanBody('POST', blobs, { content: 'aGk=', encoding: 'base64' }));
  assert.equal(cleanBody('POST', blobs, { content: 'x', encoding: 'base64', extra: 1 }), null);
});

test('configuration reports missing secret names, never values, and refuses the old public salt', async () => {
  assert.deepEqual(configProblems(env), []);
  const missing = configProblems({});
  assert.deepEqual(missing, ['ADMIN_PASSWORD_SALT', 'ADMIN_PASSWORD_HASH', 'SESSION_SECRET', 'GITHUB_TOKEN']);
  assert.match(configProblems({ ...env, ADMIN_PASSWORD_SALT: RETIRED_SALTS[0] }).join(), /ancien sel public/);
  const res = await worker.fetch(req('/api/admin/session'), { ...env, GITHUB_TOKEN: '' });
  assert.equal(res.status, 503);
  const text = await res.text();
  assert.match(text, /GITHUB_TOKEN/);
  for (const value of [env.SESSION_SECRET, env.ADMIN_PASSWORD_HASH, env.ADMIN_PASSWORD_SALT]) assert.ok(!text.includes(value));
});

test('login sets a short, httpOnly, same-site session cookie; wrong passwords are refused and rate-limited', async () => {
  resetLoginLimits();
  const session = await worker.fetch(req('/api/admin/session'), env);
  const params = await session.json();
  assert.deepEqual(params, { authenticated: false, salt, iterations: PASSWORD_ITERATIONS });

  const { res, set } = await login();
  assert.equal(res.status, 200);
  assert.match(set, new RegExp(`^${SESSION_COOKIE}=v1\\.`));
  assert.match(set, /; Path=\/api\/admin;/);
  assert.match(set, /HttpOnly/);
  assert.match(set, /Secure/);
  assert.match(set, /SameSite=Strict/);
  assert.doesNotMatch(await res.text(), new RegExp(goodProof.replace(/[+/=]/g, '.')));

  const bad = await login(proofFor('pas-le-bon'), '198.51.100.7');
  assert.equal(bad.res.status, 401);
  assert.equal(bad.set, '');
  assert.equal((await bad.res.json()).message, 'Mot de passe incorrect. Réessayez.');
  for (let i = 0; i < 4; i += 1) await login(proofFor(`faux-${i}`), '198.51.100.7');
  const blocked = await login(goodProof, '198.51.100.7');
  assert.equal(blocked.res.status, 429, 'five failures lock the IP, even with the right password');
  assert.equal((await login(goodProof, '192.0.2.1')).res.status, 200, 'other visitors are not affected');

  const limiter = { limit: async () => ({ success: false }) };
  const viaBinding = await worker.fetch(req('/api/admin/login', { method: 'POST', body: { proof: goodProof }, ip: '192.0.2.2' }), { ...env, LOGIN_LIMITER: limiter });
  assert.equal(viaBinding.status, 429);

  const malformed = await worker.fetch(req('/api/admin/login', { method: 'POST', body: { password: 'x' } }), env);
  assert.equal(malformed.status, 400);
  resetLoginLimits();
});

test('sessions are signed and expire after 12 hours', async () => {
  const now = Date.now();
  const value = await createSession(env, now);
  assert.equal(await verifySession(value, env, now), true);
  assert.equal(await verifySession(value, env, now + 12 * 3600 * 1000 + 1000), false);
  assert.equal(await verifySession(value, { ...env, SESSION_SECRET: randomBytes(32).toString('hex') }, now), false);
  const [v, exp, nonce, sig] = value.split('.');
  assert.equal(await verifySession([v, String(Number(exp) + 3600), nonce, sig].join('.'), env, now), false);
  assert.equal(await verifySession('', env, now), false);
});

test('cross-site requests are refused', async () => {
  const cases = [
    req('/api/admin/session', { header: false }),
    req('/api/admin/session', { site: 'cross-site' }),
    req('/api/admin/login', { method: 'POST', body: { proof: goodProof }, origin: 'https://evil.example' }),
    req('/api/admin/logout', { method: 'POST', origin: '' }),
    new Request('https://evil.example/api/admin/session', { headers: { 'X-Prumysl-Admin': '1' } }),
  ];
  for (const request of cases) assert.equal((await worker.fetch(request, env)).status, 403);
  // A CORS preflight never carries the custom header, so it is refused; other methods are not allowed.
  assert.equal((await worker.fetch(req('/api/admin/github/repos/slahmaid/pr', { method: 'OPTIONS', header: false, site: 'cross-site' }), env)).status, 403);
  assert.equal((await worker.fetch(req('/api/admin/github/repos/slahmaid/pr', { method: 'DELETE' }), env)).status, 405);
});

test('proxy needs a session, adds the token server-side and never returns it', async () => {
  resetLoginLimits();
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ full_name: 'slahmaid/pr' }), { status: 200, headers: { 'Content-Type': 'application/json', 'X-Secret-Header': 'nope' } });
  };
  await withFetch(fake, async () => {
    const anonymous = await worker.fetch(req('/api/admin/github/repos/slahmaid/pr'), env);
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).error, 'session');
    assert.equal(calls.length, 0);

    const { cookie } = await login();
    const res = await worker.fetch(req('/api/admin/github/repos/slahmaid/pr', { cookie }), env);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { full_name: 'slahmaid/pr' });
    assert.equal(res.headers.get('X-Secret-Header'), null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.github.com/repos/slahmaid/pr');
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${env.GITHUB_TOKEN}`);
    assert.equal(calls[0].init.headers['X-GitHub-Api-Version'], '2022-11-28');
    assert.equal(calls[0].init.headers.Accept, 'application/vnd.github+json');

    const other = await worker.fetch(req('/api/admin/github/user', { cookie }), env);
    assert.equal(other.status, 403);
    const force = await worker.fetch(req('/api/admin/github/repos/slahmaid/pr/git/refs/heads/main', { method: 'PATCH', cookie, body: { sha: SHA_A, force: true } }), env);
    assert.equal(force.status, 403);
    assert.equal(calls.length, 1, 'rejected requests never reach GitHub');

    const out = await worker.fetch(req('/api/admin/logout', { method: 'POST', cookie }), env);
    assert.match(out.headers.get('Set-Cookie'), /Max-Age=0/);
  });
});

test('GitHub errors keep their status for the admin page (conflicts, missing files)', async () => {
  resetLoginLimits();
  const { cookie } = await login();
  for (const status of [401, 403, 404, 409, 422]) {
    const fake = async () => new Response(JSON.stringify({ message: `gh ${status}`, documentation_url: 'x' }), { status, headers: { 'Content-Type': 'application/json' } });
    await withFetch(fake, async () => {
      const res = await worker.fetch(req('/api/admin/github/repos/slahmaid/pr/git/refs/heads/main', { method: 'PATCH', cookie, body: { sha: SHA_A } }), env);
      assert.equal(res.status, status);
      const data = await res.json();
      assert.equal(data.error, 'github');
      assert.equal(data.message, `gh ${status}`);
    });
  }
});
