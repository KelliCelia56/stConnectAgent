import { createWorkspaceManager, validateStatePath } from './workspace.mjs';
import http from 'node:http';
import path from 'node:path';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { checkJobId, launchExplorer } from '../probes/explorer/repository.mjs';
import { applySecurityHeaders, checkLoopbackRequest, createBearerChecker, fail, loopback, parseAllowedOrigins,
  projectMessages, readJsonBody } from './security.mjs';
import { displayPathsForRepo, listRepoTree, readRepoFile, removeJobRepository, resolveVerifiedRepo,
  scanRepoTree } from './repository.mjs';
import { buildCardPng, extractPrimaryCard, splitCardPng } from './png.mjs';
import { applyMergePatchToCard, computeStage2Diff, detectNewExecutableMacros } from './diff.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const timestamp = () => new Date().toISOString();
const missingDsh = () => fail(503, 'dsh-not-configured');
const text = value => typeof value === 'string' && value.trim() && value.length <= 1024;
function checkOwner(input, scope) {
  const owner = {};
  for (const key of ['userScope', 'avatar', 'cardName', 'chatId']) {
    if (!text(input?.[key])) fail(400, 'invalid-owner');
    owner[key] = input[key];
  }
  if (scope && owner.userScope !== scope) fail(403, 'scope');
  for (const key of ['integrity', 'ruleRevision']) {
    if (text(input[key]) || Number.isSafeInteger(input[key])) owner[key] = input[key];
  }
  return owner;
}

async function ensurePrivateRoot(store, jobsRoot) {
  await mkdir(jobsRoot, { recursive: true });
  await mkdir(store.stateRoot, { recursive: true, mode: 0o700 });
  const state = await realpath(store.stateRoot);
  const jobs = await realpath(jobsRoot);
  await validateStatePath(state, jobs);
  const privateJobs = path.join(state, 'jobs');
  await mkdir(privateJobs, { recursive: true, mode: 0o700 });
  if (!(await lstat(privateJobs)).isDirectory() || !path.relative(jobs, await realpath(privateJobs)))
    fail(500, 'unsafe-state-root');
}

export function createBridgeServer({ config, store, ecc, dsh = null, runner = null, workspace = null,
  stageWorkspaceFn = null, launchExplorerFn = launchExplorer }) {
  const { maxUploadBytes } = config;
  const workspaceMgr = workspace ?? createWorkspaceManager({ config, store, dsh });
  const initialized = workspace ? null : workspaceMgr.init();
  const origins = parseAllowedOrigins(config.origins ?? config.allowedOrigins);
  const authorized = createBearerChecker(config.pairToken ?? config.token);
  const busy = new Set();
  const display = (repo, job) => displayPathsForRepo(repo, workspaceMgr.explorerEnvFor(job));
  const resolve = async job => resolveVerifiedRepo(await workspaceMgr.resolveJobRoot(job), job.jobId, job.repoDir);

  // ECC writes to a unique private basename. Publish only complete JSON through the store.
  async function build(repo, file) {
    const outBase = path.join(path.dirname(file), randomUUID());
    try {
      const card = await ecc.buildJson({ jobDir: path.dirname(repo.folder), repoDir: repo.name, outBase });
      await store.saveJson(file, card);
      return card;
    } finally { await rm(outBase + '.json', { force: true }); }
  }

  async function createJob(body, scope) {
    const owner = checkOwner(body.owner, scope);
    const contextMessages = projectMessages(body.contextMessages ?? []);
    if (body.worldbooks != null && !Array.isArray(body.worldbooks)) fail(400, 'invalid-worldbooks');
    if (typeof body.pngBase64 !== 'string') fail(400, 'missing-png');
    const png = Buffer.from(body.pngBase64, 'base64');
    if (png.toString('base64') !== body.pngBase64) fail(400, 'invalid-base64');
    const sourceCard = extractPrimaryCard(splitCardPng(png).payloads);
    const { jobsRoot, androidStorageRoot } = workspaceMgr.getActive();
    await ensurePrivateRoot(store, jobsRoot);
    const jobId = store.createJobId(), paths = store.jobPaths(jobId);
    await store.saveBuffer(paths.source, png);
    try {
      await store.saveJson(paths.sourceMeta, { owner, sha256: sha(png), contextMessages, worldbooks: body.worldbooks ?? [] });
      const { repoDir } = await ecc.unpackCard({ jobsRoot, jobId, sourcePngPath: paths.source });
      const repo = await resolveVerifiedRepo(jobsRoot, jobId, repoDir);
      await scanRepoTree(repo.folder);
      const staged = await stageWorkspaceFn?.({ jobId, repoDir, job: { jobId, repoDir, owner },
        repoFolder: repo.folder, skillsDir: config.skillsDir });
      const internalFiles = staged?.internalFiles ?? {};
      const baselineTree = await scanRepoTree(repo.folder);
      await store.saveJson(paths.baselineTree, baselineTree);
      const baselineCard = await build(repo, paths.baseline);
      const diff = computeStage2Diff({ sourceCard, baselineCard, candidateCard: baselineCard,
        baselineTree, currentTree: baselineTree, internalFiles });
      const meta = { jobId, owner, repoDir, jobsRoot, ...(androidStorageRoot && { androidStorageRoot }),
        createdAt: timestamp(), contextCount: contextMessages.length, internalFiles, diff };
      await store.saveMeta(meta);
      return { ...meta, ...display(repo, meta) };
    } catch (e) {
      await store.deleteMeta(jobId);
      throw e;
    }
  }

  async function refresh(job, repo, paths) {
    const currentTree = await scanRepoTree(repo.folder);
    const baselineTree = await store.readJson(paths.baselineTree);
    const baselineCard = await store.readJson(paths.baseline);
    const sourceCard = extractPrimaryCard(splitCardPng(await store.readBuffer(paths.source)).payloads);
    const validation = { errors: [], warnings: [] };
    const cwd = path.dirname(repo.folder), target = repo.name;
    for (const method of ['lintTarget', 'validateTarget']) {
      try { await ecc[method]({ cwd, target }); }
      catch { validation.errors.push(method); }
    }
    let candidateCard = baselineCard;
    try {
      candidateCard = await build(repo, paths.candidate);
      await ecc.validateTarget({ cwd, target: paths.candidate });
    } catch { validation.errors.push('candidate'); }
    const diff = computeStage2Diff({ sourceCard, baselineCard, candidateCard, baselineTree, currentTree,
      internalFiles: job.internalFiles, validation });
    if ((await scanRepoTree(repo.folder)).digest !== currentTree.digest) {
      diff.staleExternalEdits = true;
      diff.canApply = false;
    }
    const latest = await store.getMeta(job.jobId);
    if (latest) await store.saveMeta({ ...latest, diff, updatedAt: timestamp() });
    return diff;
  }

  async function exportJob({ diff }, repo, paths, { expectedTreeDigest, format, selectedFields, newName }) {
    if (expectedTreeDigest !== diff.treeDigest || (await scanRepoTree(repo.folder)).digest !== expectedTreeDigest)
      fail(409, 'stale-tree');
    if (!diff.canApply) fail(409, 'blocked-changes');
    if (!['png','json'].includes(format)) fail(400, 'invalid-format');
    if (selectedFields !== undefined && (!Array.isArray(selectedFields) || !selectedFields.length ||
        selectedFields.some(k => !diff.fieldDiffs.some(f => k === f.path || k === f.path.slice(5)))))
      fail(400, 'invalid-selection');
    if (newName !== undefined && (!text(newName) || detectNewExecutableMacros('', newName).length))
      fail(400, 'invalid-name');
    const { cover, payloads } = splitCardPng(await store.readBuffer(paths.source));
    const card = applyMergePatchToCard(extractPrimaryCard(payloads), diff.fieldDiffs, { selectedFields, newName });
    const bytes = format === 'png' ? buildCardPng(cover, card) : Buffer.from(JSON.stringify(card, null, 2));
    if (format === 'png') {
      const pngPath = path.join(paths.dir, 'export.png');
      await store.saveBuffer(pngPath, bytes);
      try { await ecc.verifyPng({ cwd: paths.dir, pngPath }); }
      finally { await rm(pngPath, { force: true }); }
    }
    const filename = String(card.data.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') + '.' + format;
    return { format, filename, newName, sha256: sha(bytes), dataBase64: bytes.toString('base64') };
  }

  async function dispatch(req, res) {
    const origin = checkLoopbackRequest(req, server.address().port, origins);
    applySecurityHeaders(res, origin);
    const { method } = req;
    if (method === 'OPTIONS') { res.statusCode = 204; return; }
    if (!authorized(req.headers.authorization)) fail(401, 'unauthorized');
    await initialized;
    const scope = req.headers['x-stca-user-scope'];
    const { pathname, searchParams: query } = new URL(req.url, 'http://' + loopback);
    const route = method + ' ' + pathname;
    if (route === 'GET /v1/health') {
      const status = typeof dsh?.status === 'function' ? await dsh.status() : dsh?.status;
      let eccVersion = null;
      try { eccVersion = await ecc.probeEcc(); } catch {}
      return { ok: true, version: '0.1.6', eccVersion, jobsRoot: workspaceMgr.getJobsRoot(),
        workspace: (await workspaceMgr.getState()).current,
        dsh: { configured: !!dsh, mode: status?.mode, connected: !!status?.connected,
          ready: !!status?.ready, version: status?.version ?? null, warning: status?.warning,
          reconnectCount: status?.reconnectCount ?? 0 } };
    }
    if (route === 'GET /v1/workspace') return workspaceMgr.getState();
    if (route === 'POST /v1/workspace') {
      const body = await readJsonBody(req, { maxBytes: 4096 });
      if (body.reset === true) return workspaceMgr.resetWorkspace();
      if (typeof body.path === 'string') return workspaceMgr.setWorkspace(body.path);
      fail(400, 'invalid-workspace-request');
    }
    if (route === 'GET /v1/models') {
      if (!dsh) missingDsh();
      return dsh.listModels ? dsh.listModels() : dsh.models();
    }
    if (pathname === '/v1/explorer/open') {
      if (method !== 'POST') fail(405, 'method');
      if (req.url !== pathname) fail(404, 'not-found');
      const { jobId } = await readJsonBody(req, { maxBytes: 512, exactKeys: ['jobId'] });
      checkJobId(jobId);
      const job = await store.getMeta(jobId);
      if (job && scope !== undefined && scope !== job.owner.userScope) fail(403, 'scope');
      let repo;
      try { repo = await resolve(job ?? { jobId }); }
      catch { fail(404, 'repository-unavailable'); }
      try { return { jobId, name: repo.name, status: await launchExplorerFn(repo.folder, workspaceMgr.explorerEnvFor(job)) }; }
      catch { fail(502, 'launch-failed'); }
    }
    if (route === 'POST /v1/jobs') {
      const job = await createJob(await readJsonBody(req, { maxBytes: maxUploadBytes }), scope);
      res.statusCode = 201;
      return job;
    }
    if (!text(scope)) fail(403, 'scope');
    if (route === 'GET /v1/jobs') {
      const jobs = await store.listMetas({ ...Object.fromEntries(query), userScope: scope });
      return { jobs: jobs.map(({ diff, internalFiles, ...summary }) => summary) };
    }
    const match = /^\/v1\/jobs\/([^/]+)(\/.*)?$/.exec(pathname);
    if (!match) fail(404, 'not-found');
    const jobId = checkJobId(match[1]), action = method + (match[2] ?? '');
    const lock = ['DELETE','POST/diff/refresh','POST/export','POST/audit','POST/chat/send','POST/chat/model','POST/chat/cancel'].includes(action);
    if (lock && busy.has(jobId)) fail(409, 'job-busy');
    if (lock) busy.add(jobId);
    try {
      const job = await store.getMeta(jobId);
      if (!job) fail(404, 'job-not-found');
      if (job.owner.userScope !== scope) fail(403, 'scope');
      const paths = store.jobPaths(jobId);
      if (action === 'DELETE') {
        const deleteRepo = query.get('deleteRepo') === 'true' && query.get('confirmJobId') === jobId;
        if (deleteRepo) await removeJobRepository(await workspaceMgr.resolveJobRoot(job), jobId, job.repoDir);
        await store.deleteMeta(jobId);
        return { ok: true, repoDeleted: deleteRepo };
      }
      if (action === 'POST/audit') {
        const body = await readJsonBody(req);
        const actionName = ['apply','export','rollback','save','import'].includes(body.action) ? body.action : 'other';
        await store.appendAudit(jobId, { at: timestamp(), action: actionName, ok: body.ok === true,
          treeDigest: job.diff.treeDigest });
        return { ok: true };
      }
      const chat = /^(?:POST\/chat\/(send|wait|cancel|model)|GET\/chat\/(events))$/.exec(action);
      if (chat) {
        if (!runner) missingDsh();
        const name = chat[1] ?? chat[2];
        const body = method === 'GET' ? Object.fromEntries(query) : await readJsonBody(req);
        return await runner[name === 'model' && runner.setModel ? 'setModel' : name]({ ...body, jobId, job });
      }
      const repo = await resolve(job);
      const rel = query.get('path') ?? '';
      if (action === 'GET/repo/tree') {
        const statuses = new Map(job.diff.fileChanges.map(f => [f.path, f.status]));
        const entries = await listRepoTree(repo.folder, rel, statuses, { includeInternal: query.get('includeInternal') === 'true' });
        return { path: rel, entries };
      }
      if (action === 'GET/repo/file') return readRepoFile(repo.folder, rel, {
        offset: Number(query.get('offset') ?? 0), limit: Number(query.get('limit') ?? 262144)
      });
      if (action === 'POST/diff/refresh') return await refresh(job, repo, paths);
      if (action === 'POST/export') return await exportJob(job, repo, paths, await readJsonBody(req));
      if (action === 'GET' || action === 'GET/diff') {
        const diff = job.diff;
        if ((await scanRepoTree(repo.folder)).digest !== diff.treeDigest) {
          diff.staleExternalEdits = true;
          diff.canApply = false;
        }
        if (action === 'GET/diff') return diff;
        return { ...job, ...display(repo, job), events: await store.readEvents(jobId) };
      }
      fail(404, 'not-found');
    } finally { if (lock) busy.delete(jobId); }
  }

  const server = http.createServer(async (req, res) => {
    applySecurityHeaders(res);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try { res.end(JSON.stringify(await dispatch(req, res))); }
    catch (e) {
      req.resume();
      res.statusCode = e.publicError ? e.status : e.code === 'ENOENT' ? 404 : 400;
      res.end(JSON.stringify({ error: e.publicError ?? 'request-failed' }));
    }
  });
  server.refreshJobDiff = async jobId => {
    const job = await store.getMeta(jobId);
    if (!job) fail(404, 'job-not-found');
    return refresh(job, await resolve(job), store.jobPaths(jobId));
  };
  server.requestTimeout = 65000;
  server.headersTimeout = 5000;
  return server;
}
