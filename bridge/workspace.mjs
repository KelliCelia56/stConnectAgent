import path from 'node:path';
import { lstat, mkdir, mkdtemp, realpath, rm, rmdir, stat } from 'node:fs/promises';
import { androidLogicalPath } from '../probes/explorer/repository.mjs';
import { resolveConfigPath } from './config.mjs';
import { resolveVerifiedRepo } from './repository.mjs';
import { fail } from './security.mjs';
import { resolveJobStorage } from './storage.mjs';

export function isFullyQualifiedPath(value, platform = process.platform) {
  if (typeof value !== 'string') return false;
  return platform === 'win32'
    ? path.win32.isAbsolute(value) && /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/.test(value)
    : path.posix.isAbsolute(value);
}

// Resolve the nearest existing ancestor, without treating a dangling link as missing.
export async function resolveFuturePath(file) {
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

function contains(parent, child) {
  const rel = path.relative(parent, child);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

export async function validateStatePath(stateRoot, jobsRoot) {
  if (contains(jobsRoot, stateRoot) || contains(stateRoot, jobsRoot)) fail(500, 'unsafe-state-root');
  for (let dir = path.resolve(stateRoot); ; dir = path.dirname(dir)) {
    if (path.basename(dir).toLowerCase() === '.git') fail(500, 'state-inside-git');
    try {
      await lstat(path.join(dir, '.git'));
      fail(500, 'state-inside-git');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (dir === path.dirname(dir)) break;
  }
}

const invalidPathCodes = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EROFS', 'EINVAL',
  'EEXIST', 'ENAMETOOLONG', 'ENOTCONN', 'ENODEV', 'ESTALE', 'EIO', 'ELOOP']);

export function createWorkspaceManager({ config, store, dsh = null, env = process.env, platform = process.platform }) {
  const settingsFile = path.join(store.stateRoot, 'workspace.json');
  const defaultState = Object.freeze({ jobsRoot: config.jobsRoot, androidStorageRoot: config.androidStorageRoot,
    storageMode: config.storageMode, skillsDir: config.skillsDir });
  const defaultSource = config.storageMode || (config.autoJobsRoot === false ? 'config' : 'default');
  let active = defaultState, source = defaultSource, warning = '';

  function activate(state, origin) {
    active = state;
    source = origin;
    warning = '';
    const { jobsRoot, androidStorageRoot, storageMode } = state;
    Object.assign(config, { jobsRoot, androidStorageRoot, storageMode });
  }

  async function init() {
    try {
      const saved = await store.readJson(settingsFile, null);
      if (saved !== null) activate(await resolveCandidate(saved.configuredPath || saved.jobsRoot), 'user');
    } catch {
      activate(defaultState, defaultSource);
      warning = 'saved-workspace-unavailable';
    }
  }

  async function resolveCandidate(rawPath) {
    if (typeof rawPath !== 'string' || rawPath.length > 1024 || /[\x00-\x1f\x7f-\x9f]/.test(rawPath))
      fail(400, 'invalid-workspace-path');
    const trimmed = rawPath.trim();
    if (!trimmed.startsWith('~/') && !isFullyQualifiedPath(trimmed, platform)) fail(400, 'invalid-workspace-path');
    const resolved = resolveConfigPath(trimmed);
    if (path.parse(resolved).root === resolved) fail(400, 'invalid-workspace-path');
    try {
      await validateStatePath(store.stateRoot, resolved);
      const realState = await resolveFuturePath(store.stateRoot);
      let realJobs, androidStorageRoot;
      if (platform === 'android' || (platform === 'linux' && env.ANDROID_ROOT && env.ANDROID_DATA) ||
          config.androidStorageRoot) {
        const storage = await resolveJobStorage({ ...config, jobsRoot: resolved, autoJobsRoot: false,
          androidStorageRoot: undefined }, { platform, env });
        realJobs = await realpath(storage.jobsRoot ?? resolved);
        androidStorageRoot = storage.androidStorageRoot;
      } else {
        await validateStatePath(realState, await resolveFuturePath(resolved));
        await mkdir(resolved, { recursive: true });
        realJobs = await realpath(resolved);
        if (!(await stat(realJobs)).isDirectory()) fail(400, 'invalid-workspace-path');
        await rmdir(await mkdtemp(path.join(realJobs, '.stca-check-')));
      }
      if (path.parse(realJobs).root === realJobs) fail(400, 'invalid-workspace-path');
      await validateStatePath(realState, realJobs);
      return { jobsRoot: realJobs, configuredPath: trimmed, androidStorageRoot, storageMode: 'configured' };
    } catch (error) {
      if (['unsafe-state-root', 'state-inside-git'].includes(error.publicError)) fail(400, 'unsafe-workspace-path');
      if (invalidPathCodes.has(error.code)) fail(400, 'invalid-workspace-path');
      throw error;
    }
  }

  async function ensureDshWorkspace(dirPath) {
    return typeof dsh?.ensureWorkspace === 'function' ? await dsh.ensureWorkspace(dirPath) ?? null : null;
  }

  async function setWorkspace(rawPath) {
    const candidate = await resolveCandidate(rawPath);
    await ensureDshWorkspace(candidate.jobsRoot);
    await store.saveJson(settingsFile, { version: 1, jobsRoot: candidate.jobsRoot,
      configuredPath: candidate.configuredPath, updatedAt: new Date().toISOString() });
    activate(candidate, 'user');
    return getState();
  }

  async function resetWorkspace() {
    await rm(settingsFile, { force: true });
    activate(defaultState, defaultSource);
    return getState();
  }

  function explorerEnvFor(job) {
    return { STCA_ANDROID_STORAGE_ROOT: job?.androidStorageRoot ?? active.androidStorageRoot,
      STCA_ANDROID_FILE_MANAGER: config.androidFileManager, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR };
  }

  async function resolveJobRoot(job) {
    if (job?.jobsRoot) return job.jobsRoot;
    const root = active.jobsRoot;
    if (job?.jobId && root !== defaultState.jobsRoot) {
      try { await resolveVerifiedRepo(root, job.jobId, job.repoDir); }
      catch { return defaultState.jobsRoot; }
    }
    return root;
  }

  const canonical = file => realpath(file).catch(() => file);
  const samePath = (a, b) => platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  async function getState() {
    let entries;
    try { entries = await dsh?.listWorkspaces?.(); } catch { /* Optional host service. */ }
    const { jobsRoot, storageMode } = active;
    const origin = source, notice = warning;
    let logicalPath;
    try { logicalPath = androidLogicalPath(jobsRoot, explorerEnvFor()); } catch { /* Outside shared storage. */ }
    const activeCanonical = await canonical(jobsRoot);
    const workspaces = await Promise.all((Array.isArray(entries) ? entries : []).map(async w => ({
      workspaceId: w.workspaceId, path: w.path, title: w.title, sessionCount: w.sessionCount ?? 0,
      active: samePath(await canonical(w.path), activeCanonical)
    })));
    const matched = workspaces.find(w => w.active);
    return {
      current: { path: jobsRoot, displayPath: jobsRoot, ...(logicalPath && { androidLogicalPath: logicalPath }),
        storageMode: storageMode || (origin === 'user' ? 'configured' : 'default'), source: origin,
        workspaceId: matched?.workspaceId ?? null, workspaceTitle: matched?.title ?? null, registeredInDsh: !!matched },
      defaultPath: defaultState.jobsRoot, isDefault: origin !== 'user', ...(notice && { warning: notice }), workspaces
    };
  }

  return { init, resolveCandidate, ensureDshWorkspace, setWorkspace, resetWorkspace, getState,
    getActive: () => ({ ...active, source }), getJobsRoot: () => active.jobsRoot, explorerEnvFor, resolveJobRoot };
}
