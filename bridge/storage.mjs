import path from 'node:path';
import { homedir } from 'node:os';
import { mkdir, mkdtemp, readdir, realpath, rmdir, stat } from 'node:fs/promises';
import { resolveConfigPath } from './config.mjs';

const jobsUnder = root => path.join(root, 'charactercards', 'stConnectAgent', 'jobs');
const unavailable = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR', 'ENOTCONN',
  'ENODEV', 'ESTALE', 'EIO', 'ELOOP']);

// A disconnected Android FUSE mount can pass realpath() and stat() on cached
// entries, yet fail on the first mkdir. Exercise the operation ECC needs.
async function probeJobs(jobsRoot) {
  await mkdir(jobsRoot, { recursive: true, mode: 0o700 });
  const dir = await realpath(jobsRoot);
  const check = await mkdtemp(path.join(dir, '.stca-check-'));
  await rmdir(check);
}

async function hasLocalJobs(folder) {
  try {
    const entries = await readdir(folder, { withFileTypes: true });
    return entries.some(entry => entry.isDirectory() && entry.name.startsWith('stca-'));
  } catch (error) {
    if (!unavailable.has(error.code)) throw error;
    return false;
  }
}

function storageAlias(file, roots) {
  if (!file) return;
  const absolute = resolveConfigPath(file);
  for (const root of roots) {
    const rel = path.relative(root, absolute);
    if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
      return { root, rel };
  }
}

// Run before token validation and before constructing either the HTTP server
// or the chat runner. All three must use the same root for the whole process.
export async function resolveJobStorage(config, {
  platform = process.platform, home = homedir(), env = process.env,
  sharedRoots = ['/storage/emulated/0', path.join(home, 'sdcard'), path.join(home, 'storage', 'shared'),
    '/sdcard', '/data/data/com.termux/files/home/sdcard'],
  probe = probeJobs,
} = {}) {
  const android = platform === 'android';
  const container = platform === 'linux' && env.ANDROID_ROOT && env.ANDROID_DATA;
  if (!android && !container && !config.androidStorageRoot) return {};

  const roots = [...new Set(sharedRoots.map(root => path.resolve(root)))];
  const mapped = config.androidStorageRoot && resolveConfigPath(config.androidStorageRoot);
  const explicit = !config.autoJobsRoot || !!mapped;
  const requested = config.autoJobsRoot ? mapped && jobsUnder(mapped) : config.jobsRoot;
  const alias = storageAlias(requested, roots);
  // Translate only a known primary-storage prefix. Unrelated explicit paths
  // and custom bind mounts stay authoritative even if they are unavailable.
  if (explicit && (!alias || (mapped && !roots.includes(mapped)))) {
    const jobsRoot = config.autoJobsRoot ? jobsUnder(await realpath(mapped)) : config.jobsRoot;
    await probe(jobsRoot);
    return { jobsRoot, androidStorageRoot: mapped, storageMode: 'configured' };
  }

  // A PRoot container may expose the real Termux bind but have empty, mode-000
  // /sdcard and /storage/emulated/0 placeholders. Never create tasks there.
  const local = jobsUnder(home);
  if (explicit || !await hasLocalJobs(local)) {
    const skills = storageAlias(config.skillsDir, roots);
    let firstError;
    for (const candidate of new Set([mapped, alias?.root, ...roots].filter(Boolean))) {
      try {
        // Never manufacture a missing mount point or follow an unavailable alias.
        const root = await realpath(candidate);
        const info = await stat(root);
        if (!info.isDirectory() || !(info.mode & 0o777) || root === path.parse(root).root)
          throw Object.assign(Error('Unusable storage mount: ' + candidate), { code: 'ENODEV' });
        const jobsRoot = alias ? path.join(root, alias.rel) : jobsUnder(root);
        await probe(jobsRoot);
        return { jobsRoot, androidStorageRoot: root, storageMode: explicit ? 'configured' : 'shared',
          ...(skills && { skillsDir: path.join(root, skills.rel) }) };
      } catch (error) {
        if (!unavailable.has(error.code)) throw error;
        firstError ??= error;
      }
    }
    if (explicit) throw firstError;
  }
  await probe(local);
  return { jobsRoot: local, storageMode: 'home' };
}
