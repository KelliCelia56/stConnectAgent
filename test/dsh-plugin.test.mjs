import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { resolveJobStorage } from '../bridge/storage.mjs';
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
  assert.ok(resolvePluginConfig({}, {}).origins.has('http://tauri.localhost'));
  assert.ok(resolvePluginConfig({}, {}).origins.has('https://tauri.localhost'));
  assert.ok(resolvePluginConfig({}, {}).origins.has('tauri://localhost'));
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

test('Android chooses a writable bind mount and keeps the token outside it', async t => {
  const { stateRoot } = await tempConfig(t);
  const home = await realpath(path.dirname(stateRoot));
  const mount = path.join(home, 'sdcard');
  await mkdir(mount);
  const missing = path.join(home, 'not-mounted');
  const config = resolvePluginConfig({ stateRoot }, {});
  const options = { platform: 'android', home, sharedRoots: [missing, mount] };
  const storage = await resolveJobStorage(config, options);
  assert.equal(storage.storageMode, 'shared');
  assert.equal(storage.androidStorageRoot, mount);
  assert.equal(storage.jobsRoot, path.join(mount, 'charactercards', 'stConnectAgent', 'jobs'));
  assert.deepEqual(await readdir(storage.jobsRoot), []);
  await assert.rejects(stat(missing), { code: 'ENOENT' });
  const { tokenFile } = await ensurePairToken({ ...config, ...storage });
  assert.equal(tokenFile, path.join(stateRoot, 'pair-token'));
  assert.equal((await resolveJobStorage({ ...config, androidStorageRoot: mount }, options)).jobsRoot, storage.jobsRoot);
});

test('EACCES and a stale Android mount fall back to HOME, without hiding existing HOME jobs on restart', async t => {
  const { stateRoot } = await tempConfig(t);
  const home = await realpath(path.dirname(stateRoot));
  const roots = ['primary', 'sdcard'].map(name => path.join(home, name));
  for (const dir of roots) await mkdir(dir);
  const config = resolvePluginConfig({ stateRoot }, {});
  const options = { platform: 'android', home, sharedRoots: roots };
  const attempted = [];
  const result = await resolveJobStorage(config, { ...options, probe: async dir => {
    attempted.push(dir);
    const code = ['EACCES', 'ENOTCONN'][attempted.length - 1];
    if (code) throw Object.assign(Error(code), { code });
  } });
  assert.equal(attempted.length, 3);
  assert.equal(result.storageMode, 'home');
  assert.equal(result.jobsRoot, path.join(home, 'charactercards', 'stConnectAgent', 'jobs'));
  assert.equal(result.androidStorageRoot, undefined);
  await mkdir(path.join(result.jobsRoot, 'stca-synthetic'), { recursive: true });
  assert.deepEqual(await resolveJobStorage(config, options), result);
  assert.deepEqual(await readdir(result.jobsRoot), ['stca-synthetic']);
});

test('Ubuntu on Android uses its own HOME and keeps explicit job directories authoritative', async t => {
  const { stateRoot, jobsRoot } = await tempConfig(t);
  const env = { ANDROID_ROOT: '/system', ANDROID_DATA: '/data' };
  const home = path.join(path.dirname(stateRoot), 'uroot');
  const options = { platform: 'linux', home, env, sharedRoots: [] };
  const config = resolvePluginConfig({}, env);
  const storage = await resolveJobStorage(config, options);
  assert.equal(storage.jobsRoot, path.join(home, 'charactercards', 'stConnectAgent', 'jobs'));
  assert.deepEqual(await resolveJobStorage(config, { ...options, env: {} }), {});
  assert.deepEqual(await resolveJobStorage(config, { ...options, platform: 'win32' }), {});
  const envConfig = resolvePluginConfig({ jobsRoot: '' }, { ...env, STCA_JOBS_ROOT: jobsRoot });
  assert.equal((await resolveJobStorage(envConfig, options)).jobsRoot, jobsRoot);
  const override = resolvePluginConfig({ jobsRoot: path.join(home, 'custom') }, { STCA_JOBS_ROOT: jobsRoot });
  const denied = async () => { throw Object.assign(Error('denied'), { code: 'EACCES' }); };
  await assert.rejects(resolveJobStorage(override, { ...options, platform: 'android', probe: denied }), { code: 'EACCES' });
  assert.equal((await resolveJobStorage(override, options)).jobsRoot, override.jobsRoot);
});

test('Termux and PRoot translate both directions between shared paths without changing the subtree', async t => {
  const { stateRoot } = await tempConfig(t);
  const home = await realpath(path.dirname(stateRoot));
  const roots = [path.join(home, 'storage', 'emulated', '0'), path.join(home, 'sdcard')];
  for (const root of roots) await mkdir(root, { recursive: true });
  for (const platform of ['android', 'linux']) {
    const env = { ANDROID_ROOT: '/system', ANDROID_DATA: '/data' };
    for (const requested of roots) {
      const usable = roots.find(root => root !== requested);
      const config = resolvePluginConfig({
        jobsRoot: path.join(requested, '卡片', 'my jobs'),
        skillsDir: path.join(requested, 'skills'),
      }, env);
      const options = { platform, env, home, sharedRoots: roots, probe: async dir => {
        if (dir.startsWith(requested + path.sep)) throw Object.assign(Error('offline'), { code: 'ENOTCONN' });
      } };
      const chosen = await resolveJobStorage(config, options);
      assert.equal(chosen.jobsRoot, path.join(usable, '卡片', 'my jobs'));
      assert.equal(chosen.androidStorageRoot, usable);
      assert.equal(chosen.skillsDir, path.join(usable, 'skills'));
      await assert.rejects(resolveJobStorage(config, { ...options, sharedRoots: [requested] }), { code: 'ENOTCONN' });
      const other = requested + '-other';
      assert.equal((await resolveJobStorage({ ...config, jobsRoot: other }, options)).jobsRoot, other);
    }
  }
});

test('an old DSH controller cannot report a ready bridge without the required permission and turn APIs', async t => {
  const config = await tempConfig(t);
  for (const ctx of [{ sessionController: { page() {}, follow() {} } }, { permissionPresets: { set() {} } }]) {
    await assert.rejects(startPluginBridge(ctx, config, { env: {} }), /incompatible-dsh-api/);
  }
  await assert.rejects(stat(config.stateRoot), { code: 'ENOENT' });
});

test('two DSH instances get distinct default endpoints, while explicit ports stay pinned', async t => {
  const a = await tempConfig(t), b = await tempConfig(t);
  const opts = { env: {}, ecc: { probeEcc: () => null }, logger: { info() {} } };
  const first = await startPluginBridge({}, { ...a, port: undefined }, opts);
  t.after(first.close);
  const second = await startPluginBridge({}, { ...b, port: undefined }, opts);
  t.after(second.close);
  assert.notEqual(second.port, first.port);
  assert.notEqual(second.pairToken, first.pairToken);
  await assert.rejects(startPluginBridge({}, { ...b, port: first.port }, opts), { code: 'EADDRINUSE' });
  const env = { STCA_PORT: String(first.port) };
  await assert.rejects(startPluginBridge({}, { ...b, port: undefined }, { ...opts, env }), { code: 'EADDRINUSE' });
  const headers = { origin: 'http://localhost:8000', authorization: 'Bearer ' + second.pairToken };
  const health = await fetch(second.endpoint + '/v1/health', { headers });
  assert.equal((await health.json()).jobsRoot, b.jobsRoot);
  const other = await fetch(first.endpoint + '/v1/health', { headers });
  assert.equal(other.status, 401);
  await other.body.cancel();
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

test('in-process adapter wraps workspaceRegistry, workspaceController, and directoryPicker', async () => {
  const created = [];
  const existing = { id: 'ws-1', path: '/tmp/existing', title: 'Existing', sessionIds: ['s1', 's2'] };
  const registry = {
    list: () => [existing],
    resolveByPath: async p => p === existing.path ? existing : undefined,
    create: async p => {
      const ws = { id: 'ws-new', path: p, title: path.basename(p), sessionIds: [] };
      created.push(ws);
      return ws;
    }
  };
  const browseAdapter = createInProcessDshAdapter({
    workspaceRegistry: registry,
    directoryPicker: { capability: () => ({
      kind: 'browse',
      list: async p => ({ path: p || '/tmp', home: '/tmp', crumbs: [], entries: [], truncated: false }),
      createDirectory: async (p, name) => path.posix.join(p, name)
    }) }
  });
  assert.deepEqual(await browseAdapter.listWorkspaces(), [{ workspaceId: 'ws-1', path: existing.path, title: 'Existing', sessionCount: 2 }]);
  assert.deepEqual(await browseAdapter.ensureWorkspace(existing.path), {
    workspace: { workspaceId: 'ws-1', path: existing.path, title: 'Existing' }, created: false
  });
  assert.equal(created.length, 0);
  assert.deepEqual(await browseAdapter.ensureWorkspace('/tmp/newdir'), {
    workspace: { workspaceId: 'ws-new', path: '/tmp/newdir', title: 'newdir' }, created: true
  });
  assert.equal(browseAdapter.directoryCapability(), 'browse');
  assert.equal((await browseAdapter.listDirectory('/tmp')).path, '/tmp');
  assert.equal(await browseAdapter.createDirectory('/tmp', 'cards'), '/tmp/cards');
  await assert.rejects(() => browseAdapter.createDirectory('/tmp', '../bad'), { status: 400 });

  const nativeAdapter = createInProcessDshAdapter({
    workspaceController: {
      create: async ({ path: p }) => ({ workspace: { workspaceId: 'ws-ctrl', path: p, title: 'Ctrl' }, created: true })
    },
    directoryPicker: { capability: () => ({ kind: 'native', pick: async () => '/picked' }) }
  });
  assert.equal((await nativeAdapter.ensureWorkspace('/ctrl')).workspace.workspaceId, 'ws-ctrl');
  assert.equal(nativeAdapter.directoryCapability(), 'native');
  assert.equal(await nativeAdapter.pickDirectory(), '/picked');
  assert.equal(createInProcessDshAdapter({}).directoryCapability(), 'none');

  // Missing default jobsRoot falls back to the nearest existing directory ancestor on browse picker.
  const baseDir = await mkdtemp(path.join(tmpdir(), 'stca-browse-'));
  try {
    const missingChild = path.join(baseDir, 'does-not-exist', 'nested');
    const seenPaths = [];
    const fallbackAdapter = createInProcessDshAdapter({
      directoryPicker: { capability: () => ({
        kind: 'browse',
        list: async p => {
          seenPaths.push(p);
          if (p === missingChild) throw Object.assign(Error('missing'), { code: 'directory-unreadable' });
          return { path: p, home: baseDir, crumbs: [], entries: [], truncated: false };
        },
        createDirectory: async (p, name) => path.join(p, name)
      }) }
    });
    const res = await fallbackAdapter.listDirectory(missingChild);
    assert.equal(res.path, baseDir);
    assert.deepEqual(seenPaths, [missingChild, baseDir]);

    // Existing directory errors (e.g. EACCES) and aborts must propagate without falling back.
    const ac = new AbortController();
    ac.abort(new Error('cancelled'));
    const abortAdapter = createInProcessDshAdapter({
      directoryPicker: { capability: () => ({
        kind: 'browse',
        list: async () => { throw Object.assign(Error('aborted'), { code: 'directory-unreadable' }); },
        createDirectory: async (p, name) => path.join(p, name)
      }) }
    });
    await assert.rejects(() => abortAdapter.listDirectory(missingChild, ac.signal));
    await assert.rejects(() => abortAdapter.listDirectory(baseDir), { code: 'directory-unreadable' });
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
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

test('apply registers owner-only pairing, workspace, and directory routes when connection is injected', async () => {
  const registeredRoutes = new Map();
  const disposedRoutes = [];
  const cleanups = [];
  const ctx = {
    logger: { error() {}, info() {}, warn() {} },
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    inject(deps, cb) {
      assert.deepEqual(deps, ['connection']);
      cb({
        effect(fn) {
          const cleanup = fn();
          if (typeof cleanup === 'function') cleanups.push(cleanup);
        },
        connection: {
          fetch: {
            register(route) {
              registeredRoutes.set(route.path, route);
              return () => { disposedRoutes.push(route.path); };
            }
          }
        }
      });
    }
  };
  apply(ctx, { enabled: false });
  assert.deepEqual([...registeredRoutes.keys()].sort(), [
    '/api/st-connect-agent/directory',
    '/api/st-connect-agent/pairing',
    '/api/st-connect-agent/workspace'
  ]);
  const pairingRoute = registeredRoutes.get('/api/st-connect-agent/pairing');
  assert.deepEqual(pairingRoute.methods, ['GET']);
  assert.equal(pairingRoute.requestBody, 'buffered');
  assert.deepEqual(registeredRoutes.get('/api/st-connect-agent/workspace').methods, ['GET', 'POST']);
  assert.deepEqual(registeredRoutes.get('/api/st-connect-agent/directory').methods, ['POST']);
  await Promise.resolve();
  const res = await pairingRoute.fetch(new Request('http://127.0.0.1/api/st-connect-agent/pairing'));
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('cache-control')?.includes('no-store'));
  assert.deepEqual(await res.json(), {
    ok: true, status: 'disabled', endpoint: null, pairToken: null, tokenSource: null, tokenFile: null, error: null
  });
  const wsRes = await registeredRoutes.get('/api/st-connect-agent/workspace').fetch(
    new Request('http://127.0.0.1/api/st-connect-agent/workspace'));
  assert.equal(wsRes.status, 200);
  assert.equal((await wsRes.json()).status, 'disabled');
  const dirRes = await registeredRoutes.get('/api/st-connect-agent/directory').fetch(
    new Request('http://127.0.0.1/api/st-connect-agent/directory', { method: 'POST', body: '{}' }));
  assert.equal(dirRes.status, 503);
  for (const cleanup of cleanups) await cleanup();
  assert.deepEqual(disposedRoutes.sort(), [...registeredRoutes.keys()].sort());
});

test('dsh-plugin/client.js registers main and sidebar.panellist slots without legacy copy card', async () => {
  const clientPath = fileURLToPath(new URL('../dsh-plugin/client.js', import.meta.url));
  const code = await readFile(clientPath, 'utf8');
  assert.ok(!code.includes('分开复制'), 'Legacy separate-copy card should be removed');
  let registered = null;
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { registered = entry; } } },
    navigator: { language: 'zh-CN' },
    AbortController,
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(code, sandbox, { filename: clientPath });
  assert.equal(registered?.id, 'dsh-st-connect-agent');
  const data = { status: 'ready', endpoint: 'http://127.0.0.1:17382', pairToken: 'synthetic-only' };
  const wsData = {
    ok: true,
    status: 'ready',
    pickerKind: 'native',
    isDefault: true,
    current: { path: '/cards', displayPath: '/cards', registeredInDsh: true, workspaceTitle: 'cards', storageMode: 'configured' },
    workspaces: [{ workspaceId: 'ws-1', path: '/cards', title: 'cards', active: true }]
  };
  const initialStates = new Map([[0, data], [5, wsData], [6, '/cards']]);
  let calls = 0, copied;
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: init => {
      const idx = calls++;
      return [initialStates.has(idx) ? initialStates.get(idx) : init, () => {}];
    },
    useEffect: () => {},
    useCallback: fn => fn,
    useRef: init => ({ current: init })
  };
  const mod = registered.factory(spec => {
    assert.equal(spec, 'react');
    return fakeReact;
  });
  assert.deepEqual([...mod.inject], ['slots']);
  const entries = [];
  let disposedCount = 0;
  const cleanups = [];
  const mockCtx = {
    get: name => name === 'locale' ? { language: 'zh-CN' } : undefined,
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    slots: {
      inject(_slot, fn) { return fn(); },
      register(opts, comp) {
        entries.push({ opts, comp });
        return () => { disposedCount++; };
      }
    }
  };
  mod.apply(mockCtx);
  const mainEntry = entries.find(e => e.opts.name === 'main');
  const sidebarEntry = entries.find(e => e.opts.name === 'sidebar.panellist');
  assert.equal(mainEntry?.opts.key, 'st-connect-agent');
  assert.equal(sidebarEntry?.opts.id, 'st-connect-agent');
  assert.equal(sidebarEntry?.opts.label(), '改卡 Agent');
  const iconEl = sidebarEntry.comp({ size: 16 });
  assert.equal(iconEl.type, 'svg');
  assert.equal(iconEl.props.width, 16);
  sandbox.navigator.clipboard = { async writeText(text) { copied = text; } };
  sandbox.setTimeout = () => 0;
  const panel = mainEntry.comp({});
  const tree = panel.type(panel.props);
  const nodes = function* (node) {
    if (!node?.children) return;
    yield node;
    for (const child of node.children) yield* nodes(child);
  };
  const all = [...nodes(tree)];
  const copy = all.find(n => n.type === 'button' && n.children.includes('复制配对信息'));
  assert.ok(copy && !copy.props.disabled);
  copy.props.onClick();
  const { parsePairing } = await import('../extension/lib/api.js');
  assert.deepEqual(parsePairing({ pairToken: copied }), { bridgeUrl: data.endpoint, pairToken: data.pairToken });
  assert.ok(all.some(n => n.props['data-testid'] === 'stca-workspace-path' && n.children.includes('/cards')));
  assert.ok(all.some(n => n.type === 'button' && n.children.includes('选择文件夹…')));
  assert.ok(all.some(n => n.type === 'button' && n.children.includes('恢复默认')));
  for (const cleanup of cleanups) cleanup();
  assert.equal(disposedCount, 2);
});

test('dsh-plugin/client.js uses Electron preload __DSH_DIRECTORY_PICKER__ when available', async () => {
  const clientPath = fileURLToPath(new URL('../dsh-plugin/client.js', import.meta.url));
  const code = await readFile(clientPath, 'utf8');
  let registered = null, pickedCalls = 0, savedBody = null;
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { registered = entry; } } },
    __DSH_DIRECTORY_PICKER__: { async pick() { pickedCalls++; return 'D:/PickedCards'; } },
    fetch: async (url, init) => {
      if (url === '/api/st-connect-agent/workspace' && init?.method === 'POST') {
        savedBody = JSON.parse(init.body);
        return { ok: true, status: 200, json: async () => ({ ok: true, current: { path: 'D:/PickedCards', storageMode: 'configured' }, workspaces: [] }) };
      }
      throw new Error('Unexpected fetch ' + url);
    },
    navigator: { language: 'zh-CN' },
    AbortController, setTimeout, clearTimeout
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: clientPath });
  const data = { status: 'ready', endpoint: 'http://127.0.0.1:17381', pairToken: 'synthetic-only' };
  const wsData = { ok: true, status: 'ready', pickerKind: 'none', isDefault: true,
    current: { path: '/cards', displayPath: '/cards', registeredInDsh: false }, workspaces: [] };
  const initialStates = new Map([[0, data], [5, wsData], [6, '/cards']]);
  let calls = 0;
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: init => { const idx = calls++; return [initialStates.has(idx) ? initialStates.get(idx) : init, () => {}]; },
    useEffect: () => {}, useCallback: fn => fn, useRef: init => ({ current: init })
  };
  const mod = registered.factory(() => fakeReact);
  const entries = [];
  mod.apply({
    get: () => ({ language: 'zh-CN' }),
    effect: fn => fn(),
    slots: { inject: (_s, fn) => fn(), register: (opts, comp) => { entries.push({ opts, comp }); return () => {}; } }
  });
  const panel = entries.find(e => e.opts.name === 'main').comp({});
  const tree = panel.type(panel.props);
  const all = [...(function* walk(n) { if (!n?.children) return; yield n; for (const c of n.children) yield* walk(c); })(tree)];
  const pickBtn = all.find(n => n.type === 'button' && n.children.includes('选择文件夹…'));
  assert.ok(pickBtn && !pickBtn.props.disabled, 'Native picker button should appear when preload picker exists');
  pickBtn.props.onClick();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(pickedCalls, 1);
  assert.deepEqual(savedBody, { path: 'D:/PickedCards' });
});
