import { createBridgeApi, isPluginProxyUrl } from './lib/api.js';
import { checkCapabilities, collectChatMessages, exportCharacterPngBase64, readTargetSnapshot, readWorldbookBindings } from './lib/context.js';
import { applyChatRule, createChatRuleStore, getChatRuleUndoState, syncChatRuleInjection, undoChatRule } from './lib/chat-rule.js';
import { checkTargetFreshness, createCardUndoStore, exportCardFile, saveAsNewCard, undoOriginalCard, updateOriginalCard } from './lib/card-apply.js';
import { mountPanel } from './lib/ui.js';

const EXTENSION_KEY = 'stConnectAgent';
const WAND_ITEM_ID = 'stca-wand-menu-item';
const TOKEN_STORAGE_KEY = 'stca.pairToken';
const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:17381';

function getContextSafe() {
  return typeof globalThis.SillyTavern?.getContext === 'function'
    ? globalThis.SillyTavern.getContext()
    : null;
}

function getHelperSafe() {
  return globalThis.TavernHelper ?? null;
}

export function createExtensionController({ stGlobal = globalThis.SillyTavern, helperGlobal = globalThis.TavernHelper } = {}) {
  const injectionState = { handle: null };
  const undoStore = createChatRuleStore();
  const cardUndoStore = createCardUndoStore();
  const chatJobBindings = new Map();
  let observer = null;
  let unsubscribers = [];
  let panel = null;
  let activeJob = null;
  let modelsCache = null;
  let pluginStatusCache = null;

  function getSettings() {
    const ctx = getContextSafe() ?? stGlobal?.getContext?.();
    if (!ctx) return { bridgeUrl: DEFAULT_BRIDGE_URL };
    ctx.extensionSettings ??= {};
    ctx.extensionSettings[EXTENSION_KEY] ??= { bridgeUrl: DEFAULT_BRIDGE_URL };
    return ctx.extensionSettings[EXTENSION_KEY];
  }

  function getConfig() {
    const settings = getSettings();
    const ctx = getContextSafe() ?? stGlobal?.getContext?.();
    const snap = readTargetSnapshot(ctx);
    let pairToken = '';
    try { pairToken = globalThis.sessionStorage?.getItem(TOKEN_STORAGE_KEY) || ''; } catch { /* Ignore */ }
    return {
      bridgeUrl: settings.bridgeUrl || DEFAULT_BRIDGE_URL,
      pairToken,
      userScope: snap.userScope,
    };
  }

  function saveConnectionConfig({ bridgeUrl, pairToken }) {
    const settings = getSettings();
    if (typeof bridgeUrl === 'string' && bridgeUrl.trim()) {
      settings.bridgeUrl = bridgeUrl.trim();
      getContextSafe()?.saveSettingsDebounced?.();
    }
    if (typeof pairToken === 'string') {
      try {
        if (pairToken.trim()) globalThis.sessionStorage?.setItem(TOKEN_STORAGE_KEY, pairToken.trim());
        else globalThis.sessionStorage?.removeItem(TOKEN_STORAGE_KEY);
      } catch { /* Ignore */ }
    }
  }

  const api = createBridgeApi({
    getConfig,
    getHostHeaders: () => getContextSafe()?.getRequestHeaders?.() ?? {},
  });

  function chatKey(snapshot) {
    return `${snapshot.userScope}::${snapshot.avatar || ''}::${snapshot.chatId || ''}`;
  }

  function getDeps() {
    return {
      context: getContextSafe() ?? stGlobal?.getContext?.(),
      helper: getHelperSafe() ?? helperGlobal,
      injectionState,
      undoStore,
    };
  }

  function getCardDeps() {
    return {
      context: getContextSafe() ?? stGlobal?.getContext?.(),
      undoStore: cardUndoStore,
    };
  }

  async function refreshUiState() {
    if (!panel) return;
    const deps = getDeps();
    const capabilities = checkCapabilities(stGlobal ?? globalThis.SillyTavern, getHelperSafe() ?? helperGlobal);
    const snapshot = readTargetSnapshot(deps.context);
    const chatUndo = getChatRuleUndoState(deps);
    const cardUndo = snapshot.avatar ? cardUndoStore.get(snapshot.avatar) : null;
    panel.render({
      capabilities,
      snapshot,
      config: getConfig(),
      job: activeJob,
      models: modelsCache,
      pluginStatus: pluginStatusCache,
      canUndoChatRule: Boolean(chatUndo),
      canUndoOriginalCard: Boolean(cardUndo && cardUndo.avatar === snapshot.avatar),
    });
  }

  function mountWandMenuItem() {
    if (typeof document === 'undefined') return false;
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return false;
    for (const stale of document.querySelectorAll('#' + WAND_ITEM_ID)) stale.remove();
    const item = document.createElement('div');
    item.id = WAND_ITEM_ID;
    item.className = 'list-group-item flex-container flexGap5';
    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-wand-magic-sparkles extensionsMenuExtensionButton';
    const label = document.createElement('span');
    label.textContent = '改卡 Agent';
    item.append(icon, label);
    item.addEventListener('click', () => {
      panel?.toggleOpen();
      void refreshUiState();
    });
    menu.appendChild(item);
    const menuBtn = document.getElementById('extensionsMenuButton');
    if (menuBtn && menuBtn.style.display === 'none') {
      menuBtn.style.display = '';
    }
    return true;
  }

  function watchWandMenu() {
    if (typeof document === 'undefined') return;
    if (mountWandMenuItem()) return;
    observer?.disconnect();
    observer = new MutationObserver(() => {
      if (mountWandMenuItem()) {
        observer?.disconnect();
        observer = null;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function subscribeEvents() {
    const ctx = getContextSafe() ?? stGlobal?.getContext?.();
    const es = ctx?.eventSource;
    const types = ctx?.eventTypes;
    if (!es || !types) return;
    const on = (eventName, fn) => {
      if (!eventName || typeof es.on !== 'function') return;
      es.on(eventName, fn);
      unsubscribers.push(() => es.removeListener?.(eventName, fn) ?? es.off?.(eventName, fn));
    };
    on(types.CHAT_CHANGED, async () => {
      const deps = getDeps();
      syncChatRuleInjection(deps);
      const snap = readTargetSnapshot(deps.context);
      const boundJobId = chatJobBindings.get(chatKey(snap));
      if (boundJobId) {
        try { activeJob = await api.getJob(boundJobId); } catch { /* Keep current view */ }
      } else {
        activeJob = null;
      }
      await refreshUiState();
    });
    for (const evt of [types.CHARACTER_EDITED, types.GENERATION_STARTED, types.GENERATION_ENDED, types.GENERATION_STOPPED]) {
      on(evt, () => { void refreshUiState(); });
    }
  }

  function bindPanelActions() {
    if (panel) return;
    panel = mountPanel({
      onSaveConnection: async cfg => {
        saveConnectionConfig(cfg);
        if (isPluginProxyUrl(cfg.bridgeUrl)) {
          try { pluginStatusCache = await api.pluginStatus(); } catch { pluginStatusCache = null; }
        } else {
          pluginStatusCache = null;
        }
        const health = await api.health();
        try { modelsCache = await api.models(); } catch { modelsCache = null; }
        await refreshUiState();
        return health;
      },
      onTunnelReconnect: async () => {
        pluginStatusCache = await api.tunnelReconnect();
        await refreshUiState();
        return pluginStatusCache;
      },
      onCollectPreview: opts => {
        const deps = getDeps();
        return collectChatMessages(deps.context, deps.helper, opts);
      },
      onCreateJob: async ({ contextMessages }) => {
        const deps = getDeps();
        const snap = readTargetSnapshot(deps.context);
        if (!snap.hasCharacter || !snap.avatar) throw new Error('请先选择一张角色卡');
        const pngBase64 = await exportCharacterPngBase64(deps.context, snap.avatar);
        const worldbooks = readWorldbookBindings(deps.context, deps.helper);
        const job = await api.createJob({
          pngBase64,
          owner: {
            userScope: snap.userScope,
            avatar: snap.avatar,
            cardName: snap.cardName,
            chatId: snap.chatId || 'default',
            ...(snap.integrity ? { integrity: snap.integrity } : {}),
            ruleRevision: snap.ruleRevision,
          },
          contextMessages,
          worldbooks,
        });
        activeJob = job;
        chatJobBindings.set(chatKey(snap), job.jobId);
        await refreshUiState();
        return job;
      },
      onSelectJob: async jobId => {
        activeJob = await api.getJob(jobId);
        const snap = readTargetSnapshot(getDeps().context);
        if (snap.hasCharacter && activeJob?.owner?.avatar === snap.avatar && activeJob?.owner?.chatId === snap.chatId) {
          chatJobBindings.set(chatKey(snap), jobId);
        }
        await refreshUiState();
        return activeJob;
      },
      onSendPrompt: async body => {
        if (!activeJob) throw new Error('请先新建或选择一个任务');
        const res = await api.chatSend(activeJob.jobId, body);
        activeJob = await api.getJob(activeJob.jobId);
        await refreshUiState();
        return res;
      },
      onWaitTurn: async body => {
        if (!activeJob) return null;
        const res = await api.chatWait(activeJob.jobId, body);
        activeJob = await api.getJob(activeJob.jobId);
        await refreshUiState();
        return res;
      },
      onCancelTurn: async () => {
        if (!activeJob) return null;
        const res = await api.chatCancel(activeJob.jobId);
        activeJob = await api.getJob(activeJob.jobId);
        await refreshUiState();
        return res;
      },
      onSelectModel: async body => {
        if (!activeJob) throw new Error('请先新建或选择一个任务');
        return api.chatModel(activeJob.jobId, body);
      },
      onApplyChatRule: async opts => {
        const res = await applyChatRule(getDeps(), opts);
        if (activeJob) {
          try { await api.audit(activeJob.jobId, { action: 'apply', ok: true }); } catch { /* Non-fatal */ }
        }
        await refreshUiState();
        return res;
      },
      onUndoChatRule: async () => {
        const res = await undoChatRule(getDeps());
        if (activeJob) {
          try { await api.audit(activeJob.jobId, { action: 'rollback', ok: true }); } catch { /* Non-fatal */ }
        }
        await refreshUiState();
        return res;
      },
      onRefreshDiff: async () => {
        if (!activeJob) throw new Error('未选择任务');
        const diff = await api.refreshDiff(activeJob.jobId);
        activeJob = await api.getJob(activeJob.jobId);
        await refreshUiState();
        return diff;
      },
      onCheckFreshness: async selectedFields => {
        if (!activeJob) throw new Error('未选择任务');
        return checkTargetFreshness(getCardDeps(), activeJob, activeJob.diff, selectedFields);
      },
      onUpdateOriginalCard: async selectedFields => {
        if (!activeJob) throw new Error('未选择任务');
        const res = await updateOriginalCard(getCardDeps(), activeJob, activeJob.diff, selectedFields);
        try { await api.audit(activeJob.jobId, { action: 'apply', ok: true }); } catch { /* Non-fatal */ }
        await refreshUiState();
        return res;
      },
      onUndoOriginalCard: async () => {
        const snap = readTargetSnapshot(getDeps().context);
        const res = await undoOriginalCard(getCardDeps(), snap.avatar);
        if (activeJob) {
          try { await api.audit(activeJob.jobId, { action: 'rollback', ok: true }); } catch { /* Non-fatal */ }
        }
        await refreshUiState();
        return res;
      },
      onSaveAsNewCard: async opts => {
        if (!activeJob) throw new Error('未选择任务');
        const res = await saveAsNewCard(getCardDeps(), api, activeJob, {
          expectedTreeDigest: activeJob.diff.treeDigest,
          ...opts,
        });
        try { await api.audit(activeJob.jobId, { action: 'save', ok: true }); } catch { /* Non-fatal */ }
        await refreshUiState();
        return res;
      },
      onOpenNewCard: async avatar => {
        const ctx = getDeps().context;
        const idx = ctx?.characters?.findIndex?.(c => c.avatar === avatar);
        if (idx >= 0 && typeof ctx.selectCharacterById === 'function') {
          await ctx.selectCharacterById(idx);
        }
      },
      onExportFile: async opts => {
        if (!activeJob) throw new Error('未选择任务');
        const res = await exportCardFile(api, activeJob, {
          expectedTreeDigest: activeJob.diff.treeDigest,
          ...opts,
        });
        try { await api.audit(activeJob.jobId, { action: 'export', ok: true }); } catch { /* Non-fatal */ }
        return res;
      },
      onListTree: async (relPath = '') => api.repoTree(activeJob.jobId, { path: relPath }),
      onReadFile: async (relPath, offset = 0) => api.repoFile(activeJob.jobId, { path: relPath, offset }),
      onOpenExplorer: async jobId => api.openExplorer(jobId),
      onListJobs: async q => api.listJobs(q ? { q } : {}),
      onDeleteJob: async (jobId, opts) => {
        const res = await api.deleteJob(jobId, opts);
        if (activeJob?.jobId === jobId) activeJob = null;
        await refreshUiState();
        return res;
      },
    });
  }

  function enable() {
    bindPanelActions();
    watchWandMenu();
    subscribeEvents();
    syncChatRuleInjection(getDeps());
    void refreshUiState();
  }

  function disable() {
    observer?.disconnect();
    observer = null;
    for (const unsub of unsubscribers) {
      try { unsub(); } catch { /* Ignore */ }
    }
    unsubscribers = [];
    if (typeof injectionState.handle?.uninject === 'function') {
      try { injectionState.handle.uninject(); } catch { /* Ignore */ }
      injectionState.handle = null;
    }
    const deps = getDeps();
    try { deps.helper?.uninjectPrompts?.(['stConnectAgent']); } catch { /* Ignore */ }
    try { deps.context?.setExtensionPrompt?.('stConnectAgent', '', 1, 0); } catch { /* Ignore */ }
    if (typeof document !== 'undefined') {
      document.getElementById(WAND_ITEM_ID)?.remove();
    }
    panel?.destroy();
    panel = null;
  }

  return { enable, disable, refreshUiState, getApi: () => api };
}

export function onEnable() {
  if (!globalThis.__stConnectAgentInstance) {
    globalThis.__stConnectAgentInstance = createExtensionController();
    globalThis.__stConnectAgentInstance.enable();
  }
}

export function onDisable() {
  globalThis.__stConnectAgentInstance?.disable();
  globalThis.__stConnectAgentInstance = null;
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  onEnable();
}
