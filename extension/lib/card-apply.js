import { readTargetSnapshot } from './context.js';

const TOP_LEVEL_MIRRORS = new Map([
  ['data.description', 'description'],
  ['data.personality', 'personality'],
  ['data.scenario', 'scenario'],
  ['data.first_mes', 'first_mes'],
  ['data.mes_example', 'mes_example'],
  ['data.creator_notes', 'creatorcomment'],
]);

function readFieldValue(card, fieldPath) {
  const key = fieldPath.startsWith('data.') ? fieldPath.slice(5) : fieldPath;
  if (card?.data && Object.hasOwn(card.data, key)) return String(card.data[key] ?? '');
  const mirror = TOP_LEVEL_MIRRORS.get('data.' + key);
  if (mirror && Object.hasOwn(card ?? {}, mirror)) return String(card[mirror] ?? '');
  if (Object.hasOwn(card ?? {}, key)) return String(card[key] ?? '');
  return '';
}

function nonTargetFingerprint(card) {
  return {
    name: card?.data?.name ?? card?.name ?? '',
    tags: JSON.stringify(card?.data?.tags ?? card?.tags ?? []),
    world: card?.data?.extensions?.world ?? '',
    tavernHelper: JSON.stringify(card?.data?.extensions?.tavern_helper ?? null),
    characterBook: JSON.stringify(card?.data?.character_book ?? null),
  };
}

export function createCardUndoStore(storage = globalThis.sessionStorage) {
  const mem = new Map();
  const prefix = 'stca.cardUndo.';
  return {
    get(avatar) {
      if (mem.has(avatar)) return mem.get(avatar);
      try {
        const raw = storage?.getItem?.(prefix + avatar);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    set(avatar, entry) {
      mem.set(avatar, entry);
      try {
        storage?.setItem?.(prefix + avatar, JSON.stringify(entry));
      } catch { /* Ignore storage quota */ }
    },
    delete(avatar) {
      mem.delete(avatar);
      try {
        storage?.removeItem?.(prefix + avatar);
      } catch { /* Ignore */ }
    },
  };
}

export async function fetchServerCharacter({ context, fetchImpl = globalThis.fetch }, avatar) {
  const response = await fetchImpl('/api/characters/get', {
    method: 'POST',
    headers: {
      ...context.getRequestHeaders(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ avatar_url: avatar }),
  });
  if (!response.ok) {
    throw new Error('读取服务端角色卡失败（HTTP ' + response.status + '）');
  }
  return response.json();
}

export function buildMergePayload(avatar, fieldDiffs, selectedFields) {
  const selected = selectedFields ? new Set(selectedFields) : null;
  const payload = { avatar, data: {} };
  for (const item of fieldDiffs ?? []) {
    if (!item.allowed || item.blockedReason) continue;
    const key = item.path.startsWith('data.') ? item.path.slice(5) : item.path;
    if (selected && !selected.has(item.path) && !selected.has(key)) continue;
    payload.data[key] = item.after;
    const mirror = TOP_LEVEL_MIRRORS.get('data.' + key);
    if (mirror) payload[mirror] = item.after;
  }
  if (!Object.keys(payload.data).length) {
    throw new Error('未选择任何可应用的角色卡字段改动');
  }
  return payload;
}

function assertCardWritable(snapshot) {
  if (!snapshot.hasCharacter || !snapshot.avatar) {
    throw new Error('请先选择角色卡后再执行写回操作');
  }
  if (snapshot.isGroup) {
    throw new Error('群聊模式下已禁用角色卡写回');
  }
  if (snapshot.isGenerating) {
    throw new Error('正在生成回复，请等待生成结束后再写回角色卡');
  }
}

export async function checkTargetFreshness(deps, job, diff, selectedFields) {
  const snapshot = readTargetSnapshot(deps.context);
  if (snapshot.avatar !== job.owner.avatar) {
    return { ok: false, reason: '当前选中的角色卡与任务不一致', conflicts: [], serverChar: null };
  }
  const serverChar = await fetchServerCharacter(deps, job.owner.avatar);
  const selected = selectedFields ? new Set(selectedFields) : null;
  const conflicts = [];
  for (const item of diff.fieldDiffs ?? []) {
    if (!item.allowed || item.blockedReason) continue;
    const key = item.path.startsWith('data.') ? item.path.slice(5) : item.path;
    if (selected && !selected.has(item.path) && !selected.has(key)) continue;
    const current = readFieldValue(serverChar, item.path);
    if (current !== String(item.before ?? '')) {
      conflicts.push({ path: item.path, expected: String(item.before ?? ''), current });
    }
  }
  return {
    ok: conflicts.length === 0,
    reason: conflicts.length ? '目标角色卡字段已在外部被修改，请确认冲突后再处理' : null,
    conflicts,
    serverChar,
  };
}

export async function updateOriginalCard(deps, job, diff, selectedFields) {
  const { context, fetchImpl = globalThis.fetch, undoStore } = deps;
  const snapshot = readTargetSnapshot(context);
  assertCardWritable(snapshot);
  if (snapshot.avatar !== job.owner.avatar) {
    throw new Error('当前角色卡与任务目标不一致，已挂起写回');
  }
  if (!diff?.canApply) {
    throw new Error('当前改动存在拦截项或校验错误，禁止更新原卡');
  }

  const freshness = await checkTargetFreshness(deps, job, diff, selectedFields);
  if (!freshness.ok) {
    const err = new Error(freshness.reason);
    err.conflicts = freshness.conflicts;
    throw err;
  }

  const payload = buildMergePayload(job.owner.avatar, diff.fieldDiffs, selectedFields);
  const beforeFingerprint = nonTargetFingerprint(freshness.serverChar);
  const beforeFields = {};
  const expectedAfter = {};
  for (const [key, value] of Object.entries(payload.data)) {
    beforeFields[key] = readFieldValue(freshness.serverChar, 'data.' + key);
    expectedAfter[key] = value;
  }

  const res = await fetchImpl('/api/characters/merge-attributes', {
    method: 'POST',
    headers: {
      ...context.getRequestHeaders(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error('更新原卡失败（HTTP ' + res.status + '）');
  }

  const verified = await fetchServerCharacter(deps, job.owner.avatar);
  for (const [key, expected] of Object.entries(expectedAfter)) {
    if (readFieldValue(verified, 'data.' + key) !== expected) {
      throw new Error('写后回读校验失败：字段 ' + key + ' 未生效');
    }
  }
  const afterFingerprint = nonTargetFingerprint(verified);
  for (const fpKey of Object.keys(beforeFingerprint)) {
    if (beforeFingerprint[fpKey] !== afterFingerprint[fpKey]) {
      throw new Error('写后回读校验异常：非目标字段 ' + fpKey + ' 发生变化');
    }
  }

  undoStore?.set(job.owner.avatar, {
    avatar: job.owner.avatar,
    beforeFields,
    expectedAfter,
    updatedAt: new Date().toISOString(),
  });

  await context.getOneCharacter?.(job.owner.avatar);
  return { avatar: job.owner.avatar, updatedFields: Object.keys(expectedAfter), canUndo: true };
}

export async function undoOriginalCard(deps, avatar) {
  const { context, fetchImpl = globalThis.fetch, undoStore } = deps;
  const snapshot = readTargetSnapshot(context);
  assertCardWritable(snapshot);
  if (snapshot.avatar !== avatar) {
    throw new Error('请先切回对应角色卡后再执行撤销');
  }
  const entry = undoStore?.get(avatar);
  if (!entry || entry.avatar !== avatar) {
    throw new Error('没有可撤销的原卡修改记录');
  }

  const currentChar = await fetchServerCharacter(deps, avatar);
  for (const [key, expected] of Object.entries(entry.expectedAfter)) {
    if (readFieldValue(currentChar, 'data.' + key) !== expected) {
      throw new Error('字段 ' + key + ' 在上次写入后已被其他操作修改，已拒绝自动撤销');
    }
  }

  const payload = { avatar, data: {} };
  for (const [key, before] of Object.entries(entry.beforeFields)) {
    payload.data[key] = before;
    const mirror = TOP_LEVEL_MIRRORS.get('data.' + key);
    if (mirror) payload[mirror] = before;
  }

  const res = await fetchImpl('/api/characters/merge-attributes', {
    method: 'POST',
    headers: {
      ...context.getRequestHeaders(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error('撤销原卡修改失败（HTTP ' + res.status + '）');
  }

  const verified = await fetchServerCharacter(deps, avatar);
  for (const [key, before] of Object.entries(entry.beforeFields)) {
    if (readFieldValue(verified, 'data.' + key) !== before) {
      throw new Error('撤销后回读校验失败：字段 ' + key + ' 未恢复');
    }
  }

  undoStore?.delete(avatar);
  await context.getOneCharacter?.(avatar);
  return { avatar, restoredFields: Object.keys(entry.beforeFields), canUndo: false };
}

export function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function saveAsNewCard(deps, api, job, { expectedTreeDigest, newName, selectedFields } = {}) {
  const { context, fetchImpl = globalThis.fetch, FormDataCtor = globalThis.FormData, BlobCtor = globalThis.Blob } = deps;
  const snapshot = readTargetSnapshot(context);
  assertCardWritable(snapshot);

  const originalBefore = await fetchServerCharacter(deps, job.owner.avatar);
  const exported = await api.exportJob(job.jobId, {
    format: 'png',
    expectedTreeDigest,
    selectedFields,
    ...(newName && newName.trim() ? { newName: newName.trim() } : {}),
  });

  const pngBytes = base64ToUint8Array(exported.dataBase64);
  const formData = new FormDataCtor();
  const blob = new BlobCtor([pngBytes], { type: 'image/png' });
  formData.append('avatar', blob, exported.filename || 'character.png');
  formData.append('file_type', 'png');
  formData.append('user_name', context.name1 || 'User');
  // Never pass preserved_name when creating a new character card.

  const res = await fetchImpl('/api/characters/import', {
    method: 'POST',
    headers: context.getRequestHeaders({ omitContentType: true }),
    body: formData,
    cache: 'no-cache',
  });
  if (!res.ok) {
    throw new Error('导入新角色卡失败（HTTP ' + res.status + '）');
  }
  const imported = await res.json();
  if (imported?.error) {
    throw new Error('导入新角色卡失败：' + imported.error);
  }
  if (!imported?.file_name) {
    throw new Error('服务端未返回新角色卡文件名');
  }
  const newAvatar = `${imported.file_name}.png`;
  if (newAvatar === job.owner.avatar) {
    throw new Error('安全校验失败：导入返回的文件名与原卡重合');
  }

  const originalAfter = await fetchServerCharacter(deps, job.owner.avatar);
  if (JSON.stringify(originalBefore?.data) !== JSON.stringify(originalAfter?.data)) {
    throw new Error('另存为新卡后检测到原卡数据发生变化，请检查角色列表');
  }

  await context.getCharacters?.();
  return { newAvatar, name: newName?.trim() || job.owner.cardName };
}

export async function exportCardFile(api, job, { format = 'png', expectedTreeDigest, newName, selectedFields } = {}, downloadFn) {
  const exported = await api.exportJob(job.jobId, {
    format,
    expectedTreeDigest,
    selectedFields,
    ...(newName && newName.trim() ? { newName: newName.trim() } : {}),
  });
  const bytes = base64ToUint8Array(exported.dataBase64);
  const mime = format === 'png' ? 'image/png' : 'application/json;charset=utf-8';
  if (typeof downloadFn === 'function') {
    downloadFn({ filename: exported.filename, bytes, mime });
  } else if (typeof document !== 'undefined' && typeof URL?.createObjectURL === 'function') {
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = exported.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  return exported;
}
