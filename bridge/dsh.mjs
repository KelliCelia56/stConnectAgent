import path from 'node:path';
import { homedir } from 'node:os';
import { statSync, readFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { windowsNpmPrefixes } from '../probes/ecc/launcher.mjs';
import { fail, loopback } from './security.mjs';

const exists = file => {
  try { return statSync(file).isFile(); } catch { return false; }
};
const unavailable = () => fail(503, 'dsh-unavailable');

function desktops(env) {
  const folder = 'DeepSeek Harness';
  return [env.STCA_DSH_DESKTOP_EXE || env.P0_DSH_DESKTOP_EXE,
    env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs', folder, folder + '.exe'),
    env.ProgramFiles && path.win32.join(env.ProgramFiles, folder, folder + '.exe')].filter(Boolean);
}

// Plain Node cannot traverse Electron's app.asar.
function manifest(file, exe) {
  if (!exe) return JSON.parse(readFileSync(file, 'utf8'));
  const result = spawnSync(exe, ['-e', 'process.stdout.write(JSON.stringify(require(process.argv[1])))', file],
    { windowsHide: true, timeout: 8000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  return JSON.parse(result.stdout);
}

export function discoverDshRuntime({ env = process.env, platform = process.platform, execPath = process.execPath,
  isFile = exists, readManifest = manifest } = {}) {
  const win = platform === 'win32', p = win ? path.win32 : path.posix;
  const pkg = env.STCA_DSH_PACKAGE || env.P0_DSH_PACKAGE;
  const candidates = [];
  if (win) for (const exe of desktops(env)) {
    if (isFile(exe)) candidates.push([p.join(p.dirname(exe), 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh'), exe]);
  }
  if (pkg) candidates.push([p.resolve(pkg)]);
  const roots = win ? windowsNpmPrefixes({ env, execPath, isFile, binName: 'dsh' })
    : [env.npm_config_prefix, env.NPM_CONFIG_PREFIX, env.PREFIX, p.dirname(execPath), '/usr/local'];
  for (const root of new Set(roots.filter(Boolean))) {
    for (const sub of ['node_modules', 'lib/node_modules'])
      candidates.push([p.join(root, sub, '@deepseek-ai/dsh')]);
  }
  for (const [pkgPath, exePath] of candidates) {
    try {
      const { name, version } = readManifest(p.join(pkgPath, 'package.json'), exePath);
      const match = /^(\d+)\.(\d+)\.\d+(?:[-+][\w.+-]+)?$/.exec(version);
      if (name !== '@deepseek-ai/dsh' || !match || (+match[1] === 0 && +match[2] < 3)) continue;
      const binJs = p.join(pkgPath, 'lib/bin.js');
      if (!exePath && !isFile(binJs)) continue;
      return { kind: exePath ? 'electron-as-node' : 'node-package', command: exePath || execPath,
        pkgPath, binJs, ...(exePath && { exePath }), version };
    } catch { /* Continue past absent or broken installs. */ }
  }
  return null;
}

function credentials(raw, token) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' || ![loopback, 'localhost', '[::1]'].includes(url.hostname) ||
        url.username || url.password || url.pathname !== '/' || url.hash ||
        raw.split('/')[2] !== url.host || (token && url.search)) unavailable();
    token ||= url.searchParams.get('token');
    if (!token) unavailable();
    return { origin: url.origin, token };
  } catch { unavailable(); }
}

async function loginFile(file) {
  const script = [
    '$ErrorActionPreference="Stop"', 'Add-Type -AssemblyName System.Security',
    '$bytes=[IO.File]::ReadAllBytes($env:STCA_DSH_LOGIN_FILE)',
    '$plain=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Write([Text.Encoding]::UTF8.GetString($plain))'
  ].join(';');
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: 10000, env: { ...process.env, STCA_DSH_LOGIN_FILE: file } });
  const data = JSON.parse(stdout);
  return credentials(data.origin || data.url, data.token);
}

const announcement = new RegExp('http://' + loopback.replaceAll('.', '\\.') + ':\\d+/\\?token=[\\w-]+(?=\\s|\\x1b)');
function capture(child, desktop) {
  return new Promise((resolve, reject) => {
    let done = false;
    const buffers = new Map();
    const timer = setTimeout(() => finish(), 45000);
    function finish(url) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      buffers.clear();
      if (desktop) {
        child.unref();
        child.stdout.unref();
        child.stderr.unref();
      }
      if (url) resolve(credentials(url));
      else reject(Error('Launch failed'));
    }
    child.once('error', () => finish());
    child.once('close', () => finish());
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', chunk => {
        if (done || (desktop && stream === child.stderr)) return;
        const data = ((buffers.get(stream) || '') + chunk).slice(-16384);
        buffers.set(stream, data);
        const url = announcement.exec(data)?.[0];
        if (url) finish(url);
      });
    }
  });
}

export class DshClient {
  #config;
  #login;
  #cookie;
  #connecting;
  #child;
  #runtime;
  reconnectCount = 0;

  constructor(config = {}) {
    this.#config = config;
    this.mode = config.dshMode || (process.platform === 'win32' ? 'self-hosted' : 'external');
  }

  status() {
    return { mode: this.mode, connected: !!this.#cookie, ready: !!this.#cookie,
      version: this.#runtime?.version ?? null, warning: this.warning, reconnectCount: this.reconnectCount };
  }

  async #launch() {
    const c = this.#config;
    if (this.mode === 'external') {
      const base = c.dshUrl || 'http://' + loopback + ':3080';
      if (c.dshToken) return credentials(base, c.dshToken);
      const file = await open(c.dshUrlFile || path.join(homedir(), '.dsh-web-url'));
      try {
        this.warning = process.platform !== 'win32' && ((await file.stat()).mode & 0o777) !== 0o600
          ? 'Set dsh URL file permissions to 0600' : undefined;
        const login = credentials((await file.readFile('utf8')).trim());
        return c.dshUrl ? credentials(base, login.token) : login;
      } finally { await file.close(); }
    }
    const env = { ...process.env, ...c.dshEnv };
    if (c.dshDesktopExe) env.STCA_DSH_DESKTOP_EXE = c.dshDesktopExe;
    if (c.dshPackage) env.STCA_DSH_PACKAGE = c.dshPackage;
    const desktop = this.mode === 'desktop-capture';
    if (desktop && process.platform === 'win32' && c.dshLoginFile) return loginFile(c.dshLoginFile);
    if (!desktop && this.mode !== 'self-hosted') unavailable();
    if (this.#login) return this.#login;
    let command, args = [];
    delete env.ELECTRON_RUN_AS_NODE;
    if (desktop) command = desktops(env).find(exists);
    else {
      const runtime = this.#runtime = discoverDshRuntime({ env });
      if (!runtime) unavailable();
      command = runtime.command;
      if (runtime.exePath) env.ELECTRON_RUN_AS_NODE = '1';
      if (c.dshHome) env.DSH_HOME = c.dshHome;
      env.NO_PROXY = env.no_proxy = loopback + ',localhost';
      args = ['--expose-internals', runtime.binJs, 'web', '--no-open', '--host', loopback, '--port', String(c.dshPort || 0)];
      for (const patch of (c.dshPatch || env.STCA_DSH_PATCH || '').split(',')) {
        if (patch.trim()) args.push('--patch', patch.trim());
      }
    }
    if (!command) unavailable();
    for (const key of Object.keys(env)) if (/^(STCA_|P0_DSH_)/i.test(key)) delete env[key];
    const child = spawn(command, args, { env, windowsHide: !desktop, stdio: ['ignore','pipe','pipe'] });
    if (!desktop) this.#child = child;
    child.once('close', () => {
      if (desktop || this.#child === child) this.#cookie = this.#login = this.#child = undefined;
    });
    try { return await capture(child, desktop); }
    catch { await this.stop(); unavailable(); }
  }

  async #exchange() {
    this.#login = await this.#launch();
    const url = new URL('/connect', this.#login.origin);
    url.searchParams.set('token', this.#login.token);
    url.searchParams.set('interactions', 'none');
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    await res.body?.cancel();
    const cookie = res.headers.getSetCookie().find(v => /^dsh-auth-[^=;]+=.[^;]*/.test(v));
    if (res.status !== 302 || !cookie) unavailable();
    this.#cookie = cookie.split(';')[0];
  }

  async connect() {
    if (this.#cookie) return;
    this.#connecting ??= this.#exchange().catch(unavailable).finally(() => { this.#connecting = null; });
    await this.#connecting;
  }

  async rpc(method, request = {}, beforeRetry, emptyArgs = false) {
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.connect();
      if (attempt) await beforeRetry?.();
      const rpcId = randomUUID(), cookie = this.#cookie;
      const res = await fetch(new URL('/api/' + method, this.#login.origin), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(35000),
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: emptyArgs ? {} : { request } } })
      }).catch(unavailable);
      if (!res.ok) {
        await res.body?.cancel();
        if ([401,403].includes(res.status)) {
          if (cookie === this.#cookie) { this.#cookie = null; this.reconnectCount++; }
          if (!attempt) continue;
        }
        fail(502, 'dsh-http-failed');
      }
      const data = await res.json().catch(unavailable);
      // rc.2 declares zero arguments for catalog methods.
      if (!emptyArgs && ['permissionPresets/catalog','models/catalog'].includes(method) &&
          data?.rpcId === rpcId && data.result?.error?.code === 'gateway/arguments-invalid')
        return this.rpc(method, request, beforeRetry, true);
      if (data?.type !== 'server-response' || data.rpcId !== rpcId || !data.result?.ok) fail(502, 'dsh-rpc-failed');
      return data.result.value;
    }
  }

  async ensureWorkspace(dirPath) {
    try {
      const res = await this.rpc('workspace/create', { path: dirPath });
      if (res?.workspace?.workspaceId) {
        const { workspaceId, path, title } = res.workspace;
        return { workspace: { workspaceId: String(workspaceId), path, title }, created: Boolean(res.created) };
      }
    } catch { /* Hosts without workspace support can still create a session by cwd. */ }
    return null;
  }

  async listWorkspaces() { return []; }

  async listModels() {
    return { ...await this.rpc('models/catalog'), sharedInstanceWarning: this.mode !== 'self-hosted' };
  }

  async stop() {
    this.#cookie = this.#login = undefined;
    const child = this.#child;
    if (!child || child.exitCode !== null || child.signalCode) return;
    const closed = new Promise(resolve => child.once('close', resolve));
    child.kill('SIGTERM');
    await Promise.race([closed, sleep(2500, null, { ref: false })]);
    if (child.exitCode === null && !child.signalCode) { child.kill('SIGKILL'); await closed; }
  }
}

export const createDshManager = config => new DshClient(config);
