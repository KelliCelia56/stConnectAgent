import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cp, lstat, mkdir, rm, symlink } from 'node:fs/promises';

const { values } = parseArgs({
  options: {
    'st-dir': { type: 'string' },
    'tauritavern-data': { type: 'string' },
    copy: { type: 'boolean' },
    link: { type: 'boolean' },
    uninstall: { type: 'boolean' },
    scope: { type: 'string' },
    user: { type: 'string', default: 'default-user' },
  },
});

if (Boolean(values['st-dir']) === Boolean(values['tauritavern-data'])) {
  throw new Error('Specify exactly one of --st-dir <SillyTavern root directory> or --tauritavern-data <TauriTavern data directory>');
}
if (values.copy && values.link) {
  throw new Error('Specify either --copy or --link, not both');
}

const isTauriTavern = Boolean(values['tauritavern-data']);
const scope = values.scope ?? (isTauriTavern ? 'user' : 'global');
const { user } = values;
if (!['global', 'user'].includes(scope)) throw Error('Invalid --scope, expected global or user');
if (scope === 'user' && (!user || user !== user.trim() || user === '.' || user.includes('..') || /[/\\:\0]/.test(user)))
  throw Error('Invalid --user');
const baseDir = isTauriTavern
  ? path.resolve(values['tauritavern-data'])
  : scope === 'user'
    ? path.join(path.resolve(values['st-dir']), 'data')
    : path.join(path.resolve(values['st-dir']), 'public', 'scripts', 'extensions');
const info = await lstat(baseDir).catch(() => null);
if (!info?.isDirectory()) {
  throw Error((isTauriTavern ? 'Invalid TauriTavern data directory, missing ' : 'Invalid SillyTavern directory, missing ') + baseDir);
}

const thirdPartyDir = scope === 'user'
  ? path.join(baseDir, user, 'extensions')
  : isTauriTavern
    ? path.join(baseDir, 'extensions', 'third-party')
    : path.join(baseDir, 'third-party');
const targetDir = path.join(thirdPartyDir, 'stConnectAgent');
const sourceDir = fileURLToPath(new URL('../extension/', import.meta.url));

if (values.uninstall) {
  await rm(targetDir, { recursive: true, force: true });
  console.log('Uninstalled', targetDir);
} else {
  await mkdir(thirdPartyDir, { recursive: true });
  await rm(targetDir, { recursive: true, force: true });
  if (values.link) {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(sourceDir, targetDir, linkType);
    console.log('Linked', targetDir, '->', sourceDir);
  } else {
    await cp(sourceDir, targetDir, {
      recursive: true,
      filter: src => path.basename(src) !== 'package.json',
    });
    console.log('Copied', sourceDir, '->', targetDir);
  }
}
