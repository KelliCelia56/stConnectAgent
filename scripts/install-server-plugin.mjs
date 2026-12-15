import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { cp, lstat, mkdir, rm, stat, writeFile } from 'node:fs/promises';

const { values } = parseArgs({ options: {
  'st-dir': { type: 'string' }, copy: { type: 'boolean' }, link: { type: 'boolean' },
  uninstall: { type: 'boolean' }
} });
if (!values['st-dir']) throw Error('Specify --st-dir <SillyTavern root directory>');
if (values.copy && values.link) throw Error('Choose one of --copy and --link');
const root = path.resolve(values['st-dir']);
const markers = await Promise.all(['package.json', 'server.js'].map(file =>
  stat(path.join(root, file)).catch(() => null)));
if (!markers.some(marker => marker?.isFile())) throw Error('Invalid SillyTavern root directory');

const target = path.join(root, 'plugins', 'st-connect-agent');
const source = fileURLToPath(new URL('../st-server-plugin/', import.meta.url));
if (values.uninstall) {
  await rm(target, { recursive: true, force: true });
  console.log('Uninstalled', target);
} else {
  const existing = await lstat(target).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing && !existing.isDirectory()) throw Error('Plugin target must be a directory');
  await mkdir(target, { recursive: true });
  if (values.link) {
    // Keep configuration local to the installation while loading live source.
    const entry = JSON.stringify(pathToFileURL(path.join(source, 'index.mjs')).href);
    await writeFile(path.join(target, 'index.mjs'), [
      'import { init as initSource } from ' + entry + ';',
      'export { info, exit } from ' + entry + ';',
      "export const init = router => initSource(router, { configFile: new URL('./config.json', import.meta.url) });",
      ''
    ].join('\n'));
  } else {
    await cp(source, target, { recursive: true, filter: file => path.basename(file) !== 'config.json' });
  }
  console.log(values.link ? 'Linked' : 'Copied', target);
  console.log('Set enableServerPlugins: true in config.yaml and restart SillyTavern.');
}
