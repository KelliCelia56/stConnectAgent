import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, rm, writeFile, readFile, symlink, stat, appendFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { fixturePng, makeCard, revisedText, splitPng } from '../probes/ecc/fixture.mjs';
import { checkJobId } from '../probes/explorer/repository.mjs';
import { loadConfig } from '../bridge/config.mjs';
import { loopback, parseAllowedOrigins, checkLoopbackRequest, projectMessages } from '../bridge/security.mjs';
import { buildCardPng, extractPrimaryCard, splitCardPng } from '../bridge/png.mjs';
import { JobStore } from '../bridge/store.mjs';
import { createBridgeServer } from '../bridge/server.mjs';
import { createEccRunner } from '../bridge/ecc.mjs';
import { createBridgeApi } from '../extension/lib/api.js';
import { resolveRepoSubpath, resolveVerifiedRepo, listRepoTree, scanRepoTree, readRepoFile,
  removeJobRepository } from '../bridge/repository.mjs';
import { classifyStage1Diff, computeStage2Diff, applyMergePatchToCard, detectNewExecutableMacros,
  computeLineDiff, P1_ALLOWED_FIELDS } from '../bridge/diff.mjs';

async function temp(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'stca-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
function edge() {
  const card = makeCard();
  Object.assign(card.data, { group_only_greetings: ['group'], p0_extra: { retained: true } });
  card.data.extensions.world = '';
  return card;
}
const origin = 'http://localhost:8000';
const projected = { message_id: 1, role: 'user', name: 'test', message: 'synthetic' };
const message = { ...projected, swipes: [], data: {}, extra: {}, variables: {} };

test('PNG preserves cover text and complete payload, checks chunk CRC and boundaries', () => {
  const card = edge(), png = fixturePng(card);
  const { cover, payloads } = splitCardPng(png);
  assert.ok(cover.includes('P0 sample'));
  assert.deepEqual(extractPrimaryCard(payloads), card);
  assert.equal(extractPrimaryCard({ ...payloads, ccv3: {} }).data, undefined);
  assert.deepEqual(splitPng(buildCardPng(cover, card)), { cover, payloads: { chara: card, ccv3: card } });
  assert.deepEqual(buildCardPng(cover, card, { includeCcv3: false }), png);
  assert.throws(() => splitCardPng(png.subarray(0,-1)));
  png[png.indexOf('P0 sample')] ^= 1;
  assert.throws(() => splitCardPng(png), /CRC/);
});

test('exact origins, cross-site loopback, host, projected messages and CLI precedence', () => {
  const config = loadConfig({ env: { STCA_PORT: '42' }, argv: ['--port','43'] });
  assert.equal(config.port, 43);
  assert.equal(config.origins.size, 5);
  for (const allowed of ['http://127.0.0.1:8000', 'http://localhost:8000',
    'http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost']) {
    assert.ok(config.origins.has(allowed), 'Missing default origin ' + allowed);
  }
  assert.throws(() => parseAllowedOrigins(origin + '/path'));
  for (const badTauri of ['tauri://evil.example', 'tauri://localhost/path', 'tauri://localhost:80']) {
    assert.throws(() => parseAllowedOrigins(badTauri));
  }
  assert.deepEqual([...parseAllowedOrigins('tauri://localhost,http://tauri.localhost')],
    ['tauri://localhost', 'http://tauri.localhost']);
  const headers = { host: loopback + ':43', origin, 'sec-fetch-site': 'cross-site' };
  assert.equal(checkLoopbackRequest({ headers }, 43, config.origins), origin);
  assert.equal(checkLoopbackRequest({ headers: { ...headers, origin: 'http://tauri.localhost' } }, 43, config.origins),
    'http://tauri.localhost');
  assert.equal(checkLoopbackRequest({ headers: { ...headers, origin: 'tauri://localhost' } }, 43, config.origins),
    'tauri://localhost');
  assert.throws(() => checkLoopbackRequest({ headers }, 44, config.origins));
  assert.throws(() => checkLoopbackRequest({ headers: { ...headers, origin: origin + '1' } }, 43, config.origins));
  // Native host proxy (originless) requests require auth + trusted X-STCA-Origin and no browser fetch headers.
  const proxyReq = { method: 'GET', headers: { host: loopback + ':43', authorization: 'Bearer tok',
    'x-stca-origin': 'http://tauri.localhost' } };
  assert.equal(checkLoopbackRequest(proxyReq, 43, config.origins), null);
  assert.throws(() => checkLoopbackRequest({ ...proxyReq, method: 'OPTIONS' }, 43, config.origins));
  assert.throws(() => checkLoopbackRequest({ ...proxyReq, headers: { host: loopback + ':43',
    'x-stca-origin': 'http://tauri.localhost' } }, 43, config.origins));
  assert.throws(() => checkLoopbackRequest({ ...proxyReq, headers: { ...proxyReq.headers,
    'x-stca-origin': 'https://evil.example' } }, 43, config.origins));
  assert.throws(() => checkLoopbackRequest({ ...proxyReq, headers: { ...proxyReq.headers,
    'sec-fetch-mode': 'cors' } }, 43, config.origins));
  assert.throws(() => checkLoopbackRequest({ ...proxyReq, headers: { ...proxyReq.headers,
    referer: 'http://tauri.localhost/' } }, 43, config.origins));
  assert.deepEqual(projectMessages([message]), [projected]);
});

test('HTTP accepts TauriTavern origins and hardened originless native proxy requests', async t => {
  const root = await temp(t);
  const config = loadConfig({ argv: [], env: { STCA_JOBS_ROOT: path.join(root, 'jobs'),
    STCA_STATE_ROOT: path.join(root, 'state'), STCA_PAIR_TOKEN: randomBytes(32).toString('hex') } });
  const server = createBridgeServer({ config, store: new JobStore(config.stateRoot),
    ecc: { probeEcc: async () => null } });
  server.listen(0, loopback);
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://' + loopback + ':' + server.address().port + '/v1/health';
  for (const tauriOrigin of ['http://tauri.localhost', 'tauri://localhost']) {
    const preflight = await fetch(base, { method: 'OPTIONS', headers: { origin: tauriOrigin } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), tauriOrigin);
    await preflight.body?.cancel();
    const ok = await fetch(base, { headers: { origin: tauriOrigin, authorization: 'Bearer ' + config.pairToken } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('access-control-allow-origin'), tauriOrigin);
    assert.equal((await ok.json()).version, '0.1.6');
  }
  // Use node:http because undici forbids manual Origin omission edge-cases cleanly.
  const httpMod = await import('node:http');
  const rawReq = (method, headers) => new Promise((resolve, reject) => {
    const req = httpMod.default.request(base, { method, headers }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
  const proxied = await rawReq('GET', { authorization: 'Bearer ' + config.pairToken, 'x-stca-origin': 'http://tauri.localhost' });
  assert.equal(proxied.status, 200);
  assert.equal(proxied.headers['access-control-allow-origin'], undefined);
  assert.equal((await rawReq('GET', { authorization: 'Bearer bad', 'x-stca-origin': 'http://tauri.localhost' })).status, 401);
  assert.equal((await rawReq('GET', { authorization: 'Bearer ' + config.pairToken })).status, 403);
  assert.equal((await rawReq('GET', { authorization: 'Bearer ' + config.pairToken, 'x-stca-origin': 'https://evil.example' })).status, 403);
  assert.equal((await rawReq('GET', { authorization: 'Bearer ' + config.pairToken, 'x-stca-origin': 'http://tauri.localhost',
    'sec-fetch-mode': 'cors' })).status, 403);
  assert.equal((await rawReq('GET', { authorization: 'Bearer ' + config.pairToken, 'x-stca-origin': 'http://tauri.localhost',
    referer: 'http://tauri.localhost/' })).status, 403);
  assert.equal((await rawReq('OPTIONS', { authorization: 'Bearer ' + config.pairToken, 'x-stca-origin': 'http://tauri.localhost' })).status, 403);
});

test('private store persists metadata, binary, concurrent events and audit', async t => {
  const store = new JobStore(await temp(t)), jobId = checkJobId(store.createJobId());
  const paths = store.jobPaths(jobId);
  const meta = { jobId, owner: { userScope: 'a', cardName: 'test' } };
  await store.saveMeta(meta);
  assert.deepEqual(await store.listMetas({ q: 'TEST', userScope: 'a' }), [meta]);
  assert.deepEqual(await store.listMetas({ userScope: 'b' }), []);
  await Promise.all([store.appendEvents(jobId,[1]),store.appendEvents(jobId,[2])]);
  assert.deepEqual(await store.readEvents(jobId), [1,2]);
  await store.appendAudit(jobId,{ ok: true });
  assert.equal(JSON.parse(await readFile(paths.audit)).ok, true);
  if (process.platform !== 'win32') assert.equal((await stat(paths.meta)).mode & 0o777, 0o600);
  await store.deleteMeta(jobId);
  assert.equal(await store.getMeta(jobId), null);
});

test('Stage 1 separates known loss, normalization, fixes and unexpected mutations', () => {
  const source = edge(), baseline = makeCard();
  baseline.spec_version = '3.0';
  baseline.data.group_only_greetings = [];
  baseline.data.character_book.entries[0].extensions.depth = 1;
  delete baseline.data.creator;
  const report = classifyStage1Diff(source, baseline);
  assert.equal(report.intentionalFixes[0].path, 'data.extensions.world');
  assert.equal(report.expectedNormalization.length, 2);
  assert.deepEqual(report.knownDrops.map(x => x.path).sort(), ['data.group_only_greetings','data.p0_extra']);
  assert.equal(report.unexpectedDrops[0].path, 'data.creator');
  assert.ok(report.wholeCardReplacementBlocked);
});

test('Stage 2 gates protected paths, unauthorized keys, validation and executable content', () => {
  const sourceCard = edge(), baselineCard = makeCard(), candidateCard = makeCard();
  const tree = { files: {}, digest: 'base' };
  const diff = opts => computeStage2Diff({ sourceCard, baselineCard, candidateCard,
    baselineTree: tree, currentTree: tree, ...opts });
  for (const [field,mirror] of P1_ALLOWED_FIELDS) {
    candidateCard.data[field.slice(5)] = '{{char}} {{user}}';
    if (mirror) candidateCard[mirror] = '{{char}} {{user}}';
  }
  const result = diff();
  assert.ok(result.canApply);
  assert.equal(result.fieldDiffs.length, 8);
  assert.match(result.fieldDiffs.find(f => f.path === 'data.first_mes').warning, /第 0 楼/);
  const merged = applyMergePatchToCard(sourceCard, result.fieldDiffs, { selectedFields: ['data.creator_notes'], newName: 'copy' });
  assert.equal(merged.data.name, merged.name);
  assert.equal(merged.creatorcomment, merged.data.creator_notes);
  assert.equal(merged.description, sourceCard.description);
  assert.deepEqual(merged.data.p0_extra, sourceCard.data.p0_extra);
  for (const file of ['extensions/test.js','extensions/_metadata.yaml','_metadata.yaml','character.png','AGENTS.md','.agents/a']) {
    assert.equal(diff({ currentTree: { files: { [file]: { sha256: 'x' } } } }).canApply, false);
  }
  assert.equal(diff({ validation: { errors: ['invalid'] } }).canApply, false);
  for (const key of ['alternate_greetings','group_only_greetings','character_book','extensions','name','tags','creator','character_version','other']) {
    const copy = structuredClone(candidateCard);
    copy.data[key] = 'changed';
    assert.equal(diff({ candidateCard: copy }).canApply, false);
  }
  for (const macro of ['{{/cmd}}','{{run::x}}','{{setvar::x}}','<SCRIPT>', 'javascript:', 'onclick =']) {
    candidateCard.data.description = candidateCard.description = macro;
    assert.equal(diff().canApply, false);
    assert.deepEqual(detectNewExecutableMacros(macro, macro), []);
  }
  assert.deepEqual(computeLineDiff('a\nb\nc','a\nx\nc').map(x => x.kind), ['ctx','del','add','ctx']);
});

test('repository verifies paths, rejects links, paginates UTF-8 and deletes only verified repository', async t => {
  const root = await temp(t), folder = path.join(root, 'job', 'repo');
  await mkdir(folder, { recursive: true });
  for (const file of ['_metadata.yaml','AGENTS.md','text']) await writeFile(path.join(folder,file),'星图');
  assert.equal((await listRepoTree(folder)).length, 2);
  assert.equal((await readRepoFile(folder,'text',{ limit: 4 })).text, '星');
  assert.equal((await readRepoFile(folder,'text',{ offset: 3 })).text, '图');
  for (const p of ['','..','../text','/text','a\\b','a\0b']) await assert.rejects(resolveRepoSubpath(folder,p));
  await assert.rejects(resolveVerifiedRepo(root,'job','wrong'));
  await assert.rejects(removeJobRepository(root,'job','wrong'));
  const outside = path.join(root,'outside');
  await mkdir(outside);
  await symlink(outside, path.join(folder,'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(resolveRepoSubpath(folder,'link'));
  await assert.rejects(scanRepoTree(folder));
  await removeJobRepository(root,'job','repo');
  await stat(outside);
  await assert.rejects(stat(folder));
});

test('ST client creates and reopens a scoped ECC job with a Unicode nickname via localhost', async t => {
  const root = await temp(t);
  const config = loadConfig({ argv: [], env: { STCA_JOBS_ROOT: path.join(root, 'jobs'),
    STCA_STATE_ROOT: path.join(root, 'state'), STCA_PAIR_TOKEN: randomBytes(32).toString('hex') } });
  const server = createBridgeServer({ config, store: new JobStore(config.stateRoot), ecc: createEccRunner() });
  server.listen(0, loopback);
  await once(server, 'listening');
  t.after(() => server.close());
  const bridgeUrl = 'http://localhost:' + server.address().port;
  const client = userScope => createBridgeApi({
    getConfig: () => ({ bridgeUrl, pairToken: config.pairToken, userScope }),
    fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...init.headers, origin } }),
  });
  const owner = { userScope: '测试玩家🎲', avatar: 'test.png', cardName: 'Test', chatId: 'test' };
  const api = client(owner.userScope);
  assert.ok((await api.health()).ok);
  const payload = { pngBase64: fixturePng(edge()).toString('base64'), owner };
  const { jobId } = await api.createJob(payload);
  assert.deepEqual((await api.listJobs()).jobs.map(job => job.jobId), [jobId]);
  assert.equal((await client(owner.userScope).getJob(jobId)).jobId, jobId);
  const other = client('另一位玩家');
  assert.deepEqual((await other.listJobs()).jobs, []);
  await assert.rejects(other.getJob(jobId), { status: 403, code: 'scope' });
  await assert.rejects(other.createJob(payload), { status: 403, code: 'scope' });
});

test('HTTP real ECC lifecycle, scoped access, refresh, export, Explorer and confirmed deletion', async t => {
  const root = await temp(t), ecc = createEccRunner();
  const config = loadConfig({ argv: [], env: { STCA_JOBS_ROOT: path.join(root,'jobs'),
    STCA_STATE_ROOT: path.join(root,'state'), STCA_PAIR_TOKEN: randomBytes(32).toString('hex') } });
  config.maxUploadBytes = 8192;
  const store = new JobStore(config.stateRoot);
  let opened;
  const server = createBridgeServer({ config, store, ecc,
    launchExplorerFn(folder) { opened = folder; return 'launch-requested'; } });
  server.listen(0,loopback);
  await once(server,'listening');
  t.after(() => server.close());
  const endpoint = 'http://' + loopback + ':' + server.address().port + '/v1/';
  async function request(url, method = 'GET', body, status = 200, headers = {}) {
    const res = await fetch(endpoint + url, { method, headers: { origin, authorization: 'Bearer ' + config.pairToken,
      'content-type': 'application/json', 'x-stca-user-scope': 'a', ...headers }, body: JSON.stringify(body) });
    const value = await res.text();
    assert.equal(res.status, status, url + ' ' + value.slice(0,300));
    return value ? JSON.parse(value) : res.headers;
  }
  const cors = await request('jobs','OPTIONS',undefined,204, { 'access-control-request-private-network':'true', authorization:'' });
  assert.equal(cors.get('access-control-allow-origin'), origin);
  assert.equal(cors.get('access-control-allow-private-network'), 'true');
  await request('health','GET',undefined,401,{ authorization: 'bad' });
  assert.ok((await request('health')).eccVersion);
  await request('models','GET',undefined,503);
  await request('jobs','POST',{ pngBase64: 'a'.repeat(config.maxUploadBytes) },413);
  const source = edge(), png = fixturePng(source);
  const create = () => request('jobs','POST',{ pngBase64: png.toString('base64'), contextMessages:[message],
    owner:{ userScope:'a', avatar:'test.png', cardName:source.name, chatId:'test' } },201);
  const job = await create(), { jobId, displayPath } = job;
  const url = 'jobs/' + jobId;
  assert.equal(job.diff.stage1Report.knownDrops.length, 2);
  assert.deepEqual((await store.readJson(store.jobPaths(jobId).sourceMeta)).contextMessages,[projected]);
  assert.equal((await request('jobs?chatId=test')).jobs.length, 1);
  await request(url,'GET',undefined,403,{ 'x-stca-user-scope':'b' });
  await request(url + '/chat/events','GET',undefined,503);
  await request(url + '/audit','POST',{ action: 'apply', ok: true, message: message.message });
  const audit = JSON.parse(await readFile(store.jobPaths(jobId).audit));
  assert.equal(audit.action, 'apply');
  assert.equal(Object.hasOwn(audit, 'message'), false);
  assert.ok((await request(url + '/repo/tree')).entries.some(e => e.name === 'description.md'));
  assert.equal((await request(url + '/repo/file?path=description.md')).text, source.description);
  const open = 'explorer/open';
  await request(open,'POST',{ jobId, path:'' },400);
  await request(open,'POST',{ jobId:'a'.repeat(512) },413);
  await request(open,'POST',{ jobId },403,{ 'x-stca-user-scope':'b' });
  assert.equal((await request(open,'POST',{ jobId })).status,'launch-requested');
  assert.equal(opened, displayPath);
  await writeFile(path.join(displayPath,'description.md'),revisedText);
  assert.ok((await request(url + '/diff')).staleExternalEdits);
  const refresh = () => request(url + '/diff/refresh','POST',{});
  const diff = await refresh();
  assert.ok(diff.canApply, JSON.stringify(diff.blockedChanges));
  const send = (format, expectedTreeDigest, status) => request(url + '/export','POST',{format,expectedTreeDigest},status);
  await send('json',job.diff.treeDigest,409);
  for (const format of ['png','json']) {
    const bytes = Buffer.from((await send(format,diff.treeDigest,200)).dataBase64,'base64');
    const card = format === 'png' ? splitPng(bytes).payloads.ccv3 : JSON.parse(bytes);
    assert.deepEqual(card, { ...source, description: revisedText, data: { ...source.data, description: revisedText } });
    if (format === 'png') assert.deepEqual(splitPng(bytes).cover, splitPng(png).cover);
  }
  await appendFile(path.join(displayPath,'extensions','_metadata.yaml'),'\n# changed\n');
  await send('png',diff.treeDigest,409);
  const blocked = await refresh();
  assert.ok(blocked.blockedChanges.some(c => c.path === 'extensions/_metadata.yaml'));
  await send('json',blocked.treeDigest,409);
  await request(url + '?deleteRepo=true&confirmJobId=wrong','DELETE');
  await stat(displayPath);
  assert.equal(await store.getMeta(jobId),null);
  const next = await create();
  await request('jobs/' + next.jobId + '?deleteRepo=true&confirmJobId=' + next.jobId,'DELETE');
  await assert.rejects(stat(next.displayPath));
});

test('workspace API persists selection, rejects unsafe paths, and preserves jobs across switches', async t => {
  const root = await temp(t), ecc = createEccRunner();
  const ws1 = path.join(root, 'ws1'), ws2 = path.join(root, 'ws2');
  const stateRoot = path.join(root, 'state');
  const config = loadConfig({ argv: [], env: { STCA_JOBS_ROOT: ws1, STCA_STATE_ROOT: stateRoot,
    STCA_PAIR_TOKEN: randomBytes(32).toString('hex') } });
  const store = new JobStore(stateRoot);
  let opened;
  const server = createBridgeServer({ config, store, ecc,
    launchExplorerFn(folder) { opened = folder; return 'launch-requested'; } });
  server.listen(0, loopback);
  await once(server, 'listening');
  t.after(() => server.close());
  const endpoint = 'http://' + loopback + ':' + server.address().port + '/v1/';
  async function request(url, method = 'GET', body, status = 200) {
    const res = await fetch(endpoint + url, { method, headers: { origin, authorization: 'Bearer ' + config.pairToken,
      'content-type': 'application/json', 'x-stca-user-scope': 'a' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const value = await res.json();
    assert.equal(res.status, status, url + ' ' + JSON.stringify(value));
    return value;
  }

  const initial = await request('workspace');
  assert.equal(initial.isDefault, true);
  assert.equal(initial.defaultPath, ws1);

  for (const bad of ['relative/dir', path.parse(root).root, stateRoot, path.join(stateRoot, 'inside')]) {
    await request('workspace', 'POST', { path: bad }, 400);
  }
  await request('workspace', 'POST', {}, 400);

  const source = edge(), png = fixturePng(source);
  const jobA = await request('jobs', 'POST', { pngBase64: png.toString('base64'),
    owner: { userScope: 'a', avatar: 'test.png', cardName: source.name, chatId: 'chat-a' } }, 201);

  const switched = await request('workspace', 'POST', { path: ws2 });
  assert.equal(switched.isDefault, false);
  assert.equal(switched.current.path, await (await import('node:fs/promises')).realpath(ws2));
  const savedFile = path.join(stateRoot, 'workspace.json');
  assert.equal(JSON.parse(await readFile(savedFile, 'utf8')).jobsRoot, switched.current.path);
  if (process.platform !== 'win32') assert.equal((await stat(savedFile)).mode & 0o777, 0o600);
  assert.equal((await request('health')).jobsRoot, switched.current.path);

  const jobB = await request('jobs', 'POST', { pngBase64: png.toString('base64'),
    owner: { userScope: 'a', avatar: 'test.png', cardName: source.name, chatId: 'chat-b' } }, 201);
  assert.ok(jobB.displayPath.startsWith(switched.current.path + path.sep));

  // Job A from ws1 remains readable, diffable, Explorer-openable, and deletable after switching to ws2
  assert.equal((await request('jobs/' + jobA.jobId)).displayPath, jobA.displayPath);
  await writeFile(path.join(jobA.displayPath, 'description.md'), revisedText);
  assert.equal((await request('jobs/' + jobA.jobId + '/diff/refresh', 'POST', {})).canApply, true);
  assert.equal((await request('explorer/open', 'POST', { jobId: jobA.jobId })).status, 'launch-requested');
  assert.equal(opened, jobA.displayPath);
  await request('jobs/' + jobA.jobId + '?deleteRepo=true&confirmJobId=' + jobA.jobId, 'DELETE');
  await assert.rejects(stat(jobA.displayPath));

  // Job B in ws2 remains intact; reset restores defaultPath
  assert.equal((await request('jobs/' + jobB.jobId)).displayPath, jobB.displayPath);
  const reset = await request('workspace', 'POST', { reset: true });
  assert.equal(reset.isDefault, true);
  assert.equal(reset.current.path, ws1);

  // Saved workspace.json persists across server restarts
  await request('workspace', 'POST', { path: ws2 });
  const config2 = loadConfig({ argv: [], env: { STCA_JOBS_ROOT: ws1, STCA_STATE_ROOT: stateRoot,
    STCA_PAIR_TOKEN: config.pairToken } });
  const server2 = createBridgeServer({ config: config2, store: new JobStore(stateRoot), ecc });
  server2.listen(0, loopback);
  await once(server2, 'listening');
  t.after(() => server2.close());
  const res2 = await fetch('http://' + loopback + ':' + server2.address().port + '/v1/workspace', {
    headers: { origin, authorization: 'Bearer ' + config.pairToken } });
  assert.equal((await res2.json()).current.path, switched.current.path);
});
