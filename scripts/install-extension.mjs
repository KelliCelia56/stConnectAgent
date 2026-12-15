import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cp, lstat, mkdir, rm, symlink } from 'node:fs/promises';

const { values } = parseArgs({
  options: {
    'st-dir': { type: 'string' },
    copy: { type: 'boolean' },
    link: { type: 'boolean' },
    uninstall: { type: 'boolean' },
    scope: { type: 'string', default: 'global' },
    user: { type: 'string', default: 'default-user' },
  },
});

if (!values['st-dir']) {
  throw new Error('Specify --st-dir <SillyTavern root directory>');
}
if (values.copy && values.link) {
  throw new Error('Specify either --copy or --link, not both');
}

const stDir = path.resolve(values['st-dir']);
const { scope, user } = values;
if (!['global', 'user'].includes(scope)) throw Error('Invalid --scope, expected global or user');
if (scope === 'user' && (!user || user !== user.trim() || user === '.' || user.includes('..') || /[/\\:\0]/.test(user)))
  throw Error('Invalid --user');
const baseDir = scope === 'user' ? path.join(stDir, 'data') : path.join(stDir, 'public', 'scripts', 'extensions');
const info = await lstat(baseDir).catch(() => null);
if (!info?.isDirectory()) throw Error('Invalid SillyTavern directory, missing ' + baseDir);

const thirdPartyDir = scope === 'user' ? path.join(baseDir, user, 'extensions') : path.join(baseDir, 'third-party');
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
