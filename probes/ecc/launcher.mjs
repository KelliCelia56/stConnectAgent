import { readFileSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

function fileExists(path) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function isQualifiedWin32(value) {
  return typeof value === 'string' && win32.isAbsolute(value) && win32.parse(value).root.length >= 3;
}

function stripQuotes(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseNpmrcPrefix(content) {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const match = /^prefix\s*=\s*(.+?)\s*$/i.exec(line);
    if (!match) continue;
    const value = stripQuotes(match[1]);
    if (!value || value.includes('\0') || value.includes('${')) continue;
    return value;
  }
  return undefined;
}

// Discover Windows npm global prefix candidates from env, .npmrc files, and PATH bin dirs.
// Never call os.homedir() so isolated tests without USERPROFILE stay host-independent.
export function windowsNpmPrefixes({
  env = process.env,
  execPath = process.execPath,
  isFile = fileExists,
  readText = path => readFileSync(path, 'utf8'),
  binName,
} = {}) {
  const candidates = [env.npm_config_prefix, env.NPM_CONFIG_PREFIX];
  const npmrcFiles = [
    env.npm_config_userconfig,
    env.NPM_CONFIG_USERCONFIG,
    env.USERPROFILE && win32.join(env.USERPROFILE, '.npmrc'),
    env.HOME && win32.join(env.HOME, '.npmrc'),
    execPath && win32.join(win32.dirname(execPath), 'etc', 'npmrc'),
    env.APPDATA && win32.join(env.APPDATA, 'npm', 'etc', 'npmrc'),
  ].filter(Boolean);
  for (const file of new Set(npmrcFiles)) {
    if (!isQualifiedWin32(file) || !isFile(file)) continue;
    try {
      const prefix = parseNpmrcPrefix(readText(file));
      if (prefix) candidates.push(prefix);
    } catch {}
  }
  if (env.APPDATA) candidates.push(win32.join(env.APPDATA, 'npm'));
  const rawPath = env.PATH || env.Path;
  if (binName && typeof rawPath === 'string') {
    for (const rawEntry of rawPath.split(';')) {
      const dir = stripQuotes(rawEntry);
      if (!isQualifiedWin32(dir)) continue;
      if ([`${binName}.cmd`, `${binName}.ps1`, binName].some(name => isFile(win32.join(dir, name)))) {
        candidates.push(dir);
      }
    }
  }
  if (execPath) candidates.push(win32.dirname(execPath));
  const unique = [];
  for (const candidate of candidates) {
    if (isQualifiedWin32(candidate) && !unique.includes(candidate)) unique.push(candidate);
  }
  return unique;
}

// Select a fixed executable and prepend the entry script as one argument. Never execute
// npm's .cmd wrappers or concatenate a shell command with a repository path.
export function resolveEccLauncher({
  env = process.env,
  platform = process.platform,
  execPath = process.execPath,
  projectRoot = fileURLToPath(new URL('../../', import.meta.url)),
  isFile = fileExists,
  readManifest = path => JSON.parse(readFileSync(path, 'utf8')),
  readText = path => readFileSync(path, 'utf8'),
} = {}) {
  const windows = platform === 'win32';
  const path = windows ? win32 : posix;
  const isFullyQualified = value =>
    path.isAbsolute(value) && (!windows || path.parse(value).root.length >= 3);
  const nodeCli = entry => ({ command: execPath, prefix: [entry] });
  function requireFile(setting, value, extension) {
    if (!isFullyQualified(value) || !extension.test(value) || !isFile(value)) {
      throw Error(setting + ' requires an existing absolute path' +
        (setting === 'ECC_CLI_JS' ? ' to dist/cli/index.js' : windows ? ' to a native .exe' : ''));
    }
    return value;
  }
  if (env.ECC_CLI_JS) return nodeCli(requireFile('ECC_CLI_JS', env.ECC_CLI_JS, /\.[cm]?js$/i));
  if (env.ECC_BIN) {
    return { command: requireFile('ECC_BIN', env.ECC_BIN, windows ? /\.exe$/i : /./), prefix: [] };
  }
  if (!windows) return { command: 'ecc', prefix: [] };

  // The fork retains the original npm package name. Restrict discovery to conventional
  // installation roots, verify the expected bin mapping and probe-required subcommands.
  const roots = [
    projectRoot,
    ...windowsNpmPrefixes({ env, execPath, isFile, readText, binName: 'ecc' }),
  ];
  for (const root of new Set(roots)) {
    if (!root || !isFullyQualified(root)) continue;
    const dir = path.join(root, 'node_modules', 'elegant-character-card');
    const manifest = path.join(dir, 'package.json');
    if (!isFile(manifest)) continue;
    const pkg = readManifest(manifest);
    if (pkg.name !== 'elegant-character-card' || !['dist/cli/index.js', './dist/cli/index.js'].includes(pkg.bin?.ecc)) continue;
    const files = ['index.js', 'commands/lint.js', 'commands/repo.js', 'commands/validate.js', 'commands/build.js'];
    const cli = path.join(dir, 'dist', 'cli');
    if (files.every(file => isFile(path.join(cli, file)))) return nodeCli(path.join(cli, 'index.js'));
  }
  throw Error('No compatible ECC installation found. Set ECC_CLI_JS to the absolute path of the fork’s dist/cli/index.js or ECC_BIN to its native .exe.');
}
