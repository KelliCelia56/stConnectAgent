import { timingSafeEqual } from 'node:crypto';

export const loopback = [127, 0, 0, 1].join('.');
export const DEFAULT_ORIGINS = Object.freeze([
  'http://' + loopback + ':8000',
  'http://localhost:8000',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
]);
export function fail(status, message) {
  throw Object.assign(new Error(message), { status, publicError: message });
}

export function parseAllowedOrigins(raw) {
  const items = typeof raw === 'string' ? raw.split(',') : [...raw];
  if (!items.length) throw Error('Missing origins');
  return new Set(items.map(item => {
    const origin = item.trim();
    if (origin === 'tauri://localhost') return origin;
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) throw Error('Invalid origin');
    return origin;
  }));
}

export function createBearerChecker(token) {
  if (typeof token !== 'string' || !token.trim()) throw Error('Missing pairing credential');
  const expected = Buffer.from('Bearer ' + token);
  return header => {
    const actual = Buffer.from(header ?? '');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };
}

export function checkLoopbackRequest(req, port, allowedOrigins) {
  const { host, origin } = req.headers;
  if (host !== loopback + ':' + port) fail(403, 'origin');
  if (origin !== undefined) {
    if (!origin || !allowedOrigins.has(origin)) fail(403, 'origin');
    return origin;
  }
  const proxyOrigin = req.headers['x-stca-origin'];
  const browserHeader = req.headers['sec-fetch-site'] || req.headers['sec-fetch-mode'] ||
    req.headers['sec-fetch-dest'] || req.headers.referer;
  if (req.method !== 'OPTIONS' && req.headers.authorization &&
      typeof proxyOrigin === 'string' && allowedOrigins.has(proxyOrigin) && !browserHeader) {
    return null;
  }
  fail(403, 'origin');
}

export function applySecurityHeaders(res, origin) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Origin');
  if (!origin) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-stca-user-scope');
  if (res.req?.headers['access-control-request-private-network'] === 'true')
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

export async function readJsonBody(req, { maxBytes = 262144, exactKeys } = {}) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    fail(415, 'expected-json');
  if (+req.headers['content-length'] > maxBytes) fail(413, 'body-too-large');
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if ((size += chunk.length) > maxBytes) fail(413, 'body-too-large');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { fail(400, 'invalid-json'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      (exactKeys && (Object.keys(body).length !== exactKeys.length ||
        exactKeys.some(k => !Object.hasOwn(body, k))))) fail(400, 'invalid-body');
  return body;
}

export function redactSecrets(text, secrets = []) {
  let result = String(text);
  for (const secret of secrets.filter(Boolean).sort((a,b) => b.length - a.length))
    result = result.replaceAll(secret, '[redacted]');
  return result.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/((?:cookie|token|api[_-]?key|authorization|\.dsh-web-url)["']?\s*[:=]\s*).*/gi, '$1[redacted]');
}

export function projectMessages(messages) {
  if (!Array.isArray(messages)) fail(400, 'invalid-messages');
  return messages.map(({ message_id, name, role, message }) => {
    if (![name, role, message].every(v => typeof v === 'string') ||
        !(typeof message_id === 'string' || Number.isSafeInteger(message_id))) fail(400, 'invalid-message');
    return { message_id, name, role, message };
  });
}
