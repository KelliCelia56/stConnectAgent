import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, createConnection } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const loopback = '127.0.0.1';

export function validateSshConfig(cfg) {
  const { sshHost, sshUser, sshPort, identityFile, remotePort = 17381, localPort = 0,
    strictHostKeyChecking = 'yes', sshBin = 'ssh' } = cfg;
  function validTarget(value) {
    return typeof value === 'string' && value.length > 0 && !/^-/u.test(value) && !/[\s\p{Cc}]/u.test(value);
  }
  function port(value, key, min) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value)))
      throw Error('Invalid ' + key);
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > 65535) throw Error('Invalid ' + key);
    return n;
  }
  if (!validTarget(sshHost)) throw Error('Invalid sshHost');
  if (sshUser !== undefined && !validTarget(sshUser)) throw Error('Invalid sshUser');
  if (!['yes', 'accept-new'].includes(strictHostKeyChecking)) throw Error('Invalid strictHostKeyChecking');
  if (identityFile !== undefined && (typeof identityFile !== 'string' || identityFile.includes('\0')))
    throw Error('Invalid identityFile');
  if (typeof sshBin !== 'string' || !sshBin || sshBin.includes('\0')) throw Error('Invalid sshBin');
  return { sshHost, sshUser, sshPort: sshPort === undefined ? undefined : port(sshPort, 'sshPort', 1),
    remotePort: port(remotePort, 'remotePort', 1), localPort: port(localPort, 'localPort', 0),
    strictHostKeyChecking, identityFile, sshBin };
}

export function buildSshArgs(cfg, resolvedLocalPort) {
  const target = cfg.sshUser ? cfg.sshUser + '@' + cfg.sshHost : cfg.sshHost;
  return [
    '-N', '-T', '-o', 'ExitOnForwardFailure=yes', '-o', 'BatchMode=yes',
    '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
    '-o', 'StrictHostKeyChecking=' + cfg.strictHostKeyChecking,
    ...(cfg.identityFile ? ['-i', cfg.identityFile] : []),
    ...(cfg.sshPort ? ['-p', String(cfg.sshPort)] : []),
    '-L', loopback + ':' + resolvedLocalPort + ':' + loopback + ':' + cfg.remotePort, target
  ];
}

export async function allocateLoopbackPort() {
  const server = createServer();
  const listening = once(server, 'listening');
  server.listen(0, loopback);
  await listening;
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

export async function waitForTcpPort(port, { timeoutMs = 10000, signal } = {}) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const readySignal = signal ? AbortSignal.any([deadline, signal]) : deadline;
  while (!readySignal.aborted) {
    const socket = createConnection({ host: loopback, port });
    try {
      await once(socket, 'connect', { signal: readySignal });
      return;
    } catch {
      await sleep(100, undefined, { signal: readySignal }).catch(() => {});
    } finally { socket.destroy(); }
  }
  throw Error('SSH forward did not become ready');
}

export function createSshTunnel(rawConfig, { spawnFn = spawn, onStateChange } = {}) {
  const cfg = validateSshConfig(rawConfig);
  let state = 'disconnected', localPort = 0, reconnectCount = 0, lastError = null;
  let attempt, child, starting, stopping, timer;
  let delay = 2000;

  function status() {
    return { state, host: cfg.sshHost, remotePort: cfg.remotePort, localPort, reconnectCount, lastError };
  }
  function transition(next) {
    state = next;
    onStateChange?.(status());
  }
  function schedule() {
    if (timer || stopping) return;
    timer = setTimeout(() => {
      timer = undefined;
      reconnectCount++;
      start().catch(() => {});
    }, delay);
    timer.unref();
    delay = Math.min(delay * 2, 30000);
  }
  async function terminate(proc) {
    if (!proc || proc.closed) return;
    proc.handle.kill('SIGTERM');
    const timeout = new AbortController();
    try {
      await Promise.race([proc.done, sleep(2000, undefined, { signal: timeout.signal, ref: false })]);
    } finally { timeout.abort(); }
    if (!proc.closed) {
      proc.handle.kill('SIGKILL');
      await proc.done;
    }
  }
  async function connect(controller) {
    transition('connecting');
    let proc;
    try {
      const port = cfg.localPort || await allocateLoopbackPort();
      controller.signal.throwIfAborted();
      const handle = spawnFn(cfg.sshBin, buildSshArgs(cfg, port), {
        shell: false, windowsHide: true, stdio: 'ignore'
      });
      proc = child = { handle, closed: false };
      proc.done = new Promise(resolve => handle.once('close', () => {
        proc.closed = true;
        resolve();
      }));
      function disconnected(message) {
        if (attempt !== controller || controller.signal.aborted) return;
        controller.abort();
        localPort = 0;
        lastError = message;
        transition('disconnected');
        if (!starting) schedule();
      }
      handle.once('error', () => disconnected('SSH process error'));
      handle.once('exit', () => disconnected('SSH process exited'));
      await waitForTcpPort(port, { signal: controller.signal });
      controller.signal.throwIfAborted();
      localPort = port;
      lastError = null;
      delay = 2000;
      transition('connected');
    } catch {
      await terminate(proc);
      if (!stopping) {
        lastError ??= 'SSH forward did not become ready';
        if (state !== 'disconnected') transition('disconnected');
        schedule();
      }
      throw Error('SSH tunnel unavailable');
    }
  }
  function start() {
    if (stopping) return stopping.then(start);
    if (starting) return starting;
    if (state === 'connected') return Promise.resolve();
    if (timer) return Promise.reject(Error('SSH tunnel unavailable'));
    attempt = new AbortController();
    // Publish the promise before notifying state listeners.
    const controller = attempt;
    starting = Promise.resolve().then(() => connect(controller)).finally(() => { starting = undefined; });
    return starting;
  }
  function stop() {
    if (stopping) return stopping;
    const active = starting;
    stopping = Promise.resolve().then(async () => {
      clearTimeout(timer);
      timer = undefined;
      attempt?.abort();
      if (active) await active.catch(() => {});
      await terminate(child);
      child = undefined;
      localPort = 0;
      delay = 2000;
      if (state !== 'disconnected') transition('disconnected');
    }).finally(() => { stopping = undefined; });
    return stopping;
  }
  return { start, stop, status, async reconnect() { await stop(); reconnectCount++; await start(); } };
}
