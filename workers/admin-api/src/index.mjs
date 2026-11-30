// Prumysl catalogue admin API: a Cloudflare Worker on prumysl.ma/api/admin*.
//
// The browser never sees a GitHub token. It proves it knows the admin password,
// receives a short httpOnly session cookie, then asks this Worker to talk to
// GitHub for it. The Worker only forwards the few GitHub requests the admin page
// needs, only for slahmaid/pr on main, and adds the token itself.
//
// Secrets (Cloudflare → Worker → Settings → Variables and Secrets, type Secret):
//   ADMIN_PASSWORD_SALT  base64, 16 random bytes        (from make-secrets.mjs)
//   ADMIN_PASSWORD_HASH  base64, SHA-256 of the proof   (from make-secrets.mjs)
//   SESSION_SECRET       long random string             (from make-secrets.mjs)
//   GITHUB_TOKEN         fine-grained token, slahmaid/pr only:
//                        Contents read and write, Actions read-only
// Values never go in this file, in wrangler.jsonc, or in git.
//
// Password check: the browser derives proof = PBKDF2-HMAC-SHA256(password, salt,
// 210000 iterations, 32 bytes) and sends only that proof. The Worker compares
// SHA-256(proof) with ADMIN_PASSWORD_HASH in constant time. Deployed Workers
// refuse PBKDF2 above 100000 iterations, so the slow step runs in the browser;
// a leaked ADMIN_PASSWORD_HASH still costs 210000 iterations per guess.

export const OWNER = 'slahmaid';
export const REPO = 'pr';
export const BRANCH = 'main';
export const DATA_PATH = 'src/data/produits.json';
export const PASSWORD_ITERATIONS = 210000;
export const PREFIX = '/api/admin';
export const SESSION_COOKIE = '__Secure-prumysl_admin';
export const SESSION_SECONDS = 12 * 60 * 60;
// The salt of the old in-page gate is public (it shipped in admin.js). Never reuse it.
export const RETIRED_SALTS = ['LWkGeEr1D15altdBheW/xg=='];

const REPO_PATH = `/repos/${OWNER}/${REPO}`;
const GITHUB_API = 'https://api.github.com';
const DEFAULT_ORIGIN = 'https://prumysl.ma';
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const IMAGE_PATH = /^assets\/img\/produits\/[a-z0-9][a-z0-9-]{0,80}\.webp$/;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

/* ------------------------------------------------------------ helpers */

function json(status, data, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extra,
    },
  });
}

const fail = (status, error, message, extra) => json(status, { error, message }, extra);

function base64ToBytes(value) {
  const bin = atob(String(value));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64Url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(value) {
  const b64 = String(value).replace(/-/g, '+').replace(/_/g, '/');
  return base64ToBytes(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
}

// Constant-time comparison: always walks the full expected length.
export function sameBytes(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i += 1) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}

function decodeB64(value, length) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  try {
    const bytes = base64ToBytes(value);
    return length && bytes.length !== length ? null : bytes;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ configuration */

// Returns the names of missing or unusable secrets. Never returns values.
export function configProblems(env = {}) {
  const problems = [];
  const salt = decodeB64(env.ADMIN_PASSWORD_SALT, 16);
  if (!salt) problems.push('ADMIN_PASSWORD_SALT');
  else if (RETIRED_SALTS.includes(env.ADMIN_PASSWORD_SALT)) problems.push('ADMIN_PASSWORD_SALT (ancien sel public)');
  if (!decodeB64(env.ADMIN_PASSWORD_HASH, 32)) problems.push('ADMIN_PASSWORD_HASH');
  if (typeof env.SESSION_SECRET !== 'string' || env.SESSION_SECRET.length < 32) problems.push('SESSION_SECRET');
  if (typeof env.GITHUB_TOKEN !== 'string' || env.GITHUB_TOKEN.length < 20) problems.push('GITHUB_TOKEN');
  return problems;
}

function allowedOrigin(env) {
  return String(env.ALLOWED_ORIGIN || DEFAULT_ORIGIN).replace(/\/+$/, '');
}

/* ------------------------------------------------------------ same-origin guard */

// Same-origin only. Cross-site pages cannot add X-Prumysl-Admin without a CORS
// preflight, and this Worker never answers one. SameSite=Strict covers the cookie.
export function originProblem(request, env) {
  const allowed = allowedOrigin(env);
  const url = new URL(request.url);
  if (url.protocol !== 'https:') return 'https obligatoire';
  if (url.origin !== allowed) return 'origine refusée';
  const origin = request.headers.get('Origin');
  if (origin && origin !== allowed) return 'origine refusée';
  if (!origin && request.method !== 'GET') return 'origine manquante';
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin') return 'origine refusée';
  if (request.headers.get('X-Prumysl-Admin') !== '1') return 'en-tête manquant';
  return '';
}

/* ------------------------------------------------------------ sessions */

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function createSession(env, now = Date.now()) {
  const exp = Math.floor(now / 1000) + SESSION_SECONDS;
  const nonce = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const body = `v1.${exp}.${nonce}`;
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env.SESSION_SECRET), new TextEncoder().encode(body)));
  return `${body}.${bytesToBase64Url(sig)}`;
}

export async function verifySession(value, env, now = Date.now()) {
  if (typeof value !== 'string' || value.length > 200) return false;
  const parts = value.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1' || !/^\d{1,12}$/.test(parts[1])) return false;
  const exp = Number(parts[1]);
  if (exp * 1000 <= now || exp * 1000 > now + SESSION_SECONDS * 1000 + 60000) return false;
  let sig;
  try {
    sig = base64UrlToBytes(parts[3]);
  } catch {
    return false;
  }
  return crypto.subtle.verify('HMAC', await hmacKey(env.SESSION_SECRET), sig, new TextEncoder().encode(parts.slice(0, 3).join('.')));
}

function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

// No Max-Age: the cookie also ends when the browser closes. The signed expiry caps it at 12 hours.
const sessionCookie = (value) => `${SESSION_COOKIE}=${value}; Path=${PREFIX}; HttpOnly; Secure; SameSite=Strict`;
const clearedCookie = () => `${SESSION_COOKIE}=; Path=${PREFIX}; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

async function hasSession(request, env) {
  return verifySession(readCookie(request, SESSION_COOKIE), env);
}

/* ------------------------------------------------------------ login rate limit */

const failures = new Map();

export function resetLoginLimits() {
  failures.clear();
}

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'inconnue';
}

function tooManyFailures(ip, now = Date.now()) {
  const entry = failures.get(ip);
  if (!entry) return false;
  if (now - entry.first > FAILURE_WINDOW_MS) {
    failures.delete(ip);
    return false;
  }
  return entry.count >= MAX_FAILURES;
}

function recordFailure(ip, now = Date.now()) {
  if (failures.size > 5000) failures.clear();
  const entry = failures.get(ip);
  if (!entry || now - entry.first > FAILURE_WINDOW_MS) failures.set(ip, { first: now, count: 1 });
  else entry.count += 1;
}

async function limited(request, env) {
  const ip = clientIp(request);
  if (tooManyFailures(ip)) return true;
  // Optional Cloudflare rate limiting binding (wrangler.jsonc "ratelimits").
  if (env.LOGIN_LIMITER && typeof env.LOGIN_LIMITER.limit === 'function') {
    const { success } = await env.LOGIN_LIMITER.limit({ key: `login:${ip}` });
    if (!success) return true;
  }
  return false;
}

/* ------------------------------------------------------------ GitHub allowlist */

function onlyParams(search, rules) {
  const params = new URLSearchParams(search);
  const seen = new Set();
  for (const [key, value] of params) {
    if (seen.has(key) || !rules[key] || !rules[key](value)) return null;
    seen.add(key);
  }
  return params;
}

const noQuery = (search) => (search === '' || search === '?' ? new URLSearchParams() : null);

// Decides whether a browser request may reach GitHub. `target` is the part after
// /api/admin/github, with its query string. Returns { path, query } or null.
export function allowGithubRequest(method, target) {
  if (typeof target !== 'string' || !target.startsWith(`${REPO_PATH}`)) return null;
  if (/[%\\]|\/\/|\/\.{1,2}(\/|$|\?)/.test(target)) return null;
  const q = target.indexOf('?');
  const path = q === -1 ? target : target.slice(0, q);
  const search = q === -1 ? '' : target.slice(q);
  const rest = path.slice(REPO_PATH.length);
  let params = null;

  if (method === 'GET') {
    if (rest === '') params = noQuery(search);
    else if (rest.startsWith('/contents/')) {
      const file = rest.slice('/contents/'.length);
      if (file === DATA_PATH || IMAGE_PATH.test(file)) params = onlyParams(search, { ref: (v) => v === BRANCH });
    } else if (/^\/git\/blobs\/[0-9a-f]+$/.test(rest) && SHA.test(rest.slice('/git/blobs/'.length))) params = noQuery(search);
    else if (rest === `/git/ref/heads/${BRANCH}`) params = noQuery(search);
    else if (/^\/git\/commits\/[0-9a-f]+$/.test(rest) && SHA.test(rest.slice('/git/commits/'.length))) params = noQuery(search);
    else if (/^\/git\/trees\/[0-9a-f]+$/.test(rest) && SHA.test(rest.slice('/git/trees/'.length))) {
      params = onlyParams(search, { recursive: (v) => v === '1' });
    } else if (rest === '/actions/runs') {
      params = onlyParams(search, {
        head_sha: (v) => SHA.test(v),
        per_page: (v) => /^(?:[1-9]|10)$/.test(v),
      });
      if (params && !params.has('head_sha')) params = null;
    }
  } else if (method === 'POST') {
    if (rest === '/git/blobs' || rest === '/git/trees' || rest === '/git/commits') params = noQuery(search);
  } else if (method === 'PATCH') {
    if (rest === `/git/refs/heads/${BRANCH}`) params = noQuery(search);
  }
  if (!params) return null;
  const query = params.toString();
  return { path, query: query ? `?${query}` : '' };
}

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (obj, keys) => Object.keys(obj).every((k) => keys.includes(k));

// Write bodies are rebuilt from checked fields, so the Worker can only ever change
// the catalogue file and product photos on main, without force-pushing.
export function cleanBody(method, path, body) {
  const rest = path.slice(REPO_PATH.length);
  if (!isObject(body)) return null;
  if (method === 'POST' && rest === '/git/blobs') {
    if (!onlyKeys(body, ['content', 'encoding']) || typeof body.content !== 'string') return null;
    if (body.encoding !== 'base64' && body.encoding !== 'utf-8') return null;
    return { content: body.content, encoding: body.encoding };
  }
  if (method === 'POST' && rest === '/git/trees') {
    if (!onlyKeys(body, ['base_tree', 'tree']) || !SHA.test(body.base_tree || '')) return null;
    if (!Array.isArray(body.tree) || body.tree.length < 1 || body.tree.length > 500) return null;
    const tree = [];
    for (const entry of body.tree) {
      if (!isObject(entry) || !onlyKeys(entry, ['path', 'mode', 'type', 'sha'])) return null;
      if (entry.path !== DATA_PATH && !IMAGE_PATH.test(entry.path || '')) return null;
      if (entry.mode !== '100644' || entry.type !== 'blob') return null;
      if (entry.sha !== null && !SHA.test(entry.sha || '')) return null;
      if (entry.sha === null && entry.path === DATA_PATH) return null;
      tree.push({ path: entry.path, mode: '100644', type: 'blob', sha: entry.sha });
    }
    return { base_tree: body.base_tree, tree };
  }
  if (method === 'POST' && rest === '/git/commits') {
    if (!onlyKeys(body, ['message', 'tree', 'parents'])) return null;
    if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 4000) return null;
    if (!SHA.test(body.tree || '') || !Array.isArray(body.parents) || body.parents.length !== 1 || !SHA.test(body.parents[0] || '')) return null;
    return { message: body.message, tree: body.tree, parents: [body.parents[0]] };
  }
  if (method === 'PATCH' && rest === `/git/refs/heads/${BRANCH}`) {
    if (!onlyKeys(body, ['sha', 'force']) || !SHA.test(body.sha || '')) return null;
    if (body.force !== undefined && body.force !== false) return null;
    return { sha: body.sha, force: false };
  }
  return null;
}

async function readJsonBody(request) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY_BYTES) return { tooLarge: true };
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return { tooLarge: true };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { value: undefined };
  }
}

/* ------------------------------------------------------------ routes */

async function handleSession(request, env) {
  return json(200, {
    authenticated: await hasSession(request, env),
    salt: env.ADMIN_PASSWORD_SALT,
    iterations: PASSWORD_ITERATIONS,
  });
}

async function handleLogin(request, env) {
  if (await limited(request, env)) {
    return fail(429, 'limit', 'Trop d’essais. Attendez quelques minutes, puis réessayez.', { 'Retry-After': '900' });
  }
  const { value, tooLarge } = await readJsonBody(request);
  const proof = !tooLarge && isObject(value) ? decodeB64(value.proof, 32) : null;
  if (!proof) return fail(400, 'request', 'Requête de connexion invalide.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', proof));
  if (!sameBytes(digest, base64ToBytes(env.ADMIN_PASSWORD_HASH))) {
    recordFailure(clientIp(request));
    return fail(401, 'password', 'Mot de passe incorrect. Réessayez.');
  }
  failures.delete(clientIp(request));
  return json(200, { authenticated: true }, { 'Set-Cookie': sessionCookie(await createSession(env)) });
}

async function handleGithub(request, env, target) {
  if (!(await hasSession(request, env))) {
    return fail(401, 'session', 'Session expirée. Saisissez de nouveau le mot de passe.', { 'Set-Cookie': clearedCookie() });
  }
  const allowed = allowGithubRequest(request.method, target);
  if (!allowed) return fail(403, 'forbidden', 'Requête non autorisée par le serveur d’administration.');
  let body;
  if (request.method !== 'GET') {
    const parsed = await readJsonBody(request);
    if (parsed.tooLarge) return fail(413, 'too_large', 'Envoi trop volumineux.');
    body = cleanBody(request.method, allowed.path, parsed.value);
    if (!body) return fail(403, 'forbidden', 'Contenu non autorisé par le serveur d’administration.');
  }
  let upstream;
  try {
    upstream = await fetch(`${GITHUB_API}${allowed.path}${allowed.query}`, {
      method: request.method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'prumysl-admin-worker',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return fail(502, 'upstream', 'GitHub ne répond pas. Réessayez dans un instant.');
  }
  const text = await upstream.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = { message: 'Réponse GitHub illisible.' }; }
  }
  if (!upstream.ok) {
    // Only GitHub's own message and docs link: never headers, never the token.
    const message = data && typeof data.message === 'string' ? data.message.slice(0, 300) : '';
    return json(upstream.status, { error: 'github', message }, { 'X-Prumysl-Upstream': 'github' });
  }
  return json(upstream.status, data, { 'X-Prumysl-Upstream': 'github' });
}

export async function handle(request, env = {}) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== PREFIX && !path.startsWith(`${PREFIX}/`)) return fail(404, 'not_found', 'Introuvable.');
  const blocked = originProblem(request, env);
  if (blocked) return fail(403, 'origin', `Requête refusée (${blocked}).`);
  const problems = configProblems(env);
  if (problems.length) {
    // Secret names only, never values.
    return fail(503, 'config', `Administration pas encore configurée. Secrets à vérifier : ${problems.join(', ')}.`);
  }
  const route = path.slice(PREFIX.length);
  if (route === '/session' && request.method === 'GET') return handleSession(request, env);
  if (route === '/login' && request.method === 'POST') return handleLogin(request, env);
  if (route === '/logout' && request.method === 'POST') {
    return json(200, { authenticated: false }, { 'Set-Cookie': clearedCookie() });
  }
  if (route.startsWith('/github/')) {
    if (!['GET', 'POST', 'PATCH'].includes(request.method)) return fail(405, 'method', 'Méthode refusée.');
    return handleGithub(request, env, `${route.slice('/github'.length)}${url.search}`);
  }
  return fail(404, 'not_found', 'Introuvable.');
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch {
      return fail(500, 'server', 'Erreur du serveur d’administration.');
    }
  },
};
