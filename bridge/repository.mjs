import path from 'node:path';
import { realpath, lstat, readdir, open, rm, rmdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { resolveRepository, checkSegment, androidLogicalPath, androidUri } from '../probes/explorer/repository.mjs';
import { fail } from './security.mjs';

export async function resolveVerifiedRepo(jobsRoot, jobId, expectedRepoDir) {
  const repo = await resolveRepository(jobsRoot, jobId);
  if (expectedRepoDir !== undefined && repo.name !== expectedRepoDir) fail(409, 'repository-mismatch');
  return repo;
}

async function rootPath(folder) {
  if (!(await lstat(folder)).isDirectory()) fail(400, 'invalid-repository');
  return realpath(folder);
}

export async function resolveRepoSubpath(repoFolder, relPosixPath) {
  const root = await rootPath(repoFolder);
  let file = root;
  for (const part of relPosixPath.split('/')) {
    file = path.join(file, checkSegment(part));
    const stat = await lstat(file);
    if (stat.isSymbolicLink() || !(stat.isDirectory() || stat.isFile())) fail(400, 'unsafe-repository-entry');
  }
  const canonical = await realpath(file);
  if (path.relative(root, canonical).split(path.sep).join('/') !== relPosixPath) fail(400, 'unsafe-path');
  return canonical;
}

export const isInternal = name => /^(?:AGENTS\.md|\.agents)(?:\/|$)/i.test(name);

export async function listRepoTree(repoFolder, relPath = '', statusMap = new Map(), { includeInternal = false } = {}) {
  const dir = relPath ? await resolveRepoSubpath(repoFolder, relPath) : await rootPath(repoFolder);
  const entries = [];
  if (!includeInternal && isInternal(relPath)) return entries;
  for (const name of (await readdir(dir)).sort()) {
    const relative = relPath ? relPath + '/' + name : name;
    if (!includeInternal && isInternal(relative)) continue;
    const info = await lstat(await resolveRepoSubpath(repoFolder, relative));
    entries.push({ name, path: relative, type: info.isDirectory() ? 'directory' : 'file',
      size: info.size, mtimeMs: info.mtimeMs, status: statusMap.get(relative) ?? 'unchanged' });
  }
  return entries;
}

export async function readRepoFile(repoFolder, relPath, { offset = 0, limit = 262144 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1)
    fail(400, 'invalid-range');
  const file = await open(await resolveRepoSubpath(repoFolder, relPath), 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile()) fail(400, 'not-file');
    const size = stat.size;
    const ext = path.extname(relPath).slice(1).toLowerCase();
    if (['png','jpeg','jpg','webp','gif'].includes(ext)) {
      if (size > 10 * 1024 * 1024) fail(413, 'image-too-large');
      const bytes = Buffer.alloc(size);
      const { bytesRead } = await file.read(bytes);
      return { kind: 'image', path: relPath, size, mime: 'image/' + (ext === 'jpg' ? 'jpeg' : ext),
        dataBase64: bytes.subarray(0, bytesRead).toString('base64') };
    }
    if (offset > size) fail(416, 'invalid-offset');
    const cap = Math.min(limit, 262144, size - offset);
    const bytes = Buffer.alloc(Math.min(cap + 3, size - offset));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
    let end = Math.min(cap, bytesRead);
    while (end && end < bytesRead && (bytes[end] & 192) === 128 && cap - end < 3) end--;
    const chunk = bytes.subarray(0, end);
    if ((!end && cap) || !isUtf8(chunk) || /[\x00-\x08\x0e-\x1f]/.test(chunk.toString()))
      fail(415, 'binary-or-invalid-utf8-range');
    return { kind: 'text', path: relPath, size, offset, text: chunk.toString(),
      nextOffset: offset + end < size ? offset + end : null };
  } finally { await file.close(); }
}

export async function scanRepoTree(repoFolder) {
  const files = Object.create(null);
  const digest = createHash('sha256');
  async function walk(dir) {
    for (const entry of await listRepoTree(repoFolder, dir, new Map(), { includeInternal: true })) {
      if (entry.type === 'directory') { await walk(entry.path); continue; }
      const handle = await open(await resolveRepoSubpath(repoFolder, entry.path), 'r');
      const hash = createHash('sha256');
      try { for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk); }
      finally { await handle.close(); }
      const sha256 = hash.digest('hex');
      files[entry.path] = { sha256, size: entry.size, mtimeMs: entry.mtimeMs };
      digest.update(JSON.stringify([entry.path, sha256]));
    }
  }
  await walk('');
  return { files, digest: digest.digest('hex') };
}

export function displayPathsForRepo(repo, env = process.env) {
  const paths = { displayPath: repo.folder, copyFallback: true };
  try {
    paths.androidLogicalPath = androidLogicalPath(repo.folder, env);
    paths.androidUri = androidUri(repo.folder, env);
  } catch { /* Local desktop path only. */ }
  return paths;
}

export async function removeJobRepository(jobsRoot, jobId, expectedRepoDir) {
  if (!expectedRepoDir) fail(400, 'missing-repository-name');
  const { folder } = await resolveVerifiedRepo(jobsRoot, jobId, expectedRepoDir);
  await rm(folder, { recursive: true });
  try { await rmdir(path.dirname(folder)); }
  catch (e) { if (e.code !== 'ENOTEMPTY') throw e; }
}
