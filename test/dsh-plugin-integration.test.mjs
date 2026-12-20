import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fixture } from '../probes/dsh/fixture.mjs';
import { fixturePng, makeCard, revisedText } from '../probes/ecc/fixture.mjs';
import { discoverDshRuntime } from '../bridge/dsh.mjs';
import { loopback } from '../bridge/security.mjs';
import { resolveEccLauncher } from '../probes/ecc/launcher.mjs';
import { allocateLoopbackPort } from '../st-server-plugin/tunnel.mjs';

const enabled = process.env.STCA_DSH_DESKTOP_EXE || process.env.P0_DSH_DESKTOP_EXE ||
  process.env.STCA_DSH_PACKAGE;

test('real DSH hosts the bridge and edits a card with downgraded permissions',
  { skip: !enabled, timeout: 150000 }, async t => {
    const runtime = discoverDshRuntime();
    assert.ok(runtime, 'Could not find the requested DSH runtime');
    assert.match(runtime.version, /^0\.3\./);
    const home = await mkdtemp(path.join(tmpdir(), 'stca-plugin-'));
    const dshHome = path.join(home, '.dsh');
    const stateRoot = path.join(home, 'state'), dshTmp = path.join(home, 'tmp');
    let mock, child, closed, jobsRoot;
    t.after(async () => {
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await Promise.race([closed, sleep(3000, undefined, { ref: false })]);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
      await closed;
      mock?.close();
      if (jobsRoot) await rm(jobsRoot, { recursive: true, force: true, maxRetries: 5 });
      await rm(home, { recursive: true, force: true, maxRetries: 5 });
    });
    let jobsParent = home;
    if (process.platform === 'win32') {
      // DSH walks the workspace ancestors looking for .git. The sandbox can deny profile traversal.
      try { await realpath(process.env.USERPROFILE); } catch { jobsParent = process.cwd(); }
    }
    jobsRoot = await mkdtemp(path.join(jobsParent, 'stca-workspaces-'));
    await mkdir(dshTmp);
    mock = await fixture();
    const port = await allocateLoopbackPort();
    const installer = fileURLToPath(new URL('../scripts/install-dsh-plugin.mjs', import.meta.url));
    const installed = spawnSync(process.execPath, [installer, '--home-patch', '--dsh-home', dshHome,
      '--port', String(port), '--jobs-root', jobsRoot], { windowsHide: true });
    assert.equal(installed.status, 0, 'Could not install the isolated Cordis patch');

    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(PATH|PREFIX|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/i.test(key)));
    const ecc = resolveEccLauncher();
    Object.assign(env, {
      ...(ecc.prefix.length ? { ECC_CLI_JS: ecc.prefix[0] } : process.env.ECC_BIN ? { ECC_BIN: ecc.command } : {}),
      ...(runtime.exePath && { ELECTRON_RUN_AS_NODE: '1' }),
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      TMP: dshTmp, TEMP: dshTmp, TMPDIR: dshTmp, DSH_HOME: dshHome,
      STCA_STATE_ROOT: stateRoot, DSH_PERMISSION_MODE: 'danger-full-access', DSH_TELEMETRY_DISABLED: '1',
      DEEPSEEK_API_KEY: 'synthetic', DEEPSEEK_BASE_URL: mock.base, DEEPSEEK_SEARCH_BASE_URL: mock.base,
      NO_PROXY: loopback + ',localhost'
    });
    child = spawn(runtime.command, ['--expose-internals', runtime.binJs, 'web', '--no-open', '--host',
      loopback, '--port', '0'], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    closed = once(child, 'close');
    closed.catch(() => {});
    let started = false, pluginFailed = false;
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      let tail = '';
      stream.on('data', chunk => {
        tail = (tail + chunk).slice(-4096);
        started ||= tail.includes('Web UI');
        pluginFailed ||= tail.includes('[st-connect-agent] failed to start bridge');
      });
    }
    let token;
    const deadline = Date.now() + 40000;
    while (Date.now() < deadline && child.exitCode === null && !pluginFailed) {
      try {
        token = (await readFile(path.join(stateRoot, 'pair-token'), 'utf8')).trim();
        const response = await fetch('http://' + loopback + ':' + port + '/v1/health', {
          headers: { origin: 'http://localhost:8000', authorization: 'Bearer ' + token },
          signal: AbortSignal.timeout(1000)
        });
        await response.body.cancel();
        if (response.ok) break;
      } catch {}
      await sleep(100);
    }
    assert.ok(token && !pluginFailed, 'DSH plugin did not start (web announced: ' + started + ')');
    async function request(route, body, expected = 200) {
      const response = await fetch('http://' + loopback + ':' + port + '/v1/' + route, {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body), signal: AbortSignal.timeout(45000),
        headers: { origin: 'http://localhost:8000', 'content-type': 'application/json',
          authorization: 'Bearer ' + token, 'x-stca-user-scope': 'test' }
      });
      const result = await response.json();
      assert.equal(response.status, expected, route + ' ' + (result.error ?? ''));
      return result;
    }
    const { dsh } = await request('health');
    assert.equal(dsh.mode, 'in-process');
    assert.equal(dsh.ready, true);
    assert.equal((await request('models')).sharedInstanceWarning, true);

    const edgeCard = makeCard();
    Object.assign(edgeCard.data, { group_only_greetings: ['group'], p0_extra: { retained: true } });
    edgeCard.data.extensions.world = '';
    const job = await request('jobs', { pngBase64: fixturePng(edgeCard).toString('base64'),
      owner: { userScope: 'test', avatar: 'test.png', cardName: edgeCard.name, chatId: 'test' } }, 201);
    const relCard = job.jobId + '/' + job.repoDir;
    const rule = { title: 'Chat', text: 'Stay brief', reason: 'Local preference' };
    const actions = [
      ['edit', { file_path: relCard + '/description.md', old_string: edgeCard.description, new_string: revisedText }],
      ['write', { file_path: '../outside.md', content: 'denied' }],
      '```stca-chat-rule\n' + JSON.stringify(rule) + '\n```'
    ];
    mock.next = () => actions.shift() ?? 'Done';
    const chat = (action, body) => request('jobs/' + job.jobId + '/chat/' + action, body);
    const sent = await chat('send', { message: 'P0_TASK edit the description', permissionPreset: 'workspace-write' });
    assert.equal(sent.permissionPreset, 'workspace-write');
    const meta = JSON.parse(await readFile(path.join(stateRoot, 'jobs', job.jobId, 'meta.json'), 'utf8'));
    assert.equal(meta.verifiedPermissionPreset, 'workspace-write');
    assert.ok(meta.workspaceId, 'In-process session should be attached to a DSH workspace');
    let turn;
    for (let i = 0; i < 3; i++) {
      turn = await chat('wait', { afterSeq: turn?.cursor ?? 0, timeoutMs: 15000 });
      if (turn.reason === 'idle') break;
    }
    assert.equal(turn.turnEndKind, 'completed', 'Fixture calls: ' + mock.calls);
    assert.deepEqual(turn.chatRuleSuggestion, rule);
    assert.ok(mock.toolResults.some(result => result.includes('file access denied under workspace-write mode')));
    const repo = path.join(jobsRoot, job.jobId, job.repoDir);
    await assert.rejects(readFile(path.join(jobsRoot, '../outside.md')), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(repo, 'description.md'), 'utf8'), revisedText);
    const wsStore = JSON.parse(await readFile(path.join(dshHome, 'storages', 'workspace.json'), 'utf8'));
    const realJobsRoot = await realpath(jobsRoot);
    const wsEntry = Object.values(wsStore.tables?.workspaces || wsStore.workspaces || {}).find(w => w.path === realJobsRoot ||
      (process.platform === 'win32' && w.path?.toLowerCase() === realJobsRoot.toLowerCase()));
    assert.ok(wsEntry, 'jobsRoot should be registered in DSH workspace.json');
    assert.ok(wsEntry.sessionIds?.includes(meta.dshSessionId), 'Session should belong to jobsRoot workspace');
  });

const hasPnpm = Boolean(enabled) && spawnSync(
  process.platform === 'win32' ? 'cmd.exe' : 'pnpm',
  process.platform === 'win32' ? ['/c', 'pnpm', '--version'] : ['--version'],
  { shell: false, windowsHide: true }
).status === 0;

test('real DSH installs the repo as a Git dsh.bundle and boots without ECC',
  { skip: !enabled || !hasPnpm, timeout: 120000 }, async t => {
    const runtime = discoverDshRuntime();
    assert.ok(runtime, 'Could not find the requested DSH runtime');
    const home = await mkdtemp(path.join(tmpdir(), 'stca-bundle-'));
    const repoSrc = fileURLToPath(new URL('../', import.meta.url));
    const gitRepo = path.join(home, 'repo');
    const dshHome = path.join(home, '.dsh');
    const stateRoot = path.join(home, 'state');
    const dshTmp = path.join(home, 'tmp');
    let jobsParent = home;
    if (process.platform === 'win32') {
      try { await realpath(process.env.USERPROFILE); } catch { jobsParent = process.cwd(); }
    }
    const jobsRoot = await mkdtemp(path.join(jobsParent, 'stca-workspaces-'));
    let child, closed;
    t.after(async () => {
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await Promise.race([closed, sleep(3000, undefined, { ref: false })]);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
      await closed;
      await rm(jobsRoot, { recursive: true, force: true, maxRetries: 5 });
      await rm(home, { recursive: true, force: true, maxRetries: 5 });
    });

    await mkdir(gitRepo, { recursive: true });
    await mkdir(dshTmp, { recursive: true });
    const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: repoSrc, encoding: 'utf8', windowsHide: true
    });
    assert.equal(listed.status, 0, listed.stderr);
    for (const rel of listed.stdout.split('\0').filter(Boolean)) {
      const src = path.join(repoSrc, rel);
      const info = await stat(src).catch(() => null);
      if (!info) continue;
      const dst = path.join(gitRepo, rel);
      await mkdir(path.dirname(dst), { recursive: true });
      await cp(src, dst, { recursive: true });
    }
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com'
    };
    assert.equal(spawnSync('git', ['init', '-b', 'main'], { cwd: gitRepo, env: gitEnv, windowsHide: true }).status, 0);
    assert.equal(spawnSync('git', ['add', '-A'], { cwd: gitRepo, env: gitEnv, windowsHide: true }).status, 0);
    assert.equal(spawnSync('git', ['commit', '-m', 'probe', '--no-gpg-sign'], {
      cwd: gitRepo, env: gitEnv, windowsHide: true
    }).status, 0);

    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(PATH|PREFIX|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/i.test(key)));
    if (runtime.exePath) {
      const bundledPnpm = path.join(path.dirname(runtime.exePath), 'resources', 'runtime', 'primary-runtime',
        'dependencies', 'pnpm', 'bin', 'pnpm.cjs');
      const bundledPnpmOk = await stat(bundledPnpm).then(s => s.isFile()).catch(() => false);
      if (bundledPnpmOk) {
        const shimDir = path.join(home, 'bin');
        await mkdir(shimDir, { recursive: true });
        if (process.platform === 'win32') {
          await writeFile(path.join(shimDir, 'pnpm.cmd'), `@echo off\r\n"${process.execPath}" "${bundledPnpm}" %*\r\n`);
        } else {
          await writeFile(path.join(shimDir, 'pnpm'), `#!/bin/sh\nexec "${process.execPath}" "${bundledPnpm}" "$@"\n`, { mode: 0o755 });
        }
        const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
        env[pathKey] = shimDir + path.delimiter + (env[pathKey] || '');
      }
    }
    if (process.env.COREPACK_HOME) env.COREPACK_HOME = process.env.COREPACK_HOME;
    else if (process.platform === 'win32' && process.env.LOCALAPPDATA)
      env.COREPACK_HOME = path.join(process.env.LOCALAPPDATA, 'node', 'corepack');
    Object.assign(env, {
      ...(runtime.exePath && { ELECTRON_RUN_AS_NODE: '1' }),
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      TMP: dshTmp, TEMP: dshTmp, TMPDIR: dshTmp,
      DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: '1',
      STCA_STATE_ROOT: stateRoot, STCA_JOBS_ROOT: jobsRoot,
      ECC_BIN: path.join(home, 'missing-ecc.exe'),
      DEEPSEEK_API_KEY: 'synthetic', NO_PROXY: loopback + ',localhost'
    });
    const repoUrl = 'git+file://' + (gitRepo.startsWith('/') ? '' : '/') + gitRepo.replaceAll('\\', '/');
    const added = spawnSync(runtime.command, ['--expose-internals', runtime.binJs, 'plugin', '--profile', 'web', 'add', repoUrl], {
      cwd: home, env, encoding: 'utf8', windowsHide: true, timeout: 60000
    });
    assert.equal(added.status, 0, (added.stdout ?? '') + '\n' + (added.stderr ?? ''));

    const profileDir = path.join(dshHome, 'profiles', 'web');
    const profilePkg = JSON.parse(await readFile(path.join(profileDir, 'package.json'), 'utf8'));
    assert.ok(profilePkg.dependencies?.['dsh-st-connect-agent']);
    assert.ok(profilePkg.dsh?.profile?.bundles?.includes('dsh-st-connect-agent'));

    const pkgDir = path.join(profileDir, 'node_modules', 'dsh-st-connect-agent');
    for (const rel of ['dsh-plugin/index.mjs', 'dsh-plugin/cordis.patch.yml', 'bridge/server.mjs',
      'locale/en.json', 'locale/zh.json', 'probes/explorer/repository.mjs', 'probes/ecc/launcher.mjs']) {
      assert.ok((await stat(path.join(pkgDir, rel))).isFile(), 'Missing installed file: ' + rel);
    }
    for (const excluded of ['extension', 'st-server-plugin']) {
      await assert.rejects(stat(path.join(pkgDir, excluded)), { code: 'ENOENT' });
    }

    const port = await allocateLoopbackPort();
    await writeFile(path.join(profileDir, 'cordis.patch.yml'),
      '- id: st-connect-agent\n  config:\n    port: ' + port + '\n');

    child = spawn(runtime.command, ['--expose-internals', runtime.binJs, 'web', '--no-open', '--host',
      loopback, '--port', '0'], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    closed = once(child, 'close');
    closed.catch(() => {});

    let webUrl = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      const m = /http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/.exec(chunk);
      if (m) webUrl = m[0];
    });

    let health, bridgeToken = '';
    const deadline = Date.now() + 40000;
    while (Date.now() < deadline && child.exitCode === null) {
      try {
        bridgeToken = (await readFile(path.join(stateRoot, 'pair-token'), 'utf8')).trim();
        const res = await fetch('http://' + loopback + ':' + port + '/v1/health', {
          headers: { origin: 'http://localhost:8000', authorization: 'Bearer ' + bridgeToken },
          signal: AbortSignal.timeout(1000)
        });
        if (res.ok) {
          const json = await res.json();
          if (webUrl) {
            health = json;
            break;
          }
        } else {
          await res.body.cancel();
        }
      } catch {}
      await sleep(150);
    }
    assert.ok(health && webUrl, 'Git-installed dsh.bundle did not become healthy');
    assert.equal(health.ok, true);
    assert.equal(health.eccVersion, null);
    assert.equal(health.dsh.mode, 'in-process');
    assert.equal(health.dsh.ready, true);
    assert.ok((await stat(path.join(pkgDir, 'dsh-plugin/client.js'))).isFile(), 'Missing installed dsh-plugin/client.js');

    const webParsed = new URL(webUrl);
    const webOrigin = webParsed.origin;

    const unauthRes = await fetch(webOrigin + '/api/st-connect-agent/pairing');
    assert.ok([401, 403].includes(unauthRes.status), 'Expected unauthenticated pairing request to be rejected');
    await unauthRes.body.cancel();

    const connectUrl = new URL('/connect', webOrigin);
    connectUrl.searchParams.set('token', webParsed.searchParams.get('token'));
    connectUrl.searchParams.set('interactions', 'none');
    const connectRes = await fetch(connectUrl, { redirect: 'manual' });
    assert.equal(connectRes.status, 302);
    await connectRes.body?.cancel();
    const cookieHeader = connectRes.headers.getSetCookie().find(v => /^dsh-auth-[^=;]+=.[^;]*/.test(v))?.split(';')[0];
    assert.ok(cookieHeader, 'Missing dsh-auth cookie from /connect');

    const indexRes = await fetch(webOrigin + '/', { headers: { cookie: cookieHeader } });
    assert.equal(indexRes.status, 200);
    const indexHtml = await indexRes.text();
    assert.ok(indexHtml.includes('dsh-st-connect-agent'), 'Web boot graph does not reference dsh-st-connect-agent');

    const bundleMatch = /\/?plugins\/[^"'\s<>]*dsh-st-connect-agent\/client\.js[^"'\s<>]*/.exec(indexHtml);
    assert.ok(bundleMatch, 'Could not find client.js combo URL in web HTML');
    const rawPath = bundleMatch[0].replaceAll('&amp;', '&').replaceAll('\\/', '/');
    const bundlePath = rawPath.startsWith('/') ? rawPath : '/' + rawPath;
    const bundleRes = await fetch(webOrigin + bundlePath, { headers: { cookie: cookieHeader } });
    assert.equal(bundleRes.status, 200);
    const bundleText = await bundleRes.text();
    assert.ok(bundleText.includes('window.__ModuleLoader__.load'));
    assert.ok(bundleText.includes('sidebar.panellist'));

    const pairingRes = await fetch(webOrigin + '/api/st-connect-agent/pairing', {
      headers: { cookie: cookieHeader }
    });
    assert.equal(pairingRes.status, 200);
    assert.ok(pairingRes.headers.get('cache-control')?.includes('no-store'));
    const pairing = await pairingRes.json();
    assert.equal(pairing.ok, true);
    assert.equal(pairing.status, 'ready');
    assert.equal(pairing.pairToken, bridgeToken);
    assert.equal(pairing.endpoint, 'http://' + loopback + ':' + port);
    assert.equal(pairing.tokenFile, path.join(stateRoot, 'pair-token'));

    const wsGetRes = await fetch(webOrigin + '/api/st-connect-agent/workspace', {
      headers: { cookie: cookieHeader }
    });
    assert.equal(wsGetRes.status, 200);
    const wsGet = await wsGetRes.json();
    assert.equal(wsGet.ok, true);
    assert.equal(wsGet.status, 'ready');
    const secondWs = await mkdtemp(path.join(jobsParent, 'stca-ws2-'));
    t.after(() => rm(secondWs, { recursive: true, force: true, maxRetries: 5 }));
    const wsPostRes = await fetch(webOrigin + '/api/st-connect-agent/workspace', {
      method: 'POST',
      headers: { cookie: cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({ path: secondWs })
    });
    assert.equal(wsPostRes.status, 200);
    const wsPost = await wsPostRes.json();
    assert.equal(wsPost.ok, true);
    assert.equal(wsPost.current.registeredInDsh, true);
    const realSecondWs = await realpath(secondWs);
    assert.equal(wsPost.current.path, realSecondWs);
    assert.ok(wsPost.workspaces.some(w => w.active && (w.path === realSecondWs ||
      (process.platform === 'win32' && w.path?.toLowerCase() === realSecondWs.toLowerCase()))));
  });
