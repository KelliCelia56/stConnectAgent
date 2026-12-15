import {access, copyFile, cp, mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {windowsNpmPrefixes} from '../ecc/launcher.mjs';
import {connect} from './client.mjs';
import {fixture} from './fixture.mjs';
import {greeting, prepareEcc} from './ecc.mjs';

const argv = process.argv.slice(2);
const live = argv.includes('--live');
const withEcc = argv.includes('--with-ecc');
assert(new Set(argv).size === argv.length && argv.every(arg => ['--live', '--test-storage', '--with-ecc'].includes(arg))
  && (!live || argv.length === 1), 'Use --live alone, or combine --test-storage and --with-ecc');
function isSupportedVersion(version) {
  const m = /^(\d+)\.(\d+)\./.exec(version || '');
  return Boolean(m && (Number(m[1]) > 0 || Number(m[2]) >= 3));
}
// The Windows npm global prefix holds node_modules directly. Unix uses lib/node_modules.
async function localPackage() {
  const env = process.env;
  const roots = process.platform === 'win32'
    ? windowsNpmPrefixes({ env, execPath: process.execPath, binName: 'dsh' })
    : [env.npm_config_prefix, env.NPM_CONFIG_PREFIX, env.PREFIX, dirname(process.execPath), '/usr/local'].filter(Boolean);
  const paths = env.P0_DSH_PACKAGE ? [resolve(env.P0_DSH_PACKAGE)] : [
    ...(process.platform === 'win32' && process.versions.electron
      ? [join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh')]
      : []),
    ...[...new Set(roots.flatMap(root =>
      ['node_modules', 'lib/node_modules'].map(dir => join(root, dir, '@deepseek-ai', 'dsh'))))],
  ];
  let fallback;
  for (const path of paths) {
    try {
      const manifest = JSON.parse(await readFile(join(path,'package.json'),'utf8'));
      if (manifest.name !== '@deepseek-ai/dsh') continue;
      if (isSupportedVersion(manifest.version)) return {path,version:manifest.version};
      fallback ??= {path,version:manifest.version};
    } catch (err) {
      if (!(err instanceof SyntaxError) && !['EACCES','EPERM','ENOTDIR','ENOENT'].includes(err.code)) throw err;
    }
  }
  return fallback;
}
const installed = await localPackage();
const pkg = installed?.path;
console.log('Installed dsh',installed?.version || 'not found','Node',process.version,process.platform);
if (!pkg && !live) throw new Error('Set P0_DSH_PACKAGE to the installed @deepseek-ai/dsh directory');
if (!live && !isSupportedVersion(installed.version)) {
  throw new Error('Installed dsh ' + installed.version + ' is older than 0.3.0; upgrade CLI or set P0_DSH_DESKTOP_EXE (or P0_DSH_PACKAGE under ELECTRON_RUN_AS_NODE=1)');
}

async function launch(home, cwd, base) {
  const tmp = join(home, 'tmp');
  await mkdir(tmp);
  const storage = argv.includes('--test-storage') ? ['--import', new URL('./test-storage.mjs', import.meta.url).href] : [];
  const child = spawn(process.execPath, ['--expose-internals', ...storage, join(pkg, 'lib/bin.js'),
    'web', '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd, stdio: ['ignore', 'pipe', 'pipe'],
    env: {HOME: home, P0_ISOLATED_HOME: join(home,'.dsh'), DSH_HOME: join(home, '.dsh'), TMPDIR: tmp, TMP: tmp, TEMP: tmp,
      PATH: process.env.PATH, PREFIX: process.env.PREFIX, LANG:'C.UTF-8',
      ...(process.platform === 'win32' ? {SystemRoot:process.env.SystemRoot, WINDIR:process.env.WINDIR,
        PATHEXT:process.env.PATHEXT, ComSpec:process.env.ComSpec, USERPROFILE:home,
        APPDATA:join(home,'AppData','Roaming'), LOCALAPPDATA:join(home,'AppData','Local')} : {}),
      ...(process.env.ELECTRON_RUN_AS_NODE === '1' && process.versions.electron ? {ELECTRON_RUN_AS_NODE:'1'} : {}),
      DSH_TELEMETRY_DISABLED:'1', DEEPSEEK_API_KEY:'p0-synthetic', DEEPSEEK_BASE_URL:base,
      DEEPSEEK_SEARCH_BASE_URL:base, DSH_PERMISSION_MODE:'workspace-write'},
  });
  let closed = false, usedFixture = false;
  const done = new Promise(r => child.once('close', () => { closed = true; r(); }));
  child.once('error', () => { closed = true; });
  const stop = async () => {
    if (usedFixture) console.log('NOTICE isolated test-storage fallback used');
    if (closed) return;
    child.kill('SIGTERM');
    await Promise.race([done, sleep(2500, null, {ref:false})]);
    if (!closed) { child.kill('SIGKILL'); await done; }
  };
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      output = (output + chunk).slice(-16384);
      if (output.includes('P0_STORAGE_FIXTURE_USED')) usedFixture = true;
    });
  }
  try {
    const start = Date.now();
    while (!closed && Date.now() - start < 45000) {
      const launchUrl = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/)?.[0];
      if (launchUrl) {
        const url = new URL(launchUrl);
        output = '';
        return {stop, rpc:await connect(url.origin, url.searchParams.get('token'))};
      }
      await sleep(100);
    }
    throw new Error('Isolated dsh did not announce its URL');
  } catch (err) {await stop(); throw err;}
}

async function checkLive() {
  const origin = 'http://127.0.0.1:3080';
  const response = await fetch(origin, {redirect:'manual', signal:AbortSignal.timeout(3000)});
  await response.body?.cancel();
  console.log('Existing 3080 anonymous HTTP', response.status);
  assert.equal(response.status,401,'Expected dsh to require login on 3080');
  if (!process.env.P0_DSH_TOKEN) {
    console.log('SKIP 3080 authenticated checks: P0_DSH_TOKEN not set');
    return;
  }
  await connect(origin, process.env.P0_DSH_TOKEN);
  console.log('PASS 3080 /connect (no user session accessed)');
}

async function exercise(rpc, cwd, mock, expectEcc, repository) {
  const {sessionId,agentPreset} = await rpc('session/create', {cwd});
  assert(sessionId);
  const {skills} = await rpc('skills/list', {sessionId});
  console.log('PASS session/create',agentPreset,'skills/list', skills.length);
  assert(skills.some(s => s.name === 'p0-fixture' && s.modelInvocable));
  const ecc = skills.find(s => s.name === 'ecc-cli' && s.modelInvocable);
  if (expectEcc) assert(ecc,'ecc-cli is present but not model-invocable');
  const events = async () => rpc('session/events', {address: {kind:'session', sessionId}, maxMessages: 20});
  const submit = async text => {
    const result = await rpc('session/prompt', {sessionId, requestId: randomUUID(),
      mode:'queue', content:[{type:'text',text:'P0_TASK ' + text}]});
    assert(result.accepted);
  };
  let afterSeq = 0;
  const wait = async (timeoutMs = 12000) => {
    const res = await rpc('session/wait', {sessionId, afterSeq, timeoutMs});
    afterSeq = res.state.cursor;
    console.log('wait',res.reason, res.state.running, 'cursor', afterSeq, 'calls', mock.calls);
    return res;
  };
  let actions = [['skill',{name:'p0-fixture'}], ...(ecc ? [['skill',{name:'ecc-cli'}]] : []),
    ['write',{file_path:greeting,content:'初稿'}],'P0_OK_FIRST'];
  mock.next = () => actions.shift() || 'P0_END';
  await submit('one');
  const first = await wait();
  const reason = (await events()).records.findLast(x => x.event?.type === 'turn/end')?.event.data.reason;
  if (reason?.kind === 'error' && /EACCES.*link/.test(reason.error?.message)) {
    throw new Error('JSONL hard link refused (EACCES) after admission. Use --test-storage to separately test the protocol.');
  }
  assert.equal(reason?.kind,'completed','Check session/events before accepting session/wait idle');
  assert.equal(first.reason,'idle');
  assert(JSON.stringify(first.output).includes('P0_OK_FIRST'));
  assert(mock.toolResults.some(s => s.includes('P0_SKILL_SEEN')));
  assert.equal(await readFile(join(cwd,greeting),'utf8'),'初稿');
  await repository?.check('初稿');
  if (ecc) assert(mock.toolResults.some(s => s.includes('skill_content') && s.includes('ecc repo') && s.includes('ecc build')));
  console.log('PASS skill body and first write. Real ecc-cli skill:',ecc ? 'read' : 'not installed');

  actions = [['edit',{file_path:greeting,old_string:'初稿',new_string:'追改'}],'P0_OK_SECOND'];
  await submit('two');
  const second = await wait();
  assert.equal(second.reason,'idle');
  assert.equal((await events()).records.findLast(x => x.event?.type === 'turn/end')?.event.data.reason?.kind, 'completed');
  assert(JSON.stringify(second.output).includes('P0_OK_SECOND'));
  assert(!JSON.stringify(second.output).includes('P0_OK_FIRST'));
  assert.equal(await readFile(join(cwd,greeting),'utf8'),'追改');
  await repository?.check('追改');
  console.log('PASS follow-up edit and incremental output');
  const shell = process.platform === 'win32' ? 'pwsh' : 'bash';
  const command = shell === 'pwsh' ? "Write-Output ('P0_SHELL_' + 'CHECK')" : "printf 'P0_SHELL_%s' CHECK";
  const canProbeShell = mock.tools.includes(shell);
  actions = [['write',{file_path:'../outside.md',content:'unauthorized'}],
    ...(canProbeShell ? [[shell,{command,description:'Test local shell sandbox availability'}]] : []),
    'P0_BOUNDARY_DONE'];
  await submit('bounds');
  const boundary = await wait();
  const [fileTool,shellTool = ''] = mock.toolResults.slice(canProbeShell ? -2 : -1);
  assert(fileTool.includes('file access denied under workspace-write mode'), 'Sibling write did not report a workspace violation');
  const shellRefused = shellTool.includes('no sandbox backend is usable');
  if (process.platform === 'android' && canProbeShell) assert(shellRefused,'Recheck Android command isolation');
  const shellStatus = shellRefused ? 'sandbox unavailable (refused)' :
    (shellTool.includes('P0_SHELL_CHECK') ? 'local output marker verified' : 'check platform result');
  console.log('PASS sibling write denied. Shell:',shellStatus, shell);
  assert.equal(boundary.reason,'idle');
  await assert.rejects(readFile(join(cwd,'../outside.md')), {code:'ENOENT'});
  mock.next = () => 'hold';
  await submit('hold');
  for(let i=0;i<60 && !mock.held;i++) await sleep(100);
  assert(mock.held);
  assert.equal((await wait(200)).reason, 'timeout');
  assert((await rpc('session/cancel',{sessionId})).accepted);
  assert.equal((await wait()).reason,'idle');
  for (let i=0;i<20 && !mock.closed;i++) await sleep(50);
  assert(mock.closed, 'Cancelling the turn should close the held provider request');
  const cancelled = (await events()).records.findLast(x => x.event?.type === 'turn/end')?.event.data.reason?.kind;
  assert.equal(cancelled,'aborted');
  await repository?.check('追改');
  console.log('PASS active cancel, provider disconnected, end kind',cancelled);
}
async function isolated() {
  const home = await mkdtemp(join(tmpdir(),'st-agent-dsh-'));
  let mock, dsh;
  try {
    const eccProbe = withEcc ? await prepareEcc(join(home, 'job')) : undefined;
    const cwd = eccProbe?.cwd ?? resolve(home,'work');
    const skill = join(cwd,'.agents/skills/p0-fixture');
    await mkdir(skill,{recursive:true});
    if (!withEcc) await mkdir(join(cwd,'message'));
    const ecc = join(cwd,'.agents/skills/ecc-cli');
    await mkdir(ecc);
    let expectEcc = false;
    const source = process.env.P0_ECC_SKILL || (process.platform === 'android'
      ? '/storage/emulated/0/charactercards/.agents/skills/ecc-cli' : undefined);
    if (source) {
      try {
        if (/^SKILL\.md$/i.test(basename(source))) {
          await copyFile(source, join(ecc, 'SKILL.md'));
        } else {
          await access(join(source, 'SKILL.md'));
          await cp(source, ecc, { recursive: true, force: true });
        }
        expectEcc = true;
      } catch (err) {
        if (process.env.P0_ECC_SKILL || err.code !== 'ENOENT') throw err;
      }
    }
    await writeFile(join(skill,'SKILL.md'),'---\nname: p0-fixture\ndescription: Local test fixture\n---\nP0_SKILL_SEEN\n');
    if (withEcc) assert(expectEcc, 'Set P0_ECC_SKILL to the real ecc-cli SKILL.md or its directory');
    const repository = await eccProbe?.baseline();
    mock = await fixture();
    dsh = await launch(home,cwd,mock.base);
    console.log('PASS isolated dsh /connect');
    await exercise(dsh.rpc, cwd, mock, expectEcc, repository);
    await repository?.verify('追改');
  } finally {
    await dsh?.stop();
    mock?.close();
    await rm(home,{recursive:true,force:true});
  }
}
if (live) await checkLive();
else await isolated();
