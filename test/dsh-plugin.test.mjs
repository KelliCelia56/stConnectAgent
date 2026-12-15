import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createInProcessDshAdapter, ensurePairToken, resolvePluginConfig, startPluginBridge } from '../dsh-plugin/adapter.mjs';
import { apply } from '../dsh-plugin/index.mjs';

async function tempConfig(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'stca-adapter-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { port: 0, jobsRoot: path.join(root, 'jobs'), stateRoot: path.join(root, 'state') };
}

test('Cordis values override bridge environment, with blank strings treated as unset', () => {
  const config = resolvePluginConfig({ port: 0, origins: 'http://localhost:9000', stateRoot: '',
    pairToken: '', enabled: false, maxUploadBytes: 100 },
  { STCA_PORT: '9001', STCA_STATE_ROOT: 'private-state', STCA_PAIR_TOKEN: 'synthetic' });
  assert.equal(config.port, 0);
  assert.deepEqual([...config.origins], ['http://localhost:9000']);
  assert.equal(config.stateRoot, path.resolve('private-state'));
  assert.equal(config.pairToken, 'synthetic');
  assert.equal(config.enabled, false);
  assert.equal(config.maxUploadBytes, 100);
  assert.deepEqual([...resolvePluginConfig({ origins: ['http://localhost:9000'] }, {}).origins], [...config.origins]);
  assert.equal(resolvePluginConfig({}, {}).enabled, true);
  assert.throws(() => resolvePluginConfig({ port: -1 }, {}), /numeric/);
});

test('pair token precedence, persistence, file validation and private directories', async t => {
  const config = await tempConfig(t);
  assert.equal((await ensurePairToken({ ...config, pairToken: 'config', envToken: 'env' })).source, 'config');
  assert.equal((await ensurePairToken({ ...config, envToken: 'env' })).source, 'env');
  const [first, second] = await Promise.all([ensurePairToken(config), ensurePairToken(config)]);
  assert.deepEqual([first.source, second.source].sort(), ['file', 'generated']);
  assert.ok(first.token === second.token);
  assert.match(first.token, /^[\w-]{32,128}$/);
  assert.ok((await readFile(first.tokenFile, 'utf8')).trim() === first.token);
  if (process.platform !== 'win32') {
    assert.equal((await stat(first.tokenFile)).mode & 0o777, 0o600);
    assert.equal((await stat(config.stateRoot)).mode & 0o777, 0o700);
  }
  await writeFile(first.tokenFile, 'invalid\n');
  await assert.rejects(ensurePairToken(config), /invalid-pair-token-file/);
  await assert.rejects(ensurePairToken({ ...config, stateRoot: path.join(config.jobsRoot, 'private') }), /unsafe-state-root/);
  const parent = path.dirname(config.stateRoot);
  await mkdir(path.join(parent, '.git'));
  await assert.rejects(ensurePairToken(config), /state-inside-git/);
});

test('in-process dispatch preserves controller receivers, signals and preset calls', async () => {
  const request = { sessionId: 'synthetic', preset: 'workspace-write', timeoutMs: 50 };
  let setCalls = 0;
  const ctx = { sessionController: {}, permissionPresets: {
    catalog: () => ({ options: ['workspace-write'] }),
    setPreset(value) { setCalls++; assert.equal(this, ctx.permissionPresets); assert.equal(value, request); }
  }, modelController: { catalog: () => ({ groups: ['synthetic'] }) } };
  const withSignal = ['prompt', 'wait', 'events', 'projections', 'state'];
  for (const method of [...withSignal, 'create', 'cancel', 'selectModel']) {
    ctx.sessionController[method] = function (value, signal) {
      assert.equal(this, ctx.sessionController);
      assert.equal(value, request);
      if (withSignal.includes(method)) {
        assert.ok(signal instanceof AbortSignal);
        signal.throwIfAborted();
      } else assert.equal(signal, undefined);
      return method;
    };
  }
  const dsh = createInProcessDshAdapter(ctx, { version: 'synthetic' });
  for (const method of Object.keys(ctx.sessionController)) assert.equal(await dsh.rpc('session/' + method, request), method);
  await dsh.rpc('permissionPresets/set', request);
  assert.equal(setCalls, 1);
  assert.deepEqual(await dsh.rpc('permissionPresets/catalog'), { options: ['workspace-write'] });
  assert.deepEqual(await dsh.listModels(), { groups: ['synthetic'], sharedInstanceWarning: true });
  assert.equal(dsh.status().version, 'synthetic');
  await assert.rejects(dsh.rpc('unknown'), { status: 502 });
  await assert.rejects(createInProcessDshAdapter({}).rpc('session/create'), { status: 502 });
  assert.deepEqual((await createInProcessDshAdapter({}).listModels()).groups, []);
});

test('plugin bridge serves authenticated HTTP and shuts down idempotently', async t => {
  const config = await tempConfig(t);
  const logs = [];
  const handle = await startPluginBridge({}, config, { env: {}, ecc: { probeEcc() { throw Error('unavailable'); } },
    logger: { info: (...values) => logs.push(values.join(' ')) } });
  t.after(handle.close);
  const token = (await readFile(handle.tokenFile, 'utf8')).trim();
  assert.equal(handle.tokenSource, 'generated');
  assert.ok(logs[0].includes(handle.endpoint) && logs[0].includes(handle.tokenFile));
  assert.ok(logs.every(log => !log.includes(token)));
  const origin = 'http://localhost:8000';
  const unauthorized = await fetch(handle.endpoint + '/v1/health', { headers: { origin } });
  assert.equal(unauthorized.status, 401);
  await unauthorized.body.cancel();
  const authorized = await fetch(handle.endpoint + '/v1/health', { headers: { origin, authorization: 'Bearer ' + token } });
  const health = await authorized.json();
  assert.equal(health.dsh.mode, 'in-process');
  assert.equal(health.dsh.ready, true);
  await Promise.all([handle.close(), handle.close()]);
  assert.equal(handle.server.listening, false);
  assert.equal((await startPluginBridge({}, { enabled: false }, { env: {} })).disabled, true);
});

test('plugin bridge starts cleanly without ECC and reports eccVersion null', async t => {
  const config = await tempConfig(t);
  const warnings = [];
  const handle = await startPluginBridge({}, config, {
    env: { ECC_BIN: path.join(config.stateRoot, 'missing-ecc.exe') },
    logger: { info() {}, warn: (...values) => warnings.push(values.join(' ')) }
  });
  t.after(handle.close);
  assert.ok(warnings.some(line => line.includes('ECC unavailable')));
  const token = (await readFile(handle.tokenFile, 'utf8')).trim();
  const res = await fetch(handle.endpoint + '/v1/health', {
    headers: { origin: 'http://localhost:8000', authorization: 'Bearer ' + token }
  });
  assert.equal(res.status, 200);
  const health = await res.json();
  assert.equal(health.ok, true);
  assert.equal(health.eccVersion, null);
  assert.equal(health.dsh.mode, 'in-process');
  assert.equal(health.dsh.ready, true);
});

test('Cordis effect registers a disposer synchronously', async () => {
  let dispose, failed = false;
  apply({ effect(register) { dispose = register(); },
    logger: { error() { failed = true; } } }, { enabled: false });
  assert.equal(typeof dispose, 'function');
  await dispose();
  assert.equal(failed, false);
});
