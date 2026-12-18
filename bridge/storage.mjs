import path from 'node:path';
import { homedir } from 'node:os';
import { mkdir, mkdtemp, readdir, realpath, rmdir } from 'node:fs/promises';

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

// Run before token validation and before constructing either the HTTP server
// or the chat runner. All three must use the same root for the whole process.
export async function resolveJobStorage(config, {
  platform = process.platform, home = homedir(), env = process.env,
  sharedRoots = ['/storage/emulated/0', path.join(home, 'sdcard'), path.join(home, 'storage', 'shared'), '/sdcard'],
  probe = probeJobs,
} = {}) {
  const android = platform === 'android';
  const container = platform === 'linux' && env.ANDROID_ROOT && env.ANDROID_DATA;
  if (!android && !container && !config.androidStorageRoot) return {};

  // Explicit paths have priority. A bad override must not silently redirect a
  // user's work. A mapped root by itself also selects the default jobs subtree.
  if (!config.autoJobsRoot || config.androidStorageRoot) {
    const mapped = config.androidStorageRoot && (config.autoJobsRoot
      ? await realpath(config.androidStorageRoot) : path.resolve(config.androidStorageRoot));
    const jobsRoot = config.autoJobsRoot ? jobsUnder(mapped) : config.jobsRoot;
    await probe(jobsRoot);
    return { jobsRoot, androidStorageRoot: mapped, storageMode: 'configured' };
  }

  // Linux containers retain their own HOME. On native Android stay with local
  // tasks after shared storage recovers, so a restart doesn't hide the work.
  const local = jobsUnder(home);
  if (android && !await hasLocalJobs(local)) {
    for (const candidate of sharedRoots) {
      try {
        // Never manufacture a missing mount point or follow an unavailable alias.
        const root = await realpath(candidate);
        const jobsRoot = jobsUnder(root);
        await probe(jobsRoot);
        return { jobsRoot, androidStorageRoot: root, storageMode: 'shared' };
      } catch (error) {
        if (!unavailable.has(error.code)) throw error;
      }
    }
  }
  await probe(local);
  return { jobsRoot: local, storageMode: 'home' };
}
