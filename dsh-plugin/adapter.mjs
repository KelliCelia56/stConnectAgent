import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { loadConfig, resolveConfigPath } from '../bridge/config.mjs';
import { resolveJobStorage } from '../bridge/storage.mjs';
import { createWorkspaceManager, resolveFuturePath, validateStatePath } from '../bridge/workspace.mjs';
import { JobStore } from '../bridge/store.mjs';
import { createEccRunner } from '../bridge/ecc.mjs';
import { createChatRunner } from '../bridge/runner.mjs';
import { stageJobWorkspace } from '../bridge/skills.mjs';
import { createBridgeServer } from '../bridge/server.mjs';
import { fail, loopback, parseAllowedOrigins } from '../bridge/security.mjs';

export function resolvePluginConfig(rawConfig = {}, env = process.env) {
  const config = loadConfig({ env, argv: [] });
  config.enabled = true;
  config.pairTokenFile = env.STCA_PAIR_TOKEN_FILE || undefined;
  for (const key of ['port', 'origins', 'jobsRoot', 'stateRoot', 'pairToken', 'pairTokenFile',
    'skillsDir', 'maxUploadBytes', 'androidStorageRoot', 'androidFileManager', 'enabled']) {
    if (rawConfig[key] != null && rawConfig[key] !== '') config[key] = rawConfig[key];
  }
  for (const key of ['jobsRoot', 'stateRoot', 'pairTokenFile', 'skillsDir', 'androidStorageRoot']) {
    if (config[key]) config[key] = resolveConfigPath(config[key]);
  }
  if (rawConfig.jobsRoot) config.autoJobsRoot = false;
  if (rawConfig.port != null && rawConfig.port !== '') config.autoPort = false;
  config.origins = parseAllowedOrigins(config.origins);
  config.port = Number(config.port);
  config.maxUploadBytes = Number(config.maxUploadBytes);
  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535 ||
      !Number.isSafeInteger(config.maxUploadBytes) || config.maxUploadBytes < 1)
    throw Error('Invalid numeric option');
  return config;
}

const pendingTokens = new Map();

export async function ensurePairToken({ pairToken, envToken, stateRoot, jobsRoot, pairTokenFile }) {
  const state = path.resolve(stateRoot), jobs = path.resolve(jobsRoot);
  await validateStatePath(state, jobs);
  const [realState, realJobs] = await Promise.all([resolveFuturePath(state), resolveFuturePath(jobs)]);
  await validateStatePath(realState, realJobs);
  const tokenFile = path.resolve(pairTokenFile || path.join(state, 'pair-token'));
  if (pairToken) return { token: pairToken, source: 'config', tokenFile };
  if (envToken) return { token: envToken, source: 'env', tokenFile };

  async function loadOrCreate() {
    let token;
    try { token = (await readFile(tokenFile, 'utf8')).trim(); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (token !== undefined) {
      if (!/^[\w-]{32,128}$/.test(token)) fail(500, 'invalid-pair-token-file');
      return { token, source: 'file', tokenFile };
    }
    token = randomBytes(32).toString('base64url');
    await new JobStore(state).saveBuffer(tokenFile, token + '\n');
    return { token, source: 'generated', tokenFile };
  }
  const previous = pendingTokens.get(tokenFile);
  const task = (previous ?? Promise.resolve()).catch(() => {}).then(loadOrCreate);
  pendingTokens.set(tokenFile, task);
  try { return await task; }
  finally { if (pendingTokens.get(tokenFile) === task) pendingTokens.delete(tokenFile); }
}

const sessionMethods = new Map([
  ['create', false], ['prompt', true], ['wait', true], ['events', true], ['projections', true],
  ['state', true], ['cancel', false], ['selectModel', false]
]);

function optionalService(ctx, name) {
  return typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name];
}

function workspaceEntry({ id, path, title }) {
  return { workspaceId: String(id), path, title };
}

export function createInProcessDshAdapter(ctx, { version = null } = {}) {
  function picker(kind) {
    const cap = optionalService(ctx, 'directoryPicker')?.capability?.();
    if (kind && cap?.kind !== kind) fail(400, 'directory-picker-unavailable');
    return cap;
  }
  function service(name, method) {
    const controller = ctx[name];
    if (typeof controller?.[method] !== 'function') fail(502, 'dsh-service-unavailable');
    return controller;
  }
  async function rpc(method, request = {}) {
    const timeout = method === 'session/wait'
      ? Math.trunc(Math.min(25000, Math.max(100, request.timeoutMs ?? 15000))) + 10000 : 35000;
    const signal = AbortSignal.timeout(timeout);
    const operation = method.startsWith('session/') && method.slice('session/'.length);
    if (sessionMethods.has(operation)) {
      const controller = service('sessionController', operation);
      return sessionMethods.get(operation) ? controller[operation](request, signal) : controller[operation](request);
    }
    if (method === 'permissionPresets/catalog') return service('permissionPresets', 'catalog').catalog();
    if (method === 'permissionPresets/set') return service('permissionPresets', 'setPreset').setPreset(request);
    if (method === 'models/catalog') {
      // Cordis direct property access requires a declared injection. The model service is optional.
      const controller = optionalService(ctx, 'modelController');
      if (!controller) return { default: null, routableProviders: [], groups: [] };
      if (typeof controller.catalog !== 'function') fail(502, 'dsh-service-unavailable');
      return controller.catalog();
    }
    fail(502, 'unsupported-dsh-method');
  }
  return {
    mode: 'in-process', reconnectCount: 0,
    status: () => ({ mode: 'in-process', connected: true, ready: true, version, warning: undefined, reconnectCount: 0 }),
    rpc,
    async listWorkspaces() {
      const registry = optionalService(ctx, 'workspaceRegistry');
      if (typeof registry?.list !== 'function') return [];
      return (await registry.list()).map(w => ({ ...workspaceEntry(w),
        sessionCount: Array.isArray(w.sessionIds) ? w.sessionIds.length : 0 }));
    },
    async ensureWorkspace(dirPath) {
      const controller = optionalService(ctx, 'workspaceController');
      if (typeof controller?.create === 'function') {
        const { workspace, created } = await controller.create({ path: dirPath });
        return { workspace: workspaceEntry({ ...workspace, id: workspace.workspaceId }), created: Boolean(created) };
      }
      const registry = optionalService(ctx, 'workspaceRegistry');
      if (typeof registry?.create !== 'function') return null;
      const existing = await registry.resolveByPath?.(dirPath);
      if (existing) return { workspace: workspaceEntry(existing), created: false };
      return { workspace: workspaceEntry(await registry.create(dirPath)), created: true };
    },
    directoryCapability() {
      const kind = picker()?.kind;
      return kind === 'native' || kind === 'browse' ? kind : 'none';
    },
    async pickDirectory(signal) { return picker('native').pick(signal); },
    async listDirectory(dirPath, signal) {
      const cap = picker('browse');
      try {
        return await cap.list(dirPath || undefined, signal);
      } catch (error) {
        if (signal?.aborted || !dirPath || !['ENOENT', 'ENOTDIR', 'directory-unreadable'].includes(error?.code)) {
          throw error;
        }
        try {
          if ((await stat(dirPath)).isDirectory()) throw error;
        } catch (statError) {
          if (statError === error) throw error;
        }
        let current = path.dirname(path.resolve(dirPath));
        for (;;) {
          try {
            if ((await stat(current)).isDirectory()) return await cap.list(current, signal);
          } catch (statError) {
            if (signal?.aborted) throw signal.reason ?? statError;
            if (!['ENOENT', 'ENOTDIR'].includes(statError?.code)) throw error;
          }
          const parent = path.dirname(current);
          if (parent === current) return await cap.list(undefined, signal);
          current = parent;
        }
      }
    },
    async createDirectory(parentPath, name) {
      const cap = picker('browse');
      if (typeof name !== 'string' || !name.trim() || ['.', '..'].includes(name.trim()) || /[\\/\x00]/.test(name))
        fail(400, 'invalid-directory-name');
      return cap.createDirectory(parentPath, name);
    },
    listModels: async () => ({ ...await rpc('models/catalog'), sharedInstanceWarning: true }),
    stop: async () => {}
  };
}

export async function startPluginBridge(ctx, rawConfig, { env = process.env, ecc, launchExplorerFn, logger = console } = {}) {
  const config = resolvePluginConfig(rawConfig, env);
  if (config.enabled === false) return { disabled: true, close: async () => {} };
  // Older hosts expose page()/follow() and set(session, name), but cannot
  // confirm the requested permission preset or wait for a turn via this API.
  if ((ctx.sessionController && typeof ctx.sessionController.wait !== 'function') ||
      (ctx.permissionPresets && typeof ctx.permissionPresets.setPreset !== 'function')) {
    throw Error('incompatible-dsh-api');
  }
  Object.assign(config, await resolveJobStorage(config, { env }));
  const { token, source: tokenSource, tokenFile } = await ensurePairToken({
    ...config, pairToken: rawConfig?.pairToken, envToken: env.STCA_PAIR_TOKEN
  });
  config.pairToken = token;
  const store = new JobStore(config.stateRoot);
  ecc ??= createEccRunner({ env });
  try { await ecc.probeEcc(); } catch { logger.warn?.('[st-connect-agent] ECC unavailable at startup'); }
  const dsh = createInProcessDshAdapter(ctx);
  const workspace = createWorkspaceManager({ config, store, dsh, env });
  await workspace.init();
  const runner = createChatRunner({ config, store, workspace, dshManager: dsh, refreshJobDiff: id => server.refreshJobDiff(id) });
  const server = createBridgeServer({ config, store, ecc, dsh, runner, workspace, stageWorkspaceFn: stageJobWorkspace,
    ...(launchExplorerFn && { launchExplorerFn }) });
  // Independently installed DSH profiles can share a loopback network. Only
  // try neighbouring ports when the user did not explicitly pin one.
  for (let offset = 0; ; offset++) {
    const listening = once(server, 'listening');
    server.listen(config.port + offset, loopback);
    try { await listening; break; }
    catch (error) {
      if (error.code !== 'EADDRINUSE' || !config.autoPort || offset >= 9) throw error;
    }
  }
  const { port } = server.address();
  const endpoint = 'http://' + loopback + ':' + port;
  (logger.info ?? logger.log)?.call(logger, '[st-connect-agent] Listening at', endpoint, 'Pair token file', tokenFile);
  let closing;
  function close() {
    return closing ??= new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
  const storage = config.storageMode && { mode: config.storageMode, jobsRoot: config.jobsRoot };
  const getStorage = () => {
    const a = workspace.getActive();
    return { mode: a.storageMode || 'configured', jobsRoot: a.jobsRoot };
  };
  return { server, port, endpoint, pairToken: token, tokenFile, tokenSource, storage, getStorage, workspace, dsh, close };
}
