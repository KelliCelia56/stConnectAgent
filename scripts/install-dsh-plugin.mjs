import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { discoverDshRuntime } from '../bridge/dsh.mjs';

const { values } = parseArgs({ options: {
  'home-patch': { type: 'boolean' }, patch: { type: 'boolean' }, 'dsh-home': { type: 'string' },
  port: { type: 'string' }, 'jobs-root': { type: 'string' }, 'skills-dir': { type: 'string' },
  origins: { type: 'string' }, profile: { type: 'string' }, apply: { type: 'boolean' },
  uninstall: { type: 'boolean' }, 'dry-run': { type: 'boolean' }
} });
const repoDir = fileURLToPath(new URL('../', import.meta.url));
const homePatch = values['home-patch'] || values.patch;
if (values.profile === 'desktop')
  throw Error("The CLI cannot manage the desktop profile. Use --home-patch or DSH Desktop's Plugins UI.");

if (homePatch) {
  const dshHome = path.resolve(values['dsh-home'] || process.env.DSH_HOME || path.join(homedir(), '.dsh'));
  const file = path.join(dshHome, 'cordis.patch.yml');
  let original = '';
  try { original = await readFile(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const begin = '# BEGIN st-connect-agent', end = '# END st-connect-agent';
  const lines = original.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const indexes = marker => lines.flatMap((line, i) => line.replace(/\r?\n$/, '') === marker ? [i] : []);
  const starts = indexes(begin), ends = indexes(end);
  if (starts.length !== ends.length || starts.length > 1 || starts[0] >= ends[0])
    throw Error('Invalid st-connect-agent fence in cordis.patch.yml');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  let block = '';
  if (!values.uninstall) {
    const port = Number(values.port ?? 17381);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid --port');
    const origins = (values.origins ?? 'http://127.0.0.1:8000,http://localhost:8000').split(',').map(s => s.trim());
    if (origins.some(origin => {
      try { const url = new URL(origin); return !['http:', 'https:'].includes(url.protocol) || url.origin !== origin; }
      catch { return true; }
    })) throw Error('Invalid --origins');
    const entry = path.join(repoDir, 'dsh-plugin', 'index.mjs').split(path.sep).join('/');
    block = [begin, '- insert:', '    - id: st-connect-agent', '      name: ' + JSON.stringify(entry),
      '      inject:', '        - sessionController', '        - permissionPresets', '      config:',
      ...(values.port ? ['        port: ' + port] : []),
      '        origins:', ...origins.map(origin => '          - ' + JSON.stringify(origin)),
      ...[['jobs-root', 'jobsRoot'], ['skills-dir', 'skillsDir']].filter(([flag]) => values[flag])
        .map(([flag, key]) => '        ' + key + ': ' + JSON.stringify(path.resolve(values[flag]))),
      end, ''].join(eol);
  }
  const updated = starts.length
    ? lines.slice(0, starts[0]).join('') + block + lines.slice(ends[0] + 1).join('')
    : original + (original && block && !original.endsWith('\n') ? eol : '') + block;
  if (values['dry-run']) {
    // Other patches can contain credentials. Show only the block this installer manages.
    if (values.uninstall) console.log(starts.length ? 'Would remove the st-connect-agent block' : 'Block already absent');
    else process.stdout.write(block);
  }
  else if (updated !== original) {
    await mkdir(dshHome, { recursive: true, mode: 0o700 });
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(tmp, updated, { mode: 0o600, flag: 'wx' });
      await rename(tmp, file);
    } finally { await rm(tmp, { force: true }); }
  }
} else {
  if (!values.profile || !/^[\w-]+$/.test(values.profile) || values.profile.startsWith('-'))
    throw Error('Specify --home-patch or --profile <name>');
  if (values.uninstall) throw Error('--uninstall requires --home-patch');
  const args = ['plugin', '--profile', values.profile, 'add', 'link:' + path.resolve(repoDir)];
  if (!values.apply || values['dry-run']) console.log('dsh', ...args.map(arg => /\s/.test(arg) ? JSON.stringify(arg) : arg));
  else {
    const env = { ...process.env };
    if (values['dsh-home']) env.DSH_HOME = path.resolve(values['dsh-home']);
    const runtime = process.platform === 'win32' ? discoverDshRuntime({ env }) : null;
    if (runtime?.exePath) env.ELECTRON_RUN_AS_NODE = '1';
    const command = runtime?.command ?? 'dsh';
    const commandArgs = runtime ? ['--expose-internals', runtime.binJs, ...args] : args;
    const child = spawn(command, commandArgs, { env, stdio: 'inherit', windowsHide: true });
    const [code] = await once(child, 'exit');
    process.exitCode = code ?? 1;
  }
}
