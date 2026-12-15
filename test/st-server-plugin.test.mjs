import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { allocateLoopbackPort, buildSshArgs, createSshTunnel, validateSshConfig } from '../st-server-plugin/tunnel.mjs';
import { createProxyRouterHandlers, exit, init, loadProxyConfig } from '../st-server-plugin/index.mjs';

const host = '127.0.0.1';
const origin = 'http://' + host + ':8000';

async function listen(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, host);
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return server.address().port;
}

async function fetchJson(port, route, options) {
  const res = await fetch('http://' + host + ':' + port + route, options);
  return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() };
}

test('SSH config validates destination and builds separate, non-shell arguments', () => {
  for (const sshHost of ['', '-option', 'some host', 'test\n', 'test\x7f'])
    assert.throws(() => validateSshConfig({ sshHost }), /sshHost/);
  for (const [key, value] of [['sshUser', '-bad'], ['sshPort', 0], ['remotePort', 65536], ['localPort', 1.1],
    ['strictHostKeyChecking', 'no'], ['identityFile', 'key\0'], ['sshBin', 'ssh\0']])
    assert.throws(() => validateSshConfig({ sshHost: 'example.invalid', [key]: value }), new RegExp(key));
  const cfg = validateSshConfig({ sshHost: 'example.invalid', sshUser: 'operator', sshPort: '2222',
    identityFile: 'private key', strictHostKeyChecking: 'accept-new' });
  assert.equal(cfg.localPort, 0);
  assert.equal(cfg.sshBin, 'ssh');
  assert.deepEqual(buildSshArgs(cfg, 12345), [
    '-N', '-T', '-o', 'ExitOnForwardFailure=yes', '-o', 'BatchMode=yes',
    '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
    '-o', 'StrictHostKeyChecking=accept-new', '-i', 'private key', '-p', '2222',
    '-L', host + ':12345:' + host + ':17381', 'operator@example.invalid'
  ]);
});

test('direct proxy handles streamed and parsed bodies, injects headers and hides credentials', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'stca-proxy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const token = randomBytes(32).toString('base64url');
  const pairTokenFile = path.join(root, 'pair-token');
  const configFile = path.join(root, 'config.json');
  await writeFile(pairTokenFile, token + '\n');
  await writeFile(configFile, JSON.stringify({ pairTokenFile, remotePort: 12345, maxUploadBytes: 64 }));
  const upstream = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.writeHead(201, { 'content-type': 'application/json', 'set-cookie': 'fixture=discard' });
    res.end(JSON.stringify({
      received: JSON.parse(Buffer.concat(chunks)),
      origin: req.headers.origin, host: req.headers.host, scope: req.headers['x-stca-user-scope'],
      serverCredential: req.headers.authorization === 'Bearer ' + token,
      clientCredential: req.headers.authorization === 'Bearer synthetic-client',
      cookieForwarded: Boolean(req.headers.cookie)
    }));
  });
  const config = loadProxyConfig({ configFile, env: { STCA_REMOTE_PORT: String(upstream) } });
  const handlers = createProxyRouterHandlers(config);
  const proxy = await listen(t, async (req, res) => {
    if (req.url === '/status') return handlers.status(req, res);
    if (req.url === '/tunnel/reconnect') return handlers.reconnect(req, res);
    if (req.url === '/v1/object' || req.url === '/v1/buffer') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      req.body = req.url.endsWith('object') ? JSON.parse(body) : body;
    }
    return handlers.proxyV1(req, res);
  });
  const payload = { message: 'hello' };
  for (const route of ['/v1/raw', '/v1/object', '/v1/buffer']) {
    const clientCredential = route.endsWith('buffer');
    const response = await fetchJson(proxy, route, { method: 'POST', body: JSON.stringify(payload), headers: {
      'content-type': 'application/json', 'x-stca-user-scope': 'fixture', cookie: 'fixture=discard',
      ...(clientCredential && { authorization: 'Bearer synthetic-client' })
    } });
    assert.deepEqual(response, { status: 201, cache: 'no-store', body: {
      received: payload, origin, host: host + ':' + upstream, scope: 'fixture', serverCredential: !clientCredential,
      clientCredential, cookieForwarded: false
    } });
  }
  const status = await fetchJson(proxy, '/status');
  assert.deepEqual(status.body, { ok: true, mode: 'direct', targetPort: upstream,
    localPort: upstream, hasServerToken: true, ssh: { state: 'disabled' } });
  assert.ok(!JSON.stringify(status).includes(token) && !JSON.stringify(status).includes(pairTokenFile));
  assert.equal((await fetchJson(proxy, '/tunnel/reconnect', { method: 'POST' })).status, 400);
  assert.equal((await fetchJson(proxy, '/v1/%2e%2e%2foutside')).status, 400);
  assert.equal((await fetchJson(proxy, '/v1/raw', { method: 'PUT' })).status, 405);
  assert.equal((await fetchJson(proxy, '/v1/raw', { method: 'POST', body: 'x'.repeat(65) })).status, 413);
});

const forwarder = `
const net = require('node:net');
const args = process.argv.slice(1);
const [host, local, remoteHost, remote] = args[args.indexOf('-L') + 1].split(':');
net.createServer(client => {
  const upstream = net.connect(Number(remote), remoteHost);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.pipe(upstream).pipe(client);
}).listen(Number(local), host);
`;

test('SSH mode uses a real loopback forwarder, rewrites Host and cleans up on exit', { timeout: 15000 }, async t => {
  const remotePort = await listen(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ host: req.headers.host }));
  });
  const localPort = await allocateLoopbackPort();
  assert.notEqual(localPort, remotePort);
  let sshChild, tunnel;
  let children = 0;
  const states = new EventEmitter();
  t.after(exit);
  const routes = {};
  const router = { get: (_path, handler) => { routes.status = handler; },
    post: (_path, handler) => { routes.reconnect = handler; },
    all: (_path, handler) => { routes.proxy = handler; } };
  await init(router, {
    configFile: path.join(tmpdir(), 'stca-absent-' + randomBytes(12).toString('hex')),
    env: { STCA_SSH_HOST: 'example.invalid', STCA_SSH_BIN: process.execPath,
      STCA_REMOTE_PORT: String(remotePort), STCA_LOCAL_PORT: String(localPort) },
    tunnelFactory(config) {
      tunnel = createSshTunnel(config, { onStateChange: ({ state }) => states.emit(state), spawnFn(bin, args, options) {
        assert.equal(bin, process.execPath);
        assert.equal(options.shell, false);
        assert.equal(options.windowsHide, true);
        children++;
        return sshChild = spawn(bin, ['-e', forwarder, '--', ...args], options);
      } });
      return tunnel;
    }
  });
  const proxy = await listen(t, (req, res) =>
    (req.url === '/status' ? routes.status : req.url === '/tunnel/reconnect' ? routes.reconnect : routes.proxy)(req, res));
  const results = await Promise.all([fetchJson(proxy, '/v1/health'), fetchJson(proxy, '/v1/health')]);
  for (const result of results) assert.equal(result.body.host, host + ':' + remotePort);
  assert.equal(children, 1);
  const status = (await fetchJson(proxy, '/status')).body;
  assert.equal(status.ssh.state, 'connected');
  assert.equal(status.localPort, localPort);
  const firstChild = sshChild;
  const reconnected = await fetchJson(proxy, '/tunnel/reconnect', { method: 'POST' });
  assert.equal(reconnected.body.ssh.reconnectCount, 1);
  assert.equal(children, 2);
  assert.ok(firstChild.exitCode !== null || firstChild.signalCode !== null);
  const disconnected = once(states, 'disconnected');
  const connected = once(states, 'connected');
  sshChild.kill();
  await disconnected;
  assert.equal(tunnel.status().lastError, 'SSH process exited');
  assert.equal((await fetchJson(proxy, '/v1/health')).status, 502);
  await connected;
  assert.equal(tunnel.status().reconnectCount, 2);
  assert.equal(children, 3);
  await exit();
  assert.ok(sshChild.exitCode !== null || sshChild.signalCode !== null);
  assert.equal(tunnel.status().localPort, 0);
  assert.equal(tunnel.status().state, 'disconnected');
  await assert.rejects(fetch('http://' + host + ':' + localPort));
});
