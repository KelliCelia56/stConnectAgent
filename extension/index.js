import { createBridgeApi, isPluginProxyUrl, parsePairing } from './lib/api.js';
import { checkCapabilities, collectChatMessages, exportCharacterPngBase64, readTargetSnapshot, readWorldbookBindings } from './lib/context.js';
import { applyChatRule, createChatRuleStore, getChatRuleUndoState, syncChatRuleInjection, undoChatRule } from './lib/chat-rule.js';
import { checkTargetFreshness, createCardUndoStore, exportCardFile, saveAsNewCard, undoOriginalCard, updateOriginalCard } from './lib/card-apply.js';
import { conversationKey, createSession, createTabStorage, matchesTarget } from './lib/session.js';
import { mountPanel } from './lib/ui.js';

const EXTENSION_KEY = 'stConnectAgent';
const WAND_ITEM_ID = 'stca-wand-menu-item';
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
  const storage = createTabStorage();
  let observer = null;
  let unsubscribers = [];
  let panel = null;
  let backHook = null;
  let connection = { status: 'idle' };
  let checkId = 0;
  let modelsCache = null;
  let workspaceCache = null;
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
    return {
      bridgeUrl: settings.bridgeUrl || DEFAULT_BRIDGE_URL,
      pairToken: storage.get('pairToken'),
      userScope: snap.userScope,
    };
  }

  function saveConnectionConfig({ bridgeUrl, pairToken }) {
    const settings = getSettings();
    if (typeof bridgeUrl === 'string' && bridgeUrl.trim()) {
      settings.bridgeUrl = bridgeUrl.trim();
      getContextSafe()?.saveSettingsDebounced?.();
    }
    if (typeof pairToken === 'string') storage.set('pairToken', pairToken.trim());
  }

  const makeApi = readConfig => createBridgeApi({
    getConfig: readConfig,
    getHostHeaders: () => getContextSafe()?.getRequestHeaders?.() ?? {},
  });
  const api = makeApi(getConfig);

  const snapshot = () => readTargetSnapshot(getDeps().context);
  const session = createSession({
    api, storage, getSnapshot: snapshot, onChange: refreshUiState,
    getKey: () => conversationKey(getConfig().bridgeUrl, snapshot()),
  });

  async function connect(cfg) {
    // Test a new destination in isolation. A typo must not switch jobs or
    // replace the last working endpoint/token in the current tab.
    const candidate = cfg ? parsePairing(cfg) : getConfig();
    const client = cfg ? makeApi(() => ({ ...candidate, userScope: snapshot().userScope })) : api;
    const id = ++checkId;
    const { bridgeUrl, pairToken } = candidate;
    const proxy = isPluginProxyUrl(bridgeUrl);
    const previous = connection;
    connection = { status: proxy || pairToken ? 'checking' : 'idle' };
    refreshUiState();
    if (connection.status === 'idle') {
      return;
    }
    try {
      const health = await client.health();
      if (id !== checkId) return;
      if (!health?.ok || !health.dsh) throw new Error('该地址没有返回改卡 Agent 的状态，请检查桥接端口');
      if (cfg) saveConnectionConfig(candidate);
      modelsCache = workspaceCache = pluginStatusCache = null;
      connection = { status: health.dsh?.ready ? 'ready' : 'waiting', health };
      refreshUiState();
    } catch (error) {
      if (id !== checkId) return;
      connection = cfg && previous.health ? previous : { status: 'error', error: error.message };
      refreshUiState();
      throw error;
    }
    if (proxy) void api.pluginStatus().then(status => {
      if (id !== checkId) return;
      pluginStatusCache = status;
      refreshUiState();
    }).catch(() => {});
    // A slow model catalogue or workspace lookup should not delay restoring the active conversation.
    void api.models().then(models => {
      if (id !== checkId) return;
      modelsCache = models;
      refreshUiState();
    }).catch(() => {});
    void api.getWorkspace().then(ws => {
      if (id !== checkId) return;
      workspaceCache = ws;
      refreshUiState();
    }).catch(() => {});
    await session.restore();
    if (id !== checkId) return;
    return connection.health;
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

  function refreshUiState() {
    if (!panel) return;
    const deps = getDeps();
    const capabilities = checkCapabilities(stGlobal ?? globalThis.SillyTavern, getHelperSafe() ?? helperGlobal);
    const snapshot = readTargetSnapshot(deps.context);
    const chatUndo = getChatRuleUndoState(deps);
    const cardUndo = snapshot.avatar ? cardUndoStore.get(snapshot.avatar) : null;
    session.sync();
    panel.render({
      ...session.state,
      connection,
      targetMatches: !session.job || matchesTarget(session.job, snapshot),
      capabilities,
      snapshot,
      config: getConfig(),
      models: modelsCache,
      workspace: workspaceCache,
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
      refreshUiState();
      if (panel?.isOpen() && connection.health) await panel.restore();
    });
    for (const evt of [types.CHARACTER_EDITED, types.GENERATION_STARTED, types.GENERATION_ENDED, types.GENERATION_STOPPED]) {
      on(evt, () => { void refreshUiState(); });
    }
  }

  async function createJob({ messages: contextMessages }, check) {
    const deps = getDeps();
    const snap = readTargetSnapshot(deps.context);
    if (!snap.hasCharacter || !snap.avatar) throw new Error('请先选择一张角色卡');
    const pngBase64 = await exportCharacterPngBase64(deps.context, snap.avatar);
    check();
    const worldbooks = readWorldbookBindings(deps.context, deps.helper);
    return api.createJob({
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
  }

  async function audited(action, perform) {
    const jobId = session.job?.jobId;
    const result = await perform();
    if (jobId) {
      try { await api.audit(jobId, { action, ok: true }); } catch { /* Non-fatal */ }
    }
    refreshUiState();
    return result;
  }

  function bindPanelActions() {
    if (panel) return;
    panel = mountPanel({
      storage,
      onConnect: connect,
      onRestore: session.restore,
      onNew: session.clear,
      onSelectJob: id => session.load(id),
      onRetryWait: session.poll,
      onCancelTurn: session.cancel,
      onTunnelReconnect: async () => {
        pluginStatusCache = await api.tunnelReconnect();
        refreshUiState();
        return pluginStatusCache;
      },
      onCollectPreview: opts => {
        const deps = getDeps();
        return collectChatMessages(deps.context, deps.helper, opts);
      },
      onSubmit: args => session.submit({ ...args, create: createJob }),
      onApplyChatRule: opts => audited('apply', () => applyChatRule(getDeps(), opts)),
      onUndoChatRule: () => audited('rollback', () => undoChatRule(getDeps())),
      onRefreshDiff: session.refreshDiff,
      onCheckFreshness: async selectedFields => {
        if (!session.job) throw new Error('未选择任务');
        return checkTargetFreshness(getCardDeps(), session.job, session.job.diff, selectedFields);
      },
      onUpdateOriginalCard: fields => audited('apply', () =>
        updateOriginalCard(getCardDeps(), session.job, session.job.diff, fields)),
      onUndoOriginalCard: () => audited('rollback', () => undoOriginalCard(getCardDeps(), snapshot().avatar)),
      onSaveAsNewCard: opts => audited('save', () =>
        saveAsNewCard(getCardDeps(), api, session.job, {
          expectedTreeDigest: session.job.diff.treeDigest,
          ...opts,
        })),
      onOpenNewCard: async avatar => {
        const ctx = getDeps().context;
        const idx = ctx?.characters?.findIndex?.(c => c.avatar === avatar);
        if (idx >= 0 && typeof ctx.selectCharacterById === 'function') {
          await ctx.selectCharacterById(idx);
        }
      },
      onExportFile: opts => audited('export', () =>
        exportCardFile(api, session.job, {
          expectedTreeDigest: session.job.diff.treeDigest,
          ...opts,
        })),
      onListTree: async (relPath = '') => api.repoTree(session.job.jobId, { path: relPath }),
      onReadFile: async (relPath, offset = 0) => api.repoFile(session.job.jobId, { path: relPath, offset }),
      onOpenExplorer: async jobId => api.openExplorer(jobId),
      onRefreshWorkspace: async () => {
        workspaceCache = await api.getWorkspace();
        refreshUiState();
        return workspaceCache;
      },
      onSetWorkspace: async body => {
        workspaceCache = await api.setWorkspace(body);
        refreshUiState();
        return workspaceCache;
      },
      onListJobs: async q => api.listJobs(q ? { q } : {}),
      onDeleteJob: async (jobId, opts) => {
        const res = await api.deleteJob(jobId, opts);
        if (session.job?.jobId === jobId) session.clear();
        refreshUiState();
        return res;
      },
    });
  }

  function installBackHook() {
    if (backHook || typeof globalThis.__TAURITAVERN_HANDLE_BACK__ !== 'function') return;
    const prev = globalThis.__TAURITAVERN_HANDLE_BACK__;
    let active = true;
    const wrapped = () => {
      if (active && panel?.handleBack?.()) return true;
      return prev();
    };
    backHook = { prev, wrapped, deactivate: () => { active = false; } };
    globalThis.__TAURITAVERN_HANDLE_BACK__ = wrapped;
  }

  function removeBackHook() {
    if (!backHook) return;
    backHook.deactivate();
    if (globalThis.__TAURITAVERN_HANDLE_BACK__ === backHook.wrapped) {
      globalThis.__TAURITAVERN_HANDLE_BACK__ = backHook.prev;
    }
    backHook = null;
  }

  function enable() {
    bindPanelActions();
    installBackHook();
    watchWandMenu();
    subscribeEvents();
    syncChatRuleInjection(getDeps());
    void refreshUiState();
  }

  function disable() {
    removeBackHook();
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
    checkId++;
    session.reset();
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
