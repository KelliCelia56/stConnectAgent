import path from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { androidJobs } from '../probes/explorer/repository.mjs';
import { loopback, parseAllowedOrigins } from './security.mjs';

export function resolveConfigPath(value) {
  if (value.startsWith('~/')) return path.resolve(homedir(), value.slice(2));
  return path.resolve(value);
}

function positive(value, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw Error('Invalid numeric option');
  return n;
}

export function loadConfig({ env = process.env, argv = process.argv.slice(2) } = {}) {
  const options = Object.fromEntries(['port', 'origins', 'jobs-root', 'state-root'].map(k => [k, { type: 'string' }]));
  const { values } = parseArgs({ args: argv, options });
  const home = homedir();
  const jobs = values['jobs-root'] || env.STCA_JOBS_ROOT;
  const port = values.port ?? env.STCA_PORT;
  const state = process.platform === 'win32'
    ? env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'stConnectAgent') : path.join(home, '.stConnectAgent')
    : path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'stConnectAgent');
  return {
    port: positive(port ?? 17381, 65535),
    autoPort: port == null,
    origins: parseAllowedOrigins(values.origins ?? env.STCA_ORIGINS ?? ('http://' + loopback + ':8000,http://localhost:8000')),
    jobsRoot: resolveConfigPath(jobs || (process.platform === 'android' ? androidJobs : path.join(home, 'charactercards', 'stConnectAgent', 'jobs'))),
    autoJobsRoot: !jobs,
    stateRoot: path.resolve(values['state-root'] || env.STCA_STATE_ROOT || state),
    pairToken: env.STCA_PAIR_TOKEN,
    maxUploadBytes: positive(env.STCA_MAX_UPLOAD_BYTES ?? 25 * 1024 * 1024),
    skillsDir: env.STCA_SKILLS_DIR || env.P0_ECC_SKILL,
    dshMode: env.STCA_DSH_MODE,
    dshUrl: env.STCA_DSH_URL,
    dshUrlFile: env.STCA_DSH_URL_FILE,
    dshToken: env.STCA_DSH_TOKEN,
    dshDesktopExe: env.STCA_DSH_DESKTOP_EXE || env.P0_DSH_DESKTOP_EXE,
    dshPackage: env.STCA_DSH_PACKAGE || env.P0_DSH_PACKAGE,
    dshHome: env.STCA_DSH_HOME,
    dshPatch: env.STCA_DSH_PATCH,
    dshLoginFile: env.STCA_DSH_LOGIN_FILE,
    dshPort: env.STCA_DSH_PORT ? positive(env.STCA_DSH_PORT, 65535) : undefined,
    androidStorageRoot: env.STCA_ANDROID_STORAGE_ROOT,
    androidFileManager: env.STCA_ANDROID_FILE_MANAGER
  };
}
