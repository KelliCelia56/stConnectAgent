import { test } from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { resolveEccLauncher } from './launcher.mjs';

const execPath = 'C:\\Program Files\\nodejs\\node.exe';
const projectRoot = 'D:\\项目目录\\stConnectAgent';
const launch = (env, options = {}) => resolveEccLauncher({
  env, platform: 'win32', execPath, projectRoot, isFile: () => true, ...options,
});

test('explicit Node CLI keeps Unicode, spaces and metacharacters in one argument', () => {
  const entry = 'D:\\工具 & 开发\\ECC\\dist\\cli\\index.js';
  assert.deepEqual(launch({ ECC_CLI_JS: entry, ECC_BIN: 'must_not_run.exe' }), {
    command: execPath, prefix: [entry],
  });
});

test('explicit native executable is invoked directly', () => {
  const command = 'C:\\Program Files\\ECC\\ecc.exe';
  assert.deepEqual(launch({ ECC_BIN: command }), { command, prefix: [] });
});

test('reject ambiguous, missing and shell-based launchers without falling back', () => {
  for (const val of ['ecc', 'ecc.exe', 'D:\\tools\\ecc.cmd', 'D:\\tools\\ecc.bat']) {
    assert.throws(() => launch({ ECC_BIN: val }), /ECC_BIN/);
  }
  assert.throws(() => launch({ ECC_CLI_JS: 'D:\\absent.js' }, { isFile: () => false }), /ECC_CLI_JS/);
  assert.throws(() => launch({ ECC_CLI_JS: 'cli.js' }), /ECC_CLI_JS/);
});

test('resolve only the expected npm bin layout and require lint support', () => {
  const env = { APPDATA: 'D:\\User A\\AppData\\Roaming' };
  const dir = win32.join(env.APPDATA, 'npm', 'node_modules', 'elegant-character-card');
  const isFile = file => file.startsWith(dir + '\\');
  const readManifest = () => ({ name: 'elegant-character-card', bin: { ecc: 'dist/cli/index.js' } });
  assert.deepEqual(launch(env, { isFile, readManifest }), {
    command: execPath, prefix: [win32.join(dir, 'dist', 'cli', 'index.js')],
  });
  assert.throws(() => launch(env, { isFile: file => isFile(file) && !file.endsWith('lint.js'), readManifest }), /ECC_CLI_JS/);
  assert.throws(() => launch(env, { isFile, readManifest: () => ({ name: 'other' }) }), /ECC_CLI_JS/);
});

test('accepts a fully qualified UNC path as a single script argument', () => {
  const entry = '\\\\server\\开发 工具\\ECC\\dist\\cli\\index.js';
  assert.deepEqual(launch({ ECC_CLI_JS: entry }), { command: execPath, prefix: [entry] });
});

test('ignores Windows npm roots without a drive or UNC share', () => {
  const readManifest = () => {
    assert.fail('must not read a manifest from a drive-relative root');
  };
  assert.throws(() => launch({ npm_config_prefix: '\\tools' }, {
    isFile: file => file.startsWith('\\tools\\'),
    readManifest,
  }), /ECC_CLI_JS/);
});

test('preserves PATH lookup and explicit launchers on Termux', () => {
  const options = { platform: 'android', execPath: '/usr/bin/node', isFile: () => true };
  const entry = '/somewhere/ECC CLI/dist/cli/index.js';
  assert.deepEqual(resolveEccLauncher({ ...options, env: {} }), { command: 'ecc', prefix: [] });
  assert.deepEqual(resolveEccLauncher({ ...options, env: { ECC_CLI_JS: entry } }), {
    command: options.execPath, prefix: [entry],
  });
});

test('reads prefix from USERPROFILE .npmrc with quotes and comments', () => {
  const npmrc = 'C:\\Users\\Alice\\.npmrc';
  const dir = 'D:\\npm\\custom-global\\node_modules\\elegant-character-card';
  const isFile = file => file === npmrc || file.startsWith(dir + '\\');
  const readText = file => {
    assert.equal(file, npmrc);
    return '# user npm config\n; comment\nprefix = "D:\\npm\\custom-global"\n';
  };
  const readManifest = () => ({ name: 'elegant-character-card', bin: { ecc: 'dist/cli/index.js' } });
  assert.deepEqual(launch({ USERPROFILE: 'C:\\Users\\Alice' }, { isFile, readText, readManifest }), {
    command: execPath, prefix: [win32.join(dir, 'dist', 'cli', 'index.js')],
  });
});

test('supports NPM_CONFIG_PREFIX and ignores relative or unexpanded .npmrc prefix', () => {
  const npmrc = 'C:\\Users\\Alice\\.npmrc';
  const dir = 'E:\\npm-root\\node_modules\\elegant-character-card';
  const isFile = file => file === npmrc || file.startsWith(dir + '\\');
  const readText = () => 'prefix=\\tools\n';
  const readManifest = () => ({ name: 'elegant-character-card', bin: { ecc: 'dist/cli/index.js' } });
  assert.deepEqual(launch({ USERPROFILE: 'C:\\Users\\Alice', NPM_CONFIG_PREFIX: 'E:\\npm-root' }, {
    isFile, readText, readManifest,
  }), { command: execPath, prefix: [win32.join(dir, 'dist', 'cli', 'index.js')] });

  assert.throws(() => launch({ USERPROFILE: 'C:\\Users\\Alice' }, {
    isFile: file => file === npmrc,
    readText: () => 'prefix=${APPDATA}\\npm\n',
    readManifest: () => assert.fail('must not read manifest from unexpanded prefix'),
  }), /ECC_CLI_JS/);
});

test('discovers node_modules from PATH bin dir without executing ecc.cmd', () => {
  const binDir = 'D:\\npm\\path-global';
  const dir = win32.join(binDir, 'node_modules', 'elegant-character-card');
  const isFile = file => file === win32.join(binDir, 'ecc.cmd') || file.startsWith(dir + '\\');
  const readManifest = () => ({ name: 'elegant-character-card', bin: { ecc: 'dist/cli/index.js' } });
  const result = launch({ PATH: `C:\\Windows\\System32;"${binDir}"` }, { isFile, readManifest });
  assert.deepEqual(result, {
    command: execPath, prefix: [win32.join(dir, 'dist', 'cli', 'index.js')],
  });
  assert.equal(result.command, execPath);
});
