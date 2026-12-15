import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm, readdir, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { checkJobId } from '../probes/explorer/repository.mjs';

const privateDir = { recursive: true, mode: 0o700 };
const nonce = () => randomBytes(6).toString('base64url');

export class JobStore {
  constructor(stateRoot) { this.stateRoot = path.resolve(stateRoot); }

  createJobId() {
    return checkJobId('stca-' + new Date().toISOString().replace(/[-:]|\.\d{3}/g, '') + '-' + nonce());
  }

  jobPaths(jobId) {
    const dir = path.join(this.stateRoot, 'jobs', checkJobId(jobId));
    const file = name => path.join(dir, name);
    return { dir, meta: file('meta.json'), source: file('source.png'), sourceMeta: file('source-meta.json'),
      baseline: file('baseline.json'), candidate: file('candidate.json'), baselineTree: file('baseline-tree.json'),
      events: file('events.json'), audit: file('audit.jsonl') };
  }

  async saveBuffer(file, bytes) {
    await mkdir(path.dirname(file), privateDir);
    const tmp = file + '.' + nonce() + '.tmp';
    try {
      await writeFile(tmp, bytes, { mode: 0o600, flag: 'wx' });
      await rename(tmp, file);
    } finally { await rm(tmp, { force: true }); }
  }

  readBuffer(file) { return readFile(file); }
  saveJson(file, data) { return this.saveBuffer(file, JSON.stringify(data)); }
  async readJson(file, fallback) {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (e) {
      if (e.code === 'ENOENT' && fallback !== undefined) return fallback;
      throw e;
    }
  }

  saveMeta(meta) { return this.saveJson(this.jobPaths(meta.jobId).meta, meta); }
  getMeta(id) { return this.readJson(this.jobPaths(id).meta, null); }
  deleteMeta(id) { return rm(this.jobPaths(id).dir, { recursive: true, force: true }); }

  async listMetas({ userScope, avatar, chatId, q } = {}) {
    let dirs;
    try { dirs = await readdir(path.join(this.stateRoot, 'jobs'), { withFileTypes: true }); }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    const results = [];
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      try { checkJobId(dir.name); } catch { continue; }
      const meta = await this.getMeta(dir.name);
      if (!meta) continue;
      const owner = meta.owner;
      if ((userScope == null || owner.userScope === userScope) &&
          (avatar == null || owner.avatar === avatar) && (chatId == null || owner.chatId === chatId) &&
          (!q || [meta.jobId, owner.cardName, owner.avatar, owner.chatId].some(v =>
            v?.toLowerCase().includes(q.toLowerCase())))) results.push(meta);
    }
    return results.sort((a,b) => b.jobId.localeCompare(a.jobId));
  }

  readEvents(id) { return this.readJson(this.jobPaths(id).events, []); }
  #pending = new Map();
  async appendEvents(id, events) {
    const task = (this.#pending.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const all = (await this.readEvents(id)).concat(events);
      await this.saveJson(this.jobPaths(id).events, all);
      return all;
    });
    this.#pending.set(id, task);
    try { return await task; }
    finally { if (this.#pending.get(id) === task) this.#pending.delete(id); }
  }

  async appendAudit(id, record) {
    const paths = this.jobPaths(id);
    await mkdir(paths.dir, privateDir);
    await appendFile(paths.audit, JSON.stringify(record) + '\n', { mode: 0o600 });
  }
}
