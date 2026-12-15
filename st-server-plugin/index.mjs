import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createSshTunnel, validateSshConfig } from './tunnel.mjs';

export const info = {
  id: 'st-connect-agent',
  name: 'stConnectAgent Bridge Proxy',
  description: 'Same-origin proxy and optional OpenSSH port-forward tunnel for the stConnectAgent DSH plugin.'
};

const loopback = '127.0.0.1';
const defaultOrigin = 'http://' + loopback + ':8000';
const defaultMaxUploadBytes = 30 * 1024 * 1024;
const envKeys = {
  mode: 'PROXY_MODE', sshHost: 'SSH_HOST', sshUser: 'SSH_USER', sshPort: 'SSH_PORT',
  identityFile: 'SSH_IDENTITY_FILE', strictHostKeyChecking: 'SSH_STRICT_HOST_KEY', sshBin: 'SSH_BIN',
  remotePort: 'REMOTE_PORT', localPort: 'LOCAL_PORT', forwardOrigin: 'FORWARD_ORIGIN',
  pairToken: 'PAIR_TOKEN', pairTokenFile: 'PAIR_TOKEN_FILE', maxUploadBytes: 'MAX_UPLOAD_BYTES'
};

export function loadProxyConfig({ env = process.env, configFile = new URL('./config.json', import.meta.url) } = {}) {
  let config = {};
  try { config = JSON.parse(readFileSync(configFile, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw Error('Cannot read proxy configuration');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('Invalid proxy configuration');
  for (const [key, suffix] of Object.entries(envKeys)) {
    const value = env['STCA_' + suffix];
    if (value !== undefined && value !== '') config[key] = value;
  }
  return normalizeConfig(config);
}

function normalizeConfig(raw) {
  const mode = raw.mode ?? (raw.sshHost ? 'ssh' : 'direct');
  if (!['ssh', 'direct'].includes(mode)) throw Error('Invalid proxy mode');
  const remotePort = Number(raw.remotePort ?? 17381);
  const maxUploadBytes = Number(raw.maxUploadBytes ?? defaultMaxUploadBytes);
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) throw Error('Invalid remotePort');
  if (!Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1) throw Error('Invalid maxUploadBytes');
  return { ...raw, ...(mode === 'ssh' && validateSshConfig(raw)), mode, remotePort, maxUploadBytes };
}

export function readServerPairToken(config) {
  if (typeof config.pairToken === 'string' && config.pairToken.trim()) return config.pairToken.trim();
  if (!config.pairTokenFile) return undefined;
  try {
    return readFileSync(config.pairTokenFile, 'utf8').trim() || undefined;
  } catch { return undefined; }
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function validPath(url) {
  if (typeof url !== 'string' || !url.startsWith('/v1/')) return false;
  try {
    const pathname = decodeURIComponent(url.split('?')[0]);
    return !/[\\\x00-\x20\x7f#]/.test(pathname) && !pathname.split('/').includes('..') &&
      !/[\x00-\x20\x7f#]/.test(url);
  } catch { return false; }
}

async function readBody(req, maxBytes) {
  let body;
  let size = 0;
  const tooLarge = () => Object.assign(Error('body-too-large'), { status: 413 });
  if (req.readableEnded && Buffer.isBuffer(req.body)) body = req.body;
  else if (req.body !== null && typeof req.body === 'object' && !Buffer.isBuffer(req.body))
    body = Buffer.from(JSON.stringify(req.body));
  else {
    if (+req.headers['content-length'] > maxBytes) throw tooLarge();
    const chunks = [];
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) throw tooLarge();
      chunks.push(bytes);
    }
    body = Buffer.concat(chunks, size);
  }
  if (body.length > maxBytes) throw tooLarge();
  return body;
}

export function createProxyRouterHandlers(rawConfig, { tunnelFactory = createSshTunnel } = {}) {
  const config = normalizeConfig(rawConfig);
  const tunnel = config.mode === 'ssh' ? tunnelFactory(config) : null;
  let closed = false;
  function status(_req, res) {
    const ssh = tunnel ? tunnel.status() : { state: 'disabled' };
    return json(res, 200, { ok: true, mode: config.mode, targetPort: config.remotePort,
      localPort: ssh.localPort ?? config.remotePort, hasServerToken: Boolean(readServerPairToken(config)), ssh });
  }
  async function reconnect(req, res) {
    if (closed) return json(res, 503, { error: 'proxy-stopped' });
    if (!tunnel) return json(res, 400, { error: 'ssh-tunnel-disabled' });
    try { await tunnel.reconnect(); }
    catch { return json(res, 502, { error: 'ssh-tunnel-unavailable' }); }
    return status(req, res);
  }
  async function proxyV1(req, res) {
    if (!validPath(req.url)) return json(res, 400, { error: 'invalid-path' });
    if (!['GET', 'POST', 'DELETE', 'OPTIONS'].includes(req.method))
      return json(res, 405, { error: 'method' });
    let body;
    try { body = await readBody(req, config.maxUploadBytes); }
    catch (error) { return json(res, error.status ?? 400, { error: error.status === 413 ? 'body-too-large' : 'invalid-body' }); }
    if (closed) return json(res, 503, { error: 'proxy-stopped' });
    let port = config.remotePort;
    if (tunnel) {
      try {
        await tunnel.start();
        port = tunnel.status().localPort;
        if (!port) throw Error();
      } catch { return json(res, 502, { error: 'ssh-tunnel-unavailable' }); }
    }
    if (closed) return json(res, 503, { error: 'proxy-stopped' });
    if (res.destroyed) return;
    const headers = { host: loopback + ':' + config.remotePort,
      origin: req.headers.origin || config.forwardOrigin || defaultOrigin };
    const serverToken = req.headers.authorization ? undefined : readServerPairToken(config);
    const authorization = req.headers.authorization || (serverToken && 'Bearer ' + serverToken);
    if (authorization) headers.authorization = authorization;
    for (const key of ['x-stca-user-scope', 'content-type']) {
      if (req.headers[key] !== undefined) headers[key] = req.headers[key];
    }
    if (body.length || req.headers['content-length'] !== undefined || req.method === 'POST')
      headers['content-length'] = body.length;
    if (body.length && !headers['content-type'] && req.body && !Buffer.isBuffer(req.body))
      headers['content-type'] = 'application/json';

    function upstreamError() {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else json(res, 502, { error: 'bridge-unavailable' });
    }
    try {
      const upstream = http.request({ hostname: loopback, port, method: req.method, path: req.url, headers }, reply => {
        const responseHeaders = { 'Cache-Control': 'no-store' };
        if (reply.headers['content-type']) responseHeaders['Content-Type'] = reply.headers['content-type'];
        reply.on('error', upstreamError);
        res.writeHead(reply.statusCode, responseHeaders);
        reply.pipe(res);
      });
      res.once('close', () => upstream.destroy());
      upstream.on('error', upstreamError);
      upstream.end(body);
    } catch { upstreamError(); }
  }
  return { status, reconnect, proxyV1, async close() { closed = true; await tunnel?.stop(); } };
}

let active;

export async function init(router, options) {
  await exit();
  active = createProxyRouterHandlers(loadProxyConfig(options), options);
  router.get('/status', active.status);
  router.post('/tunnel/reconnect', active.reconnect);
  router.all(/^\/v1(?:\/|$)/, active.proxyV1);
}

export async function exit() {
  const handlers = active;
  active = undefined;
  await handlers?.close();
}
