// Envoie le dossier dist/ vers le document root de communekafountine.com (Hostinger), sans rien supprimer d'autre (dossier dev/ préservé).
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const token = process.env.HOSTINGER_API_TOKEN;
const username = process.env.HOSTINGER_USERNAME || 'u966150428';
const domain = process.env.HOSTINGER_DOMAIN || 'communekafountine.com';
if (!token) throw new Error('HOSTINGER_API_TOKEN manquant');

// Nouvelles tentatives : erreurs réseau (ETIMEDOUT, ECONNRESET…), 408, 429 et 5xx. Attentes croissantes.
const DELAYS = [10, 30, 60, 120].map((s) => s * 1000);
const REQUEST_TIMEOUT = 120_000;
class HttpError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
const retryable = (e) => !(e instanceof HttpError) || e.status === 408 || e.status === 429 || e.status >= 500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withRetry(label, fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= DELAYS.length || !retryable(e)) throw e;
      const why = e instanceof HttpError ? `HTTP ${e.status}` : e.cause?.code || e.code || e.name || e.message;
      console.warn(`${label} : échec (${why}), nouvelle tentative dans ${DELAYS[attempt] / 1000} s (${attempt + 2}/${DELAYS.length + 1})`);
      await sleep(DELAYS[attempt]);
    }
  }
}
const send = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT) });

const { url, auth_key, rest_auth_key } = await withRetry('upload-urls', async () => {
  const res = await send('https://developers.hostinger.com/api/hosting/v1/files/upload-urls', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ username, domain }),
  });
  if (!res.ok) throw new HttpError(`upload-urls: HTTP ${res.status} ${await res.text()}`, res.status);
  return res.json();
});
const base = url.replace(/\/$/, '') + (process.env.DEPLOY_PREFIX ? '/' + process.env.DEPLOY_PREFIX : '');
const headers = { 'X-Auth': auth_key, 'X-Auth-Rest': rest_auth_key, 'Tus-Resumable': '1.0.0' };

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const root = process.argv[2] || 'dist';
const files = walk(root).map((p) => ({ p, rel: relative(root, p).split(sep).join('/') }));
// index.html en dernier : le site reste cohérent pendant l'envoi
files.sort((a, b) => (a.rel === 'index.html') - (b.rel === 'index.html'));
const hashFile = files.findIndex((f) => f.rel === '.cms-hash');
if (hashFile >= 0) files.push(files.splice(hashFile, 1)[0]);

for (const f of files) {
  const body = readFileSync(f.p);
  const target = `${base}/${f.rel.split('/').map(encodeURIComponent).join('/')}?override=true`;
  // Création + envoi refaits ensemble à chaque tentative (override=true remplace le fichier).
  await withRetry(f.rel, async () => {
    const a = await send(target, { method: 'POST', headers: { ...headers, 'Upload-Length': String(body.length), 'Upload-Offset': '0' } });
    if (a.status !== 201) throw new HttpError(`création ${f.rel}: ${a.status}`, a.status);
    const b = await send(target, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': '0' }, body });
    if (b.status !== 204) throw new HttpError(`envoi ${f.rel}: ${b.status}`, b.status);
  });
}
console.log(`${files.length} fichiers déployés`);
