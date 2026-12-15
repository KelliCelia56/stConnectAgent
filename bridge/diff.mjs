import { isDeepStrictEqual as equal } from 'node:util';
import { isInternal } from './repository.mjs';

export const P1_ALLOWED_FIELDS = new Map([
  ['data.description', 'description'], ['data.personality', 'personality'],
  ['data.scenario', 'scenario'], ['data.first_mes', 'first_mes'],
  ['data.mes_example', 'mes_example'], ['data.creator_notes', 'creatorcomment'],
  ['data.system_prompt', null], ['data.post_history_instructions', null]
]);
const warning = '修改开场白主要影响新开局，首版不重写当前聊天第 0 楼';
const registered = new Set(['name', 'alternate_greetings', 'group_only_greetings', 'creator',
  'character_version', 'extensions', 'character_book', 'tags', 'assets', 'nickname', 'creator_notes_multilingual',
  'source', 'creation_date', 'modification_date', ...Array.from(P1_ALLOWED_FIELDS.keys(), p => p.slice(5))]);
const keys = (a, b) => new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
const own = (obj, k) => obj && Object.hasOwn(obj, k) ? obj[k] : undefined;

export function classifyStage1Diff(sourceCard, baselineCard) {
  const intentionalFixes = [], expectedNormalization = [], knownDrops = [], unexpectedDrops = [];
  function visit(path, before, after) {
    if (equal(before, after) || path === 'create_date') return;
    const change = { path, before, after };
    if (path === 'data.extensions.world' && (before == null || before === '') && typeof after === 'string' && after)
      return intentionalFixes.push(change);
    if (['spec','spec_version','contributors','talkativeness','fav','creatorcomment'].includes(path) ||
        (path === 'avatar' && after === 'none') ||
        (path === 'data.group_only_greetings' && before === undefined && Array.isArray(after) && !after.length) ||
        (before === undefined && /^data\.character_book\.entries\[\d+\]\.extensions(?:\.[^.]+)?$/.test(path)))
      return expectedNormalization.push(change);
    if ((path === 'data.group_only_greetings' && (after === undefined || (Array.isArray(after) && !after.length))) ||
        (/^data\.[^.]+$/.test(path) && !registered.has(path.slice(5)) && after === undefined))
      return knownDrops.push(change);
    if (before && after && typeof before === 'object' && typeof after === 'object' &&
        Array.isArray(before) === Array.isArray(after)) {
      for (const k of keys(before, after))
        visit(Array.isArray(before) ? path + '[' + k + ']' : path ? path + '.' + k : k, own(before,k), own(after,k));
    } else unexpectedDrops.push(change);
  }
  visit('', sourceCard, baselineCard);
  return { intentionalFixes, expectedNormalization, knownDrops, unexpectedDrops,
    wholeCardReplacementBlocked: !!(knownDrops.length || unexpectedDrops.length) };
}

export function detectNewExecutableMacros(before, after) {
  const pattern = /\{\{\/[^}]+\}\}|\{\{(?:run|setvar|setglobalvar|addvar|addglobalvar|incvar|decvar)::[^}]*|<script\b|javascript:|\bon[a-z]+\s*=/gi;
  const old = new Set(String(before).match(pattern) ?? []);
  return [...new Set(String(after).match(pattern) ?? [])].filter(m => !old.has(m));
}

export function computeLineDiff(before, after) {
  const a = before.split('\n'), b = after.split('\n'), out = [];
  let i = 0, j = 0, n = a.length, m = b.length;
  const emit = (kind, text) => out.push({ kind, text });
  while (i < n && j < m && a[i] === b[j]) { emit('ctx', a[i++]); j++; }
  while (n > i && m > j && a[n-1] === b[m-1]) { n--; m--; }
  // Bound the LCS matrix for large replacements.
  const width = m - j + 1, start = i;
  const index = (x,y) => (x - start) * width + y - m + width - 1;
  const cells = width * (n - i + 1);
  const dp = cells <= 2_000_000 ? new Uint32Array(cells) : null;
  if (dp) for (let x = n-1; x >= i; x--) for (let y = m-1; y >= j; y--) {
    dp[index(x,y)] = a[x] === b[y] ? 1 + dp[index(x+1,y+1)] :
      Math.max(dp[index(x+1,y)], dp[index(x,y+1)]);
  }
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { emit('ctx', a[i++]); j++; }
    else if (j === m || (i < n && (!dp || dp[index(i+1,j)] >= dp[index(i,j+1)]))) emit('del', a[i++]);
    else emit('add', b[j++]);
  }
  while (i < a.length) emit('ctx', a[i++]);
  return out;
}

export function computeStage2Diff({ sourceCard, baselineCard, candidateCard, baselineTree, currentTree,
  internalFiles = {}, validation = { errors: [] } }) {
  const fileChanges = [], blockedChanges = [], fieldDiffs = [], mergePatch = {};
  const block = (path, reason) => blockedChanges.push({ path, reason });
  const base = baselineTree.files, now = currentTree.files;
  for (const path of new Set([...keys(base, now), ...Object.keys(internalFiles)])) {
    const expected = own(internalFiles,path) ?? own(base,path);
    const actual = own(now,path);
    if ((expected?.sha256 ?? expected) === actual?.sha256) continue;
    const status = !expected ? 'added' : !actual ? 'deleted' : 'modified';
    fileChanges.push({ path, status });
    if (isInternal(path) || Object.hasOwn(internalFiles,path)) block(path, 'internal-file');
    else if (/^(extensions(?:\/|$)|_metadata\.yaml$|character\.png$)/i.test(path)) block(path, 'protected-file');
  }

  for (const key of keys(baselineCard, candidateCard)) {
    if (key === 'data' || key === 'create_date' || equal(own(baselineCard,key), own(candidateCard,key))) continue;
    const mirror = [...P1_ALLOWED_FIELDS].find(([, value]) => value === key);
    if (!mirror || candidateCard[key] !== candidateCard.data?.[mirror[0].slice(5)] ||
        baselineCard.data?.[mirror[0].slice(5)] === candidateCard[key]) block(key, 'unauthorized-field');
  }
  const a = baselineCard.data, b = candidateCard.data;
  if (!b || typeof b !== 'object' || Array.isArray(b)) block('data', 'invalid-card');
  for (const key of keys(a,b)) {
    const path = 'data.' + key;
    const before = own(a,key), after = own(b,key);
    if (equal(before, after)) continue;
    if (!P1_ALLOWED_FIELDS.has(path)) { block(path, 'unauthorized-field'); continue; }
    const blockedReason = typeof after !== 'string' || (before != null && typeof before !== 'string')
      ? 'invalid-field' : detectNewExecutableMacros(before ?? '', after).length ? 'executable-macro' : null;
    if (blockedReason) block(path, blockedReason);
    else mergePatch[path] = after;
    fieldDiffs.push({ path, before: before ?? '', after, allowed: !blockedReason, blockedReason,
      warning: key === 'first_mes' ? warning : null,
      lineDiff: computeLineDiff(String(before ?? ''), String(after)) });
  }
  if (validation?.errors?.length) block('validation', 'validation-errors');
  const canApply = !blockedChanges.length && !validation?.errors?.length && fieldDiffs.length > 0 &&
    fieldDiffs.every(f => f.allowed && !f.blockedReason);
  return { fileChanges, blockedChanges, fieldDiffs, mergePatch, validation, canApply,
    treeDigest: currentTree.digest, stage1Report: classifyStage1Diff(sourceCard, baselineCard), staleExternalEdits: false };
}

export function applyMergePatchToCard(sourceCard, fieldDiffs, { selectedFields, newName } = {}) {
  const card = structuredClone(sourceCard);
  const selected = selectedFields == null ? null : new Set(selectedFields);
  for (const { path, allowed, blockedReason, after } of fieldDiffs) {
    if (!allowed || blockedReason || !P1_ALLOWED_FIELDS.has(path) || typeof after !== 'string') continue;
    const key = path.slice(5);
    if (selected && !selected.has(path) && !selected.has(key)) continue;
    card.data[key] = after;
    const mirror = P1_ALLOWED_FIELDS.get(path);
    if (mirror && Object.hasOwn(card, mirror)) card[mirror] = after;
  }
  if (newName !== undefined) card.name = card.data.name = newName;
  return card;
}
