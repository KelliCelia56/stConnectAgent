import path from 'node:path';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { loadConfig, resolveConfigPath } from '../bridge/config.mjs';
import { resolveJobStorage } from '../bridge/storage.mjs';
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

// Resolve the existing ancestor even when the caller has yet to create the directory.
async function resolveFuturePath(file) {
  try { return await realpath(file); }
  catch (error) {
    const parent = path.dirname(file);
    if (error.code !== 'ENOENT' || parent === file) throw error;
    try { await lstat(file); } catch (missing) {
      if (missing.code === 'ENOENT')
        return path.join(await resolveFuturePath(parent), path.basename(file));
      throw missing;
    }
    throw error;
  }
}

async function validateStatePath(state, jobs) {
  const rel = path.relative(jobs, state);
  if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
    fail(500, 'unsafe-state-root');
  for (let dir = state; ; dir = path.dirname(dir)) {
    if (path.basename(dir).toLowerCase() === '.git') fail(500, 'state-inside-git');
    try {
      await lstat(path.join(dir, '.git'));
      fail(500, 'state-inside-git');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (dir === path.dirname(dir)) break;
  }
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

export function createInProcessDshAdapter(ctx, { version = null } = {}) {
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
      const controller = typeof ctx.get === 'function' ? ctx.get('modelController') : ctx.modelController;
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
  const runner = createChatRunner({ config, store, dshManager: dsh, refreshJobDiff: id => server.refreshJobDiff(id) });
  const server = createBridgeServer({ config, store, ecc, dsh, runner, stageWorkspaceFn: stageJobWorkspace,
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
  return { server, port, endpoint, pairToken: token, tokenFile, tokenSource, storage, close };
}
