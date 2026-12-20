export function checkCapabilities(stGlobal = globalThis.SillyTavern, helperGlobal = globalThis.TavernHelper) {
  const ctx = typeof stGlobal?.getContext === 'function' ? stGlobal.getContext() : null;
  const warnings = [];
  if (!ctx) {
    return {
      supported: false,
      readOnlyMode: true,
      readOnlyReason: '无法读取 SillyTavern.getContext()，已降级为只读模式',
      hasHelper: false,
      warnings: ['缺少 SillyTavern 上下文接口'],
    };
  }
  const hasHelper = !!helperGlobal && typeof helperGlobal.getChatMessages === 'function';
  if (!hasHelper) warnings.push('未检测到酒馆助手（TavernHelper），已降级为原生 ST 接口');
  const hasChatMetadata = typeof ctx.updateChatMetadata === 'function' && typeof ctx.saveMetadata === 'function';
  if (!hasChatMetadata) warnings.push('缺少聊天元数据写入接口，已禁用「仅此聊天」写回');
  const hasExtensionPrompt = typeof helperGlobal?.injectPrompts === 'function' || typeof ctx.setExtensionPrompt === 'function';
  if (!hasExtensionPrompt) warnings.push('缺少提示词注入接口，聊天补充不会自动注入');
  const hasHeaders = typeof ctx.getRequestHeaders === 'function';
  if (!hasHeaders) warnings.push('缺少请求头接口，已禁用角色卡导出与写回');

  return {
    supported: true,
    readOnlyMode: !hasHeaders,
    readOnlyReason: hasHeaders ? null : 'SillyTavern 核心请求接口不可用，已降级只读预览',
    hasHelper,
    hasChatMetadata,
    hasExtensionPrompt,
    hasCardWrite: hasHeaders,
    warnings,
  };
}

export function resolveUserScope(context) {
  const handle = context?.accountStorage?.getItem?.('user')
    || context?.name1
    || 'default-user';
  // Count code points so truncation cannot split an emoji's surrogate pair.
  return Array.from(String(handle).trim()).slice(0, 128).join('').trimEnd() || 'default-user';
}

export function readTargetSnapshot(context) {
  if (!context) {
    return {
      userScope: 'default-user',
      isGroup: false,
      hasCharacter: false,
      avatar: null,
      cardName: '',
      chatId: '',
      integrity: null,
      ruleRevision: 0,
      ruleEnabled: false,
      ruleText: '',
      messageCount: 0,
      isGenerating: false,
    };
  }
  const isGroup = context.groupId != null && context.groupId !== '';
  const char = !isGroup && context.characterId != null ? context.characters?.[context.characterId] : null;
  const chatId = context.getCurrentChatId?.() || context.chatId || char?.chat || '';
  const rule = context.chatMetadata?.stConnectAgent;
  return {
    userScope: resolveUserScope(context),
    isGroup,
    hasCharacter: !!char && !isGroup,
    avatar: char?.avatar ?? null,
    cardName: char?.name ?? '',
    chatId: chatId ? String(chatId) : '',
    integrity: context.chatMetadata?.integrity ?? null,
    ruleRevision: Number.isSafeInteger(rule?.revision) ? rule.revision : 0,
    ruleEnabled: !!rule?.enabled,
    ruleText: typeof rule?.text === 'string' ? rule.text : '',
    messageCount: Array.isArray(context.chat) ? context.chat.length : 0,
    isGenerating: !!context.streamingProcessor?.isGenerating,
  };
}

export function projectChatMessage(msg, fallbackIndex = 0) {
  const id = typeof msg?.message_id === 'string' || Number.isSafeInteger(msg?.message_id)
    ? msg.message_id
    : fallbackIndex;
  const role = msg?.role === 'user' || msg?.role === 'assistant' || msg?.role === 'system'
    ? msg.role
    : msg?.is_user
      ? 'user'
      : msg?.is_system
        ? 'system'
        : 'assistant';
  const name = typeof msg?.name === 'string' ? msg.name : role;
  const message = typeof msg?.message === 'string'
    ? msg.message
    : typeof msg?.mes === 'string'
      ? msg.mes
      : '';
  return { message_id: id, name, role, message };
}

export function collectChatMessages(context, helper, { mode = 'recent', count = 20, rangeStart, rangeEnd, excludedIds = [] } = {}) {
  const excluded = new Set(excludedIds);
  const rawChat = Array.isArray(context?.chat) ? context.chat : [];
  if (mode === 'none' || rawChat.length === 0) {
    return { messages: [], cutoffFloor: null, totalVisible: 0 };
  }
  let source;
  if (typeof helper?.getChatMessages === 'function') {
    const lastIndex = rawChat.length - 1;
    const range = lastIndex <= 0 ? '0' : '0-' + lastIndex;
    source = helper.getChatMessages(range, { hide_state: 'unhidden', include_swipes: false }) || [];
  } else {
    source = rawChat
      .map((item, idx) => (item && typeof item === 'object' ? { ...item, message_id: idx } : null))
      .filter(item => item && !item.is_system && item.role !== 'tool');
  }
  const projected = source.map((item, idx) => projectChatMessage(item, idx));
  const totalVisible = projected.length;
  let selected;
  if (mode === 'range') {
    const start = Number.isFinite(Number(rangeStart)) ? Number(rangeStart) : 0;
    const end = Number.isFinite(Number(rangeEnd)) ? Number(rangeEnd) : Number.MAX_SAFE_INTEGER;
    selected = projected.filter(m => Number(m.message_id) >= start && Number(m.message_id) <= end);
  } else {
    const n = Math.max(0, Math.min(200, Math.trunc(Number(count) || 20)));
    selected = n === 0 ? [] : projected.slice(-n);
  }
  const messages = selected.filter(m => !excluded.has(m.message_id));
  const cutoffFloor = messages.length ? messages.at(-1).message_id : null;
  return { messages, cutoffFloor, totalVisible };
}

export function readWorldbookBindings(context, helper) {
  const bindings = [];
  if (typeof helper?.getCharWorldbookNames === 'function') {
    try {
      const charBooks = helper.getCharWorldbookNames('current');
      if (charBooks?.primary) bindings.push({ scope: 'character-primary', name: String(charBooks.primary) });
      for (const extra of charBooks?.additional ?? []) {
        if (extra) bindings.push({ scope: 'character-additional', name: String(extra) });
      }
    } catch { /* Ignore missing char worldbooks */ }
  } else {
    const char = context?.characters?.[context?.characterId];
    const world = char?.data?.extensions?.world;
    if (world) bindings.push({ scope: 'character-primary', name: String(world) });
  }
  if (typeof helper?.getChatWorldbookName === 'function') {
    try {
      const chatBook = helper.getChatWorldbookName('current');
      if (chatBook) bindings.push({ scope: 'chat', name: String(chatBook) });
    } catch { /* Ignore missing chat worldbook */ }
  } else if (context?.chatMetadata?.world_info) {
    bindings.push({ scope: 'chat', name: String(context.chatMetadata.world_info) });
  }
  return bindings;
}

export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode(...view.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function exportCharacterPngBase64(context, avatar, fetchImpl = globalThis.fetch) {
  if (!avatar) throw new Error('未选择角色卡');
  const response = await fetchImpl('/api/characters/export', {
    method: 'POST',
    headers: {
      ...context.getRequestHeaders(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ format: 'png', avatar_url: avatar }),
  });
  if (!response.ok) throw new Error('导出角色卡 PNG 失败（HTTP ' + response.status + '）');
  const buf = await response.arrayBuffer();
  return bytesToBase64(new Uint8Array(buf));
}
