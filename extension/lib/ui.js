import { copyPlainText } from './clipboard.js';
import { formatBridgeError } from './api.js';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k === 'value') node.value = String(v);
    else if (k === 'checked') node.checked = Boolean(v);
    else if (k === 'disabled') node.disabled = Boolean(v);
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child == null) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function shortJobId(id) {
  if (!id) return '未创建任务';
  return id.length > 18 ? id.slice(0, 12) + '…' + id.slice(-4) : id;
}

export function mountPanel(handlers) {
  const root = el('div', { id: 'stca-panel', class: 'stca-panel stca-hidden' });
  document.body.appendChild(root);

  const state = {
    open: false,
    tab: 'chat',
    connOpen: false,
    health: null,
    notice: null,
    contextMode: 'recent',
    contextCount: 20,
    rangeStart: 0,
    rangeEnd: 50,
    excludedIds: [],
    previewMessages: null,
    cutoffFloor: null,
    permissionPreset: 'workspace-write',
    selectedModelKey: '',
    chatEvents: [],
    chatRuleText: '',
    lastSuggestion: null,
    polling: false,
    selectedFields: null,
    confirmAction: null,
    newCardName: '',
    savedNewAvatar: null,
    repoPath: '',
    repoEntries: [],
    repoFile: null,
    historyJobs: [],
    historyQuery: '',
    deleteConfirmTarget: null,
    deleteConfirmInput: '',
    lastProps: null,
    fallbackCopyText: null,
  };

  function setNotice(type, text) {
    state.notice = text ? { type, text } : null;
    rerender();
  }

  async function runBusy(fn) {
    try {
      return await fn();
    } catch (err) {
      setNotice('error', err?.message || formatBridgeError(err));
      return null;
    }
  }

  async function doCopy(text) {
    const res = await copyPlainText(text);
    if (res.ok) {
      state.fallbackCopyText = null;
      setNotice('ok', '已复制完整内容：' + (text.length > 32 ? text.slice(0, 24) + '…' : text));
    } else {
      state.fallbackCopyText = res.fallbackText;
      setNotice('warn', '剪贴板写入受限，请使用下方文本框全选并手动复制');
    }
  }

  async function pollTurn(afterSeq) {
    if (state.polling) return;
    state.polling = true;
    try {
      let cursor = afterSeq;
      while (state.polling) {
        const res = await handlers.onWaitTurn({ afterSeq: cursor, timeoutMs: 15000 });
        if (!res) break;
        cursor = res.cursor ?? cursor;
        if (res.chatRuleSuggestion) {
          state.lastSuggestion = res.chatRuleSuggestion;
        }
        if (res.reason === 'idle' || res.reason === 'input-required') {
          if (res.reason === 'input-required') {
            setNotice('warn', 'Agent 请求输入或授权（' + (res.state?.pendingInput?.join(', ') || 'approval') + '），首版不自动批准');
          }
          break;
        }
      }
    } catch (err) {
      setNotice('error', err?.message || formatBridgeError(err));
    } finally {
      state.polling = false;
      rerender();
    }
  }

  function renderHeader(props) {
    const { snapshot, job } = props;
    const jobId = job?.jobId || '';
    const statusText = job?.status || (snapshot.hasCharacter ? '待建任务' : '只读浏览');

    const copyBtn = jobId
      ? el('button', {
        class: 'stca-btn stca-btn-sm',
        type: 'button',
        text: '复制任务 ID',
        onClick: () => void doCopy(jobId),
      })
      : null;

    return el('div', { class: 'stca-header' }, [
      el('div', { class: 'stca-header-top' }, [
        el('div', { class: 'stca-title-group' }, [
          el('strong', { text: '改卡 Agent' }),
          el('span', { class: 'stca-badge', text: statusText }),
          jobId ? el('span', { class: 'stca-mono', title: jobId, text: shortJobId(jobId) }) : null,
          copyBtn,
        ]),
        el('div', { class: 'stca-header-actions' }, [
          el('button', {
            class: 'stca-btn stca-btn-sm',
            type: 'button',
            text: state.connOpen ? '收起连接' : '连接设置',
            onClick: () => { state.connOpen = !state.connOpen; rerender(); },
          }),
          el('button', {
            class: 'stca-btn stca-btn-sm',
            type: 'button',
            text: '收起',
            onClick: () => { state.open = false; root.classList.add('stca-hidden'); },
          }),
        ]),
      ]),
      el('div', { class: 'stca-meta-row' }, [
        el('span', { text: '角色：' + (snapshot.hasCharacter ? snapshot.cardName : snapshot.isGroup ? '群聊（写回已禁用）' : '未选择') }),
        el('span', { text: '聊天：' + (snapshot.chatId || '无') }),
        el('span', { text: '上下文截止楼层：' + (state.cutoffFloor != null ? '#' + state.cutoffFloor : '未附带') }),
      ]),
    ]);
  }

  function renderConnectionStrip(props) {
    const { config, capabilities, pluginStatus } = props;
    const banners = [];
    if (!capabilities.supported || capabilities.readOnlyMode || capabilities.warnings?.length) {
      banners.push(el('div', {
        class: 'stca-banner stca-banner-warn',
        text: capabilities.readOnlyReason || capabilities.warnings.join('；'),
      }));
    }
    if (state.notice) {
      banners.push(el('div', {
        class: 'stca-banner stca-banner-' + state.notice.type,
        text: state.notice.text,
      }));
    }
    if (state.fallbackCopyText) {
      const inp = el('input', {
        class: 'stca-input stca-mono',
        type: 'text',
        readonly: true,
        value: state.fallbackCopyText,
        onClick: e => e.target.select(),
      });
      banners.push(el('div', { class: 'stca-fallback-copy' }, [
        el('span', { text: '手动复制完整文本：' }),
        inp,
      ]));
    }
    if (!state.connOpen) return el('div', {}, banners);

    const urlInput = el('input', {
      class: 'stca-input',
      type: 'text',
      placeholder: 'http://127.0.0.1:17381 或 /api/plugins/st-connect-agent',
      value: config.bridgeUrl || '',
    });
    const tokenInput = el('input', {
      class: 'stca-input',
      type: 'password',
      placeholder: '配对凭据（直连必填；ST 服务端插件已配 token 时可留空）',
      value: config.pairToken || '',
    });
    const directBtn = el('button', {
      class: 'stca-btn stca-btn-xs',
      type: 'button',
      text: '本机直连 (17381)',
      onClick: () => { urlInput.value = 'http://127.0.0.1:17381'; },
    });
    const proxyBtn = el('button', {
      class: 'stca-btn stca-btn-xs',
      type: 'button',
      text: 'ST 服务端插件 / SSH',
      onClick: () => { urlInput.value = '/api/plugins/st-connect-agent'; },
    });
    const connectBtn = el('button', {
      class: 'stca-btn stca-btn-primary stca-btn-sm',
      type: 'button',
      text: '连接并检查',
      onClick: () => void runBusy(async () => {
        const h = await handlers.onSaveConnection({
          bridgeUrl: urlInput.value,
          pairToken: tokenInput.value,
        });
        state.health = h;
        setNotice('ok', '桥接已连接（ECC ' + (h.eccVersion || '未知') + '，dsh ' + (h.dsh?.mode || '未配置') + '）');
      }),
    });
    const reconnectSshBtn = pluginStatus?.mode === 'ssh' && handlers.onTunnelReconnect
      ? el('button', {
        class: 'stca-btn stca-btn-sm',
        type: 'button',
        text: '重连 SSH',
        onClick: () => void runBusy(async () => {
          const st = await handlers.onTunnelReconnect();
          setNotice('ok', 'SSH 隧道状态：' + (st?.ssh?.state || 'unknown'));
        }),
      })
      : null;

    return el('div', { class: 'stca-section' }, [
      ...banners,
      el('div', { class: 'stca-conn-box' }, [
        el('div', { class: 'stca-row-actions' }, [
          el('span', { class: 'stca-muted', text: '快速预设：' }),
          directBtn,
          proxyBtn,
        ]),
        el('div', { class: 'stca-field-row' }, [el('label', { text: '桥接地址' }), urlInput]),
        el('div', { class: 'stca-field-row' }, [el('label', { text: '配对凭据' }), tokenInput]),
        el('div', { class: 'stca-row-actions' }, [
          connectBtn,
          reconnectSshBtn,
          state.health ? el('span', { class: 'stca-muted', text: 'dsh 就绪：' + (state.health.dsh?.ready ? '是' : '待连接') }) : null,
        ]),
        pluginStatus ? el('div', {
          class: 'stca-muted',
          text: `服务端插件：${pluginStatus.mode}` +
            (pluginStatus.ssh ? ` · SSH ${pluginStatus.ssh.state || ''}` : '') +
            (pluginStatus.hasServerToken ? ' · 服务端已配置凭据' : '') +
            (pluginStatus.ssh?.lastError ? ` · ${pluginStatus.ssh.lastError}` : ''),
        }) : null,
      ]),
    ]);
  }

  function renderTabs() {
    const defs = [
      ['chat', '对话'],
      ['diff', '改动'],
      ['repo', '仓库'],
      ['history', '历史任务'],
    ];
    return el('div', { class: 'stca-tabs' }, defs.map(([id, label]) =>
      el('button', {
        class: 'stca-tab' + (state.tab === id ? ' active' : ''),
        type: 'button',
        text: label,
        onClick: () => {
          state.tab = id;
          if (id === 'history') void refreshHistory();
          if (id === 'repo' && state.lastProps?.job) void loadRepoTree('');
          rerender();
        },
      })
    ));
  }

  async function refreshHistory() {
    const res = await runBusy(() => handlers.onListJobs(state.historyQuery));
    if (res?.jobs) {
      state.historyJobs = res.jobs;
      rerender();
    }
  }

  async function loadRepoTree(relPath) {
    const res = await runBusy(() => handlers.onListTree(relPath));
    if (res) {
      state.repoPath = res.path || '';
      state.repoEntries = res.entries || [];
      rerender();
    }
  }

  function renderChatTab(props) {
    const { snapshot, capabilities, job, models, canUndoChatRule } = props;
    const children = [];

    children.push(el('div', {
      class: 'stca-banner stca-banner-info',
      text: '提示：即使桥接与 dsh 均在本机运行，dsh 配置的远程模型仍可能收到所选角色卡与聊天摘录，提交前请先预览删减。',
    }));

    // Context picker & preview
    const modeSel = el('select', {
      class: 'stca-select',
      onChange: e => { state.contextMode = e.target.value; state.previewMessages = null; rerender(); },
    }, [
      el('option', { value: 'none', text: '不附聊天' }),
      el('option', { value: 'recent', text: '最近 N 条可见消息' }),
      el('option', { value: 'range', text: '指定楼层范围' }),
    ]);
    modeSel.value = state.contextMode;

    const countInput = state.contextMode === 'recent'
      ? el('input', {
        class: 'stca-input stca-input-num',
        type: 'number',
        min: 1,
        max: 200,
        value: state.contextCount,
        onChange: e => { state.contextCount = Number(e.target.value) || 20; },
      })
      : null;

    const rangeStart = state.contextMode === 'range'
      ? el('input', {
        class: 'stca-input stca-input-num',
        type: 'number',
        min: 0,
        value: state.rangeStart,
        onChange: e => { state.rangeStart = Number(e.target.value) || 0; },
      })
      : null;

    const rangeEnd = state.contextMode === 'range'
      ? el('input', {
        class: 'stca-input stca-input-num',
        type: 'number',
        min: 0,
        value: state.rangeEnd,
        onChange: e => { state.rangeEnd = Number(e.target.value) || 0; },
      })
      : null;

    const previewBtn = el('button', {
      class: 'stca-btn stca-btn-sm',
      type: 'button',
      text: '预览消息',
      disabled: !snapshot.hasCharacter,
      onClick: () => {
        const res = handlers.onCollectPreview({
          mode: state.contextMode,
          count: state.contextCount,
          rangeStart: state.rangeStart,
          rangeEnd: state.rangeEnd,
          excludedIds: state.excludedIds,
        });
        state.previewMessages = res.messages;
        state.cutoffFloor = res.cutoffFloor;
        rerender();
      },
    });

    const createBtn = el('button', {
      class: 'stca-btn stca-btn-primary stca-btn-sm',
      type: 'button',
      text: job ? '另建新任务' : '新建改卡任务',
      disabled: !snapshot.hasCharacter || capabilities.readOnlyMode,
      onClick: () => void runBusy(async () => {
        const collected = state.previewMessages != null
          ? { messages: state.previewMessages, cutoffFloor: state.cutoffFloor }
          : handlers.onCollectPreview({
            mode: state.contextMode,
            count: state.contextCount,
            rangeStart: state.rangeStart,
            rangeEnd: state.rangeEnd,
            excludedIds: state.excludedIds,
          });
        state.previewMessages = collected.messages;
        state.cutoffFloor = collected.cutoffFloor;
        await handlers.onCreateJob({ contextMessages: collected.messages });
        state.lastSuggestion = null;
        setNotice('ok', '已创建独立 ECC 改卡任务');
      }),
    });

    children.push(el('div', { class: 'stca-card' }, [
      el('div', { class: 'stca-card-title', text: '1. 上下文摘录（仅提交 message_id / name / role / message）' }),
      el('div', { class: 'stca-row-actions' }, [modeSel, countInput, rangeStart, rangeEnd, previewBtn, createBtn]),
      state.previewMessages ? el('div', { class: 'stca-preview-list' }, state.previewMessages.length
        ? state.previewMessages.map(m => el('div', { class: 'stca-preview-item' }, [
          el('span', { class: 'stca-mono', text: `#${m.message_id} [${m.role}] ${m.name}: ` }),
          el('span', { text: m.message.slice(0, 120) + (m.message.length > 120 ? '…' : '') }),
          el('button', {
            class: 'stca-btn stca-btn-xs',
            type: 'button',
            text: '移除',
            onClick: () => {
              state.excludedIds.push(m.message_id);
              state.previewMessages = state.previewMessages.filter(x => x.message_id !== m.message_id);
              state.cutoffFloor = state.previewMessages.length ? state.previewMessages.at(-1).message_id : null;
              rerender();
            },
          }),
        ]))
        : el('div', { class: 'stca-muted', text: '本次不附带聊天记录' })
      ) : null,
    ]));

    // Conversation with dsh
    const permSel = el('select', {
      class: 'stca-select',
      onChange: e => { state.permissionPreset = e.target.value; },
    }, [
      el('option', { value: 'workspace-write', text: '权限：workspace-write（只改当前仓库）' }),
      el('option', { value: 'read-only', text: '权限：read-only（只读分析）' }),
    ]);
    permSel.value = state.permissionPreset;

    const modelOptions = [];
    for (const g of models?.groups ?? []) {
      for (const m of g.models ?? []) {
        modelOptions.push({ provider: g.id, model: m.id, label: `${g.name || g.id} / ${m.name || m.id}` });
      }
    }
    const modelSel = modelOptions.length
      ? el('select', {
        class: 'stca-select',
        onChange: e => {
          state.selectedModelKey = e.target.value;
          const chosen = modelOptions.find(x => `${x.provider}::${x.model}` === e.target.value);
          if (chosen && job) {
            void runBusy(async () => {
              const r = await handlers.onSelectModel({ provider: chosen.provider, model: chosen.model });
              if (r?.sharedInstanceWarning) {
                setNotice('warn', '当前为共享 dsh 实例，切换模型可能同时影响该实例的默认模型选择');
              }
            });
          }
        },
      }, [
        el('option', { value: '', text: '模型：会话默认' }),
        ...modelOptions.map(x => el('option', { value: `${x.provider}::${x.model}`, text: x.label })),
      ])
      : null;
    if (modelSel) modelSel.value = state.selectedModelKey;

    const events = job?.events ?? state.chatEvents;
    const promptBox = el('textarea', {
      class: 'stca-textarea',
      rows: 3,
      placeholder: '描述你想排查或修改的内容（例如：她刚坦白身份，下一轮又把我当陌生人）',
    });

    children.push(el('div', { class: 'stca-card' }, [
      el('div', { class: 'stca-card-title', text: '2. 改卡对话' }),
      el('div', { class: 'stca-row-actions' }, [permSel, modelSel]),
      el('div', { class: 'stca-transcript' }, events.length
        ? events.map(ev => el('div', { class: 'stca-msg stca-msg-' + (ev.role || 'meta') }, [
          el('span', { class: 'stca-msg-role', text: ev.role === 'user' ? '你' : ev.role === 'assistant' ? 'Agent' : ev.type }),
          el('div', { class: 'stca-msg-body', text: ev.text || ev.name || ev.kind || '' }),
        ]))
        : el('div', { class: 'stca-muted', text: '新建任务后在此发送改卡指令' })
      ),
      promptBox,
      el('div', { class: 'stca-row-actions' }, [
        el('button', {
          class: 'stca-btn stca-btn-primary stca-btn-sm',
          type: 'button',
          text: state.polling ? '运行中…' : '发送',
          disabled: !job || state.polling,
          onClick: () => void runBusy(async () => {
            const msg = promptBox.value.trim();
            if (!msg) return;
            promptBox.value = '';
            const res = await handlers.onSendPrompt({
              message: msg,
              permissionPreset: state.permissionPreset,
            });
            if (res) void pollTurn(res.cursor ?? 0);
          }),
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '中止本轮',
          disabled: !job,
          onClick: () => void runBusy(async () => {
            await handlers.onCancelTurn();
            setNotice('warn', '已请求中止本轮生成，保留当前草稿');
          }),
        }),
      ]),
    ]));

    // Only-this-chat rule section
    const suggestion = state.lastSuggestion || job?.chatRuleSuggestion;
    const ruleEditor = el('textarea', {
      class: 'stca-textarea',
      rows: 3,
      placeholder: '在此编辑当前聊天的「仅此聊天」补充规则（仅保存在本聊天，后续新建分支继承）',
      value: state.chatRuleText || snapshot.ruleText || '',
      onInput: e => { state.chatRuleText = e.target.value; },
    });

    children.push(el('div', { class: 'stca-card' }, [
      el('div', { class: 'stca-card-title', text: '3. 仅此聊天（分支创建时继承快照，互不串用）' }),
      el('div', {
        class: 'stca-muted',
        text: `当前状态：${snapshot.ruleEnabled ? '已启用' : '未启用'}（修订 #${snapshot.ruleRevision}）`,
      }),
      suggestion ? el('div', { class: 'stca-suggestion' }, [
        el('div', { text: 'Agent 建议的仅此聊天规则：' + (suggestion.title || '') }),
        el('div', { class: 'stca-mono', text: suggestion.text }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '填入编辑框',
          onClick: () => { state.chatRuleText = suggestion.text; ruleEditor.value = suggestion.text; },
        }),
      ]) : null,
      ruleEditor,
      el('div', { class: 'stca-row-actions' }, [
        el('button', {
          class: 'stca-btn stca-btn-primary stca-btn-sm',
          type: 'button',
          text: '应用到此聊天',
          disabled: !snapshot.hasCharacter || snapshot.isGroup || !capabilities.hasChatMetadata,
          onClick: () => void runBusy(async () => {
            const text = ruleEditor.value.trim();
            await handlers.onApplyChatRule({
              enabled: true,
              text,
              expectedChatId: snapshot.chatId,
              expectedIntegrity: snapshot.integrity,
              expectedRevision: snapshot.ruleRevision,
            });
            setNotice('ok', '已保存并回读核验「仅此聊天」规则');
          }),
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '关闭此聊天规则',
          disabled: !snapshot.hasCharacter || snapshot.isGroup || !snapshot.ruleEnabled,
          onClick: () => void runBusy(async () => {
            await handlers.onApplyChatRule({
              enabled: false,
              text: '',
              expectedChatId: snapshot.chatId,
              expectedIntegrity: snapshot.integrity,
              expectedRevision: snapshot.ruleRevision,
            });
            setNotice('ok', '已关闭当前聊天的补充规则');
          }),
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '撤销聊天规则',
          disabled: !canUndoChatRule,
          onClick: () => void runBusy(async () => {
            await handlers.onUndoChatRule();
            state.chatRuleText = '';
            setNotice('ok', '已撤销上一次聊天补充修改');
          }),
        }),
      ]),
    ]));

    return el('div', { class: 'stca-tab-body' }, children);
  }

  function renderDiffTab(props) {
    const { job, snapshot, capabilities, canUndoOriginalCard } = props;
    if (!job) {
      return el('div', { class: 'stca-tab-body' }, [
        el('div', { class: 'stca-muted', text: '暂无活跃任务，请先在「对话」或「历史任务」中选择任务。' }),
      ]);
    }
    const diff = job.diff || {};
    const fieldDiffs = diff.fieldDiffs || [];
    const selected = state.selectedFields ?? fieldDiffs.filter(f => f.allowed && !f.blockedReason).map(f => f.path);

    const children = [];
    children.push(el('div', { class: 'stca-row-actions' }, [
      el('button', {
        class: 'stca-btn stca-btn-sm',
        type: 'button',
        text: '刷新校验与差异',
        onClick: () => void runBusy(async () => {
          await handlers.onRefreshDiff();
          setNotice('ok', '已完成 ECC 校验与差异刷新');
        }),
      }),
      el('span', {
        class: diff.canApply ? 'stca-badge stca-badge-ok' : 'stca-badge stca-badge-warn',
        text: diff.canApply ? '可应用改动' : '不可直接应用',
      }),
    ]));

    if (diff.staleExternalEdits) {
      children.push(el('div', {
        class: 'stca-banner stca-banner-warn',
        text: '检测到仓库在外部被修改，请先点击「刷新校验与差异」后再提交。',
      }));
    }
    if (diff.stage1Report?.wholeCardReplacementBlocked) {
      children.push(el('div', {
        class: 'stca-banner stca-banner-info',
        text: '基线对比检测到 V2/未注册字段归一化，已自动启用「仅合并已授权纯文本字段」保护，绝不整卡覆盖。',
      }));
    }
    if (diff.blockedChanges?.length) {
      children.push(el('div', { class: 'stca-card stca-card-danger' }, [
        el('div', { class: 'stca-card-title', text: '已拦截变更（需回退后才可应用）' }),
        ...diff.blockedChanges.map(b => el('div', { class: 'stca-mono', text: `${b.path}: ${b.reason}` })),
      ]));
    }

    if (!fieldDiffs.length) {
      children.push(el('div', { class: 'stca-muted', text: '当前没有角色卡纯文本字段差异。' }));
    } else {
      for (const item of fieldDiffs) {
        const isChecked = selected.includes(item.path);
        const checkbox = el('input', {
          type: 'checkbox',
          checked: isChecked,
          disabled: !item.allowed || Boolean(item.blockedReason),
          onChange: e => {
            const set = new Set(selected);
            if (e.target.checked) set.add(item.path);
            else set.delete(item.path);
            state.selectedFields = [...set];
            rerender();
          },
        });
        children.push(el('div', { class: 'stca-card' }, [
          el('div', { class: 'stca-diff-head' }, [
            checkbox,
            el('strong', { class: 'stca-mono', text: item.path }),
            item.blockedReason ? el('span', { class: 'stca-badge stca-badge-danger', text: item.blockedReason }) : null,
          ]),
          item.warning ? el('div', { class: 'stca-banner stca-banner-warn', text: item.warning }) : null,
          el('div', { class: 'stca-diff-lines' }, (item.lineDiff || []).map(line =>
            el('div', {
              class: 'stca-diff-line stca-diff-' + line.kind,
              text: (line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  ') + line.text,
            })
          )),
        ]));
      }
    }

    const newNameInput = el('input', {
      class: 'stca-input',
      type: 'text',
      placeholder: '另存新卡名称（留空沿用原名，导出独立文件名）',
      value: state.newCardName,
      onInput: e => { state.newCardName = e.target.value; },
    });

    const canWriteCard = diff.canApply && snapshot.hasCharacter && !snapshot.isGroup
      && !capabilities.readOnlyMode && snapshot.avatar === job.owner.avatar;

    children.push(el('div', { class: 'stca-card' }, [
      el('div', { class: 'stca-card-title', text: '保存到角色卡 / 导出' }),
      el('div', { class: 'stca-field-row' }, [el('label', { text: '新卡名称' }), newNameInput]),
      el('div', { class: 'stca-row-actions' }, [
        el('button', {
          class: 'stca-btn stca-btn-primary stca-btn-sm',
          type: 'button',
          text: '更新原卡',
          disabled: !canWriteCard || !selected.length,
          onClick: () => void runBusy(async () => {
            const freshness = await handlers.onCheckFreshness(selected);
            if (!freshness.ok) {
              setNotice('warn', freshness.reason || '原卡已在外部被编辑，存在字段冲突');
              return;
            }
            state.confirmAction = { type: 'updateOriginal', selectedFields: [...selected] };
            rerender();
          }),
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '撤销原卡修改',
          disabled: !canUndoOriginalCard,
          onClick: () => void runBusy(async () => {
            await handlers.onUndoOriginalCard();
            setNotice('ok', '已撤销上一次原卡写回并通过回读校验');
          }),
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '另存为新卡',
          disabled: !diff.canApply || !snapshot.hasCharacter || snapshot.isGroup || capabilities.readOnlyMode,
          onClick: () => {
            state.confirmAction = { type: 'saveNew', newName: newNameInput.value };
            rerender();
          },
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '导出 PNG',
          disabled: !diff.canApply,
          onClick: () => void runBusy(async () => {
            await handlers.onExportFile({ format: 'png', newName: newNameInput.value });
            setNotice('ok', '已导出 PNG');
          }),
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '导出 JSON',
          disabled: !diff.canApply,
          onClick: () => void runBusy(async () => {
            await handlers.onExportFile({ format: 'json', newName: newNameInput.value });
            setNotice('ok', '已导出 JSON');
          }),
        }),
      ]),
      state.confirmAction ? el('div', { class: 'stca-confirm-box' }, [
        el('div', {
          text: state.confirmAction.type === 'updateOriginal'
            ? `确认将 ${state.confirmAction.selectedFields.join(', ')} 写回原卡「${job.owner.cardName}」？所有使用该原卡的聊天后续生成都会受影响。`
            : `确认以独立新角色导入酒馆（不覆盖原卡「${job.owner.cardName}」及现有聊天）？`,
        }),
        el('div', { class: 'stca-row-actions' }, [
          el('button', {
            class: 'stca-btn stca-btn-primary stca-btn-sm',
            type: 'button',
            text: '确认提交',
            onClick: () => void runBusy(async () => {
              const action = state.confirmAction;
              state.confirmAction = null;
              if (action.type === 'updateOriginal') {
                await handlers.onUpdateOriginalCard(action.selectedFields);
                setNotice('ok', '已更新原卡并完成服务端字段回读核验');
              } else {
                const saved = await handlers.onSaveAsNewCard({ newName: action.newName });
                state.savedNewAvatar = saved.newAvatar;
                setNotice('ok', '已另存为新卡：' + saved.newAvatar);
              }
            }),
          }),
          el('button', {
            class: 'stca-btn stca-btn-sm',
            type: 'button',
            text: '取消',
            onClick: () => { state.confirmAction = null; rerender(); },
          }),
        ]),
      ]) : null,
      state.savedNewAvatar ? el('div', { class: 'stca-row-actions' }, [
        el('span', { class: 'stca-muted', text: '新卡已导入（仍停留在当前聊天）：' + state.savedNewAvatar }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '打开新卡',
          onClick: () => void handlers.onOpenNewCard(state.savedNewAvatar),
        }),
      ]) : null,
    ]));

    return el('div', { class: 'stca-tab-body' }, children);
  }

  function renderRepoTab(props) {
    const { job } = props;
    if (!job) {
      return el('div', { class: 'stca-tab-body' }, [
        el('div', { class: 'stca-muted', text: '未选择任务。请在「历史任务」中通过任务 ID 加载仓库。' }),
      ]);
    }
    const crumbs = state.repoPath ? state.repoPath.split('/') : [];
    const nav = el('div', { class: 'stca-row-actions' }, [
      el('button', { class: 'stca-btn stca-btn-xs', type: 'button', text: '根目录', onClick: () => void loadRepoTree('') }),
      ...crumbs.map((seg, i) => {
        const sub = crumbs.slice(0, i + 1).join('/');
        return el('button', { class: 'stca-btn stca-btn-xs', type: 'button', text: '/ ' + seg, onClick: () => void loadRepoTree(sub) });
      }),
    ]);

    return el('div', { class: 'stca-tab-body' }, [
      el('div', { class: 'stca-card' }, [
        el('div', { class: 'stca-mono stca-muted', text: job.androidLogicalPath || job.displayPath || '' }),
        el('div', { class: 'stca-row-actions' }, [
          el('button', {
            class: 'stca-btn stca-btn-primary stca-btn-sm',
            type: 'button',
            text: '在资源管理器中打开',
            onClick: () => void runBusy(async () => {
              const r = await handlers.onOpenExplorer(job.jobId);
              setNotice('ok', '已请求打开目录：' + (r.status || 'launch-requested'));
            }),
          }),
          el('button', {
            class: 'stca-btn stca-btn-sm',
            type: 'button',
            text: '复制仓库路径',
            onClick: () => void doCopy(job.androidLogicalPath || job.displayPath || ''),
          }),
          el('button', {
            class: 'stca-btn stca-btn-sm',
            type: 'button',
            text: '刷新目录',
            onClick: () => void loadRepoTree(state.repoPath),
          }),
        ]),
      ]),
      nav,
      el('div', { class: 'stca-repo-list' }, state.repoEntries.map(entry =>
        el('div', { class: 'stca-repo-entry' }, [
          el('button', {
            class: 'stca-link-btn',
            type: 'button',
            text: (entry.type === 'directory' ? '[目录] ' : '') + entry.name,
            onClick: () => {
              if (entry.type === 'directory') void loadRepoTree(entry.path);
              else void runBusy(async () => {
                state.repoFile = await handlers.onReadFile(entry.path, 0);
                rerender();
              });
            },
          }),
          entry.status !== 'unchanged' ? el('span', { class: 'stca-badge', text: entry.status }) : null,
        ])
      )),
      state.repoFile ? el('div', { class: 'stca-card' }, [
        el('div', { class: 'stca-card-title stca-mono', text: state.repoFile.path }),
        state.repoFile.kind === 'image'
          ? el('img', {
            class: 'stca-repo-img',
            alt: state.repoFile.path,
            src: `data:${state.repoFile.mime};base64,${state.repoFile.dataBase64}`,
          })
          : el('pre', { class: 'stca-repo-pre' }, [el('code', { text: state.repoFile.text || '' })]),
        state.repoFile.nextOffset != null
          ? el('button', {
            class: 'stca-btn stca-btn-sm',
            type: 'button',
            text: '加载下一页',
            onClick: () => void runBusy(async () => {
              state.repoFile = await handlers.onReadFile(state.repoFile.path, state.repoFile.nextOffset);
              rerender();
            }),
          })
          : null,
      ]) : null,
    ]);
  }

  function renderHistoryTab() {
    const searchInput = el('input', {
      class: 'stca-input',
      type: 'text',
      placeholder: '粘贴完整任务 ID 或关键词搜索',
      value: state.historyQuery,
      onInput: e => { state.historyQuery = e.target.value; },
    });
    return el('div', { class: 'stca-tab-body' }, [
      el('div', { class: 'stca-row-actions' }, [
        searchInput,
        el('button', { class: 'stca-btn stca-btn-sm', type: 'button', text: '查询 / 刷新', onClick: () => void refreshHistory() }),
      ]),
      ...state.historyJobs.map(item => el('div', { class: 'stca-card' }, [
        el('div', { class: 'stca-row-actions' }, [
          el('strong', { text: item.owner?.cardName || item.repoDir }),
          el('span', { class: 'stca-mono', text: item.jobId }),
        ]),
        el('div', { class: 'stca-muted', text: `聊天：${item.owner?.chatId || ''} · 状态：${item.status || 'created'}` }),
        el('div', { class: 'stca-row-actions' }, [
          el('button', {
            class: 'stca-btn stca-btn-primary stca-btn-xs',
            type: 'button',
            text: '加载任务',
            onClick: () => void runBusy(async () => {
              await handlers.onSelectJob(item.jobId);
              state.tab = 'chat';
              rerender();
            }),
          }),
          el('button', {
            class: 'stca-btn stca-btn-xs',
            type: 'button',
            text: '复制任务 ID',
            onClick: () => void doCopy(item.jobId),
          }),
          el('button', {
            class: 'stca-btn stca-btn-xs',
            type: 'button',
            text: '清理记录',
            onClick: () => void runBusy(async () => {
              await handlers.onDeleteJob(item.jobId, { deleteRepo: false });
              await refreshHistory();
              setNotice('ok', '已清理历史记录（保留本机仓库）');
            }),
          }),
          el('button', {
            class: 'stca-btn stca-btn-xs stca-btn-danger',
            type: 'button',
            text: '删除仓库',
            onClick: () => {
              state.deleteConfirmTarget = item.jobId;
              state.deleteConfirmInput = '';
              rerender();
            },
          }),
        ]),
        state.deleteConfirmTarget === item.jobId ? el('div', { class: 'stca-confirm-box' }, [
          el('div', { text: '危险操作：输入完整任务 ID 以确认同时删除本机 ECC 仓库目录：' }),
          el('input', {
            class: 'stca-input stca-mono',
            type: 'text',
            placeholder: item.jobId,
            value: state.deleteConfirmInput,
            onInput: e => { state.deleteConfirmInput = e.target.value; },
          }),
          el('div', { class: 'stca-row-actions' }, [
            el('button', {
              class: 'stca-btn stca-btn-danger stca-btn-xs',
              type: 'button',
              text: '确认删除仓库',
              onClick: () => void runBusy(async () => {
                if (state.deleteConfirmInput.trim() !== item.jobId) {
                  setNotice('warn', '输入的任务 ID 不匹配');
                  return;
                }
                await handlers.onDeleteJob(item.jobId, { deleteRepo: true, confirmJobId: item.jobId });
                state.deleteConfirmTarget = null;
                await refreshHistory();
                setNotice('ok', '已删除任务记录与本机仓库');
              }),
            }),
            el('button', {
              class: 'stca-btn stca-btn-xs',
              type: 'button',
              text: '取消',
              onClick: () => { state.deleteConfirmTarget = null; rerender(); },
            }),
          ]),
        ]) : null,
      ])),
    ]);
  }

  function rerender() {
    if (!state.lastProps) return;
    render(state.lastProps);
  }

  function render(props) {
    state.lastProps = props;
    root.textContent = '';
    root.appendChild(renderHeader(props));
    root.appendChild(renderConnectionStrip(props));
    root.appendChild(renderTabs());
    if (state.tab === 'chat') root.appendChild(renderChatTab(props));
    else if (state.tab === 'diff') root.appendChild(renderDiffTab(props));
    else if (state.tab === 'repo') root.appendChild(renderRepoTab(props));
    else root.appendChild(renderHistoryTab());
  }

  return {
    toggleOpen() {
      state.open = !state.open;
      root.classList.toggle('stca-hidden', !state.open);
    },
    render,
    destroy() {
      state.polling = false;
      root.remove();
    },
  };
}
