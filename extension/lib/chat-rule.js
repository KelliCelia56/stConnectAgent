import { readTargetSnapshot } from './context.js';

export const CHAT_RULE_KEY = 'stConnectAgent';
export const CHAT_RULE_VERSION = 1;

function undoStorageKey(snapshot) {
  return `${snapshot.userScope}::${snapshot.avatar || ''}::${snapshot.chatId}`;
}

export function createChatRuleStore(storage = globalThis.sessionStorage) {
  const mem = new Map();
  const prefix = 'stca.chatRuleUndo.';
  return {
    get(key) {
      if (mem.has(key)) return mem.get(key);
      try {
        const raw = storage?.getItem?.(prefix + key);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    set(key, value) {
      mem.set(key, value);
      try {
        storage?.setItem?.(prefix + key, JSON.stringify(value));
      } catch { /* Ignore storage quota issues */ }
    },
    delete(key) {
      mem.delete(key);
      try {
        storage?.removeItem?.(prefix + key);
      } catch { /* Ignore storage removal issues */ }
    },
  };
}

export function syncChatRuleInjection({ context, helper, injectionState = {} }) {
  if (typeof injectionState.handle?.uninject === 'function') {
    try { injectionState.handle.uninject(); } catch { /* Ignore cleanup error */ }
    injectionState.handle = null;
  }
  if (typeof helper?.uninjectPrompts === 'function') {
    try { helper.uninjectPrompts([CHAT_RULE_KEY]); } catch { /* Ignore cleanup error */ }
  }
  if (typeof context?.setExtensionPrompt === 'function') {
    try { context.setExtensionPrompt(CHAT_RULE_KEY, '', 1, 0); } catch { /* Ignore cleanup error */ }
  }

  const rule = context?.chatMetadata?.[CHAT_RULE_KEY];
  if (!rule?.enabled || typeof rule.text !== 'string' || !rule.text.trim()) {
    return { active: false, text: '' };
  }

  if (typeof helper?.injectPrompts === 'function') {
    const handle = helper.injectPrompts([{
      id: CHAT_RULE_KEY,
      content: rule.text,
      position: 'in_chat',
      depth: 0,
      role: 'system',
    }]);
    if (handle && typeof handle.uninject === 'function') {
      injectionState.handle = handle;
    }
    return { active: true, text: rule.text, via: 'helper' };
  }

  if (typeof context?.setExtensionPrompt === 'function') {
    context.setExtensionPrompt(CHAT_RULE_KEY, rule.text, 1, 0);
    return { active: true, text: rule.text, via: 'native' };
  }

  return { active: false, text: rule.text, via: 'none' };
}

export async function readbackChatMetadata({ context, fetchImpl = globalThis.fetch }, { avatar, chName, chatId }) {
  const response = await fetchImpl('/api/chats/get', {
    method: 'POST',
    headers: {
      ...context.getRequestHeaders(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ch_name: chName, file_name: chatId, avatar_url: avatar }),
  });
  if (!response.ok) {
    throw new Error('回读服务端聊天记录失败（HTTP ' + response.status + '）');
  }
  const payload = await response.json();
  const header = Array.isArray(payload) ? payload[0] : payload;
  if (!header || typeof header !== 'object') {
    throw new Error('服务端聊天记录为空，无法确认保存状态');
  }
  return header.chat_metadata ?? header;
}

function assertWritableChat(snapshot, context) {
  if (!snapshot.hasCharacter || !snapshot.avatar || !snapshot.chatId) {
    throw new Error('请先选择角色卡并打开单人聊天后再应用「仅此聊天」规则');
  }
  if (snapshot.isGroup) {
    throw new Error('首版暂不支持在群聊中应用「仅此聊天」规则');
  }
  if (snapshot.isGenerating) {
    throw new Error('当前正在生成回复，请等待生成结束后再保存聊天规则');
  }
  if (typeof context?.updateChatMetadata !== 'function' || typeof context?.saveMetadata !== 'function') {
    throw new Error('当前酒馆环境缺少聊天元数据写入接口');
  }
}

export async function applyChatRule(deps, { enabled, text, expectedChatId, expectedIntegrity, expectedRevision } = {}) {
  const { context, undoStore } = deps;
  const snapshot = readTargetSnapshot(context);
  assertWritableChat(snapshot, context);

  if (expectedChatId !== undefined && snapshot.chatId !== expectedChatId) {
    throw new Error('当前聊天已切换，已阻止将旧规则写入新聊天');
  }
  if (expectedIntegrity !== undefined && expectedIntegrity !== null
      && snapshot.integrity != null && snapshot.integrity !== expectedIntegrity) {
    throw new Error('当前聊天分支身份已变化，请刷新后再试');
  }
  const prevRule = context.chatMetadata?.[CHAT_RULE_KEY];
  const prevRevision = Number.isSafeInteger(prevRule?.revision) ? prevRule.revision : 0;
  if (expectedRevision !== undefined && prevRevision !== expectedRevision) {
    throw new Error('聊天补充规则在别处被修改（修订号冲突），请刷新后再试');
  }
  const cleanText = enabled ? String(text ?? '').trim() : '';
  if (enabled && !cleanText) {
    throw new Error('补充规则正文不能为空');
  }

  const nextSnapshot = {
    version: CHAT_RULE_VERSION,
    enabled: Boolean(enabled),
    revision: prevRevision + 1,
    text: cleanText,
    updatedAt: new Date().toISOString(),
  };

  const prevClone = prevRule === undefined ? undefined : structuredClone(prevRule);
  context.updateChatMetadata({ [CHAT_RULE_KEY]: nextSnapshot });
  try {
    await context.saveMetadata();
    const serverMeta = await readbackChatMetadata(deps, {
      avatar: snapshot.avatar,
      chName: snapshot.cardName,
      chatId: snapshot.chatId,
    });
    if (snapshot.integrity != null && serverMeta?.integrity != null && serverMeta.integrity !== snapshot.integrity) {
      throw new Error('服务端聊天 integrity 不匹配');
    }
    const saved = serverMeta?.[CHAT_RULE_KEY];
    if (!saved || saved.revision !== nextSnapshot.revision
        || Boolean(saved.enabled) !== nextSnapshot.enabled
        || String(saved.text ?? '') !== nextSnapshot.text) {
      throw new Error('服务端聊天元数据未落盘，已回滚本地状态');
    }
  } catch (err) {
    if (prevClone === undefined) {
      context.updateChatMetadata({ [CHAT_RULE_KEY]: undefined });
      if (context.chatMetadata) delete context.chatMetadata[CHAT_RULE_KEY];
    } else {
      context.updateChatMetadata({ [CHAT_RULE_KEY]: prevClone });
    }
    throw err;
  }

  const key = undoStorageKey(snapshot);
  undoStore?.set(key, {
    chatId: snapshot.chatId,
    integrity: snapshot.integrity,
    expectedRevision: nextSnapshot.revision,
    previous: prevClone ?? null,
  });

  const injection = syncChatRuleInjection(deps);
  return { snapshot: nextSnapshot, injection, canUndo: true };
}

export function getChatRuleUndoState(deps) {
  const snapshot = readTargetSnapshot(deps.context);
  if (!snapshot.chatId || !deps.undoStore) return null;
  const entry = deps.undoStore.get(undoStorageKey(snapshot));
  if (!entry || entry.chatId !== snapshot.chatId) return null;
  if (entry.expectedRevision !== snapshot.ruleRevision) return null;
  return entry;
}

export async function undoChatRule(deps) {
  const { context, undoStore } = deps;
  const snapshot = readTargetSnapshot(context);
  assertWritableChat(snapshot, context);
  const entry = getChatRuleUndoState(deps);
  if (!entry) {
    throw new Error('当前聊天没有可撤销的补充规则修改，或该规则已被再次编辑');
  }
  const prev = entry.previous;
  const result = await applyChatRule(deps, {
    enabled: Boolean(prev?.enabled),
    text: prev?.text ?? '',
    expectedChatId: snapshot.chatId,
    expectedIntegrity: snapshot.integrity,
    expectedRevision: entry.expectedRevision,
  });
  undoStore?.delete(undoStorageKey(snapshot));
  return { ...result, canUndo: false };
}
