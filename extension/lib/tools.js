import { button, el } from './dom.js';
import { isRunning } from './session.js';
import { isTauriTavern, parsePairing } from './api.js';

const fieldNames = {
  description: '角色描述', personality: '性格', scenario: '场景', first_mes: '开场白',
  mes_example: '对话示例', creator_notes: '作者备注', system_prompt: '系统提示词',
  post_history_instructions: '历史记录后指令',
};

// Group runs of unchanged lines without modifying the diff used for export.
export function diffChunks(lines) {
  const chunks = [];
  for (const line of lines) {
    const last = chunks.at(-1);
    if (line.kind === 'ctx' && last?.kind === 'ctx') last.lines.push(line.text);
    else chunks.push({ kind: line.kind, lines: [line.text] });
  }
  return chunks;
}

function renderChanges(lines) {
  return el('div', { class: 'stca-diff-lines' }, diffChunks(lines).map(({ kind, lines }) => {
    const text = lines.join('\n');
    if (kind === 'ctx' && (lines.length > 3 || text.length > 160)) {
      return el('details', { class: 'stca-unchanged' }, [
        el('summary', { text: '未改动 · ' + lines.length + ' 行' }),
        el('div', { text }),
      ]);
    }
    return el('div', {
      class: 'stca-diff-line stca-diff-' + kind,
      text: (kind === 'add' ? '+ ' : kind === 'del' ? '- ' : '  ') + text,
    });
  }));
}

export function createTools({ handlers, state, rerender, close, runBusy, setNotice, doCopy, connect }) {
  function renderConnection({ config, connection, capabilities, pluginStatus }) {
    const banners = capabilities.warnings.map(text => el('div', { class: 'stca-banner stca-banner-warn', text }));
    if (connection.error) banners.push(el('div', { class: 'stca-banner stca-banner-error', text: connection.error }));
    const health = connection.health;
    if (health) {
      banners.push(el('div', { class: 'stca-banner stca-banner-ok',
        text: '桥接已连接 · DSH ' + (health.dsh?.ready ? '就绪' : '待连接') + ' · ECC ' + (health.eccVersion || '未检测到') }));
    }
    const destination = el('span');
    const describe = () => {
      destination.textContent = urlInput.value.trim() || '尚未填写地址';
    };
    const inTauri = isTauriTavern();
    const urlInput = el('input', {
      class: 'stca-input',
      type: 'text',
      placeholder: inTauri ? 'http://127.0.0.1:17381' : 'http://127.0.0.1:17381 或 /api/plugins/st-connect-agent',
      value: config.bridgeUrl || '', 'aria-label': '桥接地址', onInput: describe,
    });
    describe();
    function unpack() {
      if (!tokenInput.value.trim().startsWith('STCA1:')) return;
      const info = parsePairing({ pairToken: tokenInput.value });
      tokenInput.value = info.pairToken;
      urlInput.value = info.bridgeUrl;
      describe();
    }
    const tokenInput = el('input', {
      class: 'stca-input',
      type: 'password',
      placeholder: '粘贴配对信息或单独的凭据',
      value: config.pairToken || '', autocomplete: 'off', 'aria-label': '配对信息或凭据',
      onFocus: e => e.target.select(),
      onInput: () => { try { unpack(); } catch { /* Report incomplete input on submit. */ } },
      onKeydown: e => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); connectBtn.click(); }
      },
    });
    const pasteBtn = button('粘贴', async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (!text || !tokenInput.isConnected) throw Error();
        tokenInput.value = text.trim();
        unpack();
      } catch {
        tokenInput.focus();
        setNotice('warn', '请长按输入框，粘贴 DSH「改卡 Agent」中的配对信息');
      }
    }, { glyph: 'paste' });
    function useAddress(value) {
      if (urlInput.value !== value) tokenInput.value = '';
      urlInput.value = value;
      describe();
    }
    const directBtn = el('button', {
      class: 'stca-btn stca-btn-xs',
      type: 'button',
      text: '本机直连 (17381)',
      onClick: () => useAddress('http://127.0.0.1:17381'),
    });
    const proxyBtn = inTauri ? null : el('button', {
      class: 'stca-btn stca-btn-xs',
      type: 'button',
      text: 'ST 服务端插件 / SSH',
      onClick: () => useAddress('/api/plugins/st-connect-agent'),
    });
    const connectBtn = el('button', {
      class: 'stca-btn stca-btn-primary stca-btn-sm',
      type: 'button',
      text: '连接',
      onClick: async () => {
        connectBtn.disabled = true;
        connectBtn.textContent = '正在连接…';
        try { await connect({ bridgeUrl: urlInput.value, pairToken: tokenInput.value }); }
        finally { connectBtn.disabled = false; connectBtn.textContent = '连接'; }
      },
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

    return el('div', { class: 'stca-tab-body' }, [
      ...banners,
      el('div', { class: 'stca-conn-box' }, [
        el('div', { text: '在 DSH 侧栏打开「改卡 Agent」，点「复制配对信息」，再粘贴到这里。' }),
        el('div', { class: 'stca-field-row' }, [tokenInput, pasteBtn]),
        el('details', { class: 'stca-endpoint' }, [
          el('summary', {}, ['桥接地址 · ', destination]),
          el('div', { class: 'stca-field-row' }, [urlInput]),
          el('div', { class: 'stca-row-actions' }, [directBtn, proxyBtn]),
          el('p', { class: 'stca-muted', text: inTauri
            ? 'TauriTavern 仅支持本机直连（不支持 ST 服务端插件）；若修改了端口可展开填写。Android / iOS 首次连接若弹出端点授权提示，请点击「信任并连接」。'
            : '使用 ST 服务端插件或独立桥接时，可展开手动填写桥接地址与凭据；服务端插件已配置凭据时可留空。' }),
        ]),
        el('div', { class: 'stca-row-actions' }, [
          connectBtn,
          reconnectSshBtn,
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

  async function refreshHistory() {
    const { key } = state.lastProps;
    const query = state.historyQuery;
    const res = await runBusy(() => handlers.onListJobs(query));
    if (key !== state.lastProps.key || query !== state.historyQuery) return;
    state.historyJobs = res?.jobs || [];
    state.historyLoaded = true;
    rerender();
  }

  async function loadRepoTree(relPath) {
    const jobId = state.lastProps.job?.jobId;
    const res = await runBusy(() => handlers.onListTree(relPath));
    if (res && jobId === state.lastProps.job?.jobId) {
      state.repoPath = res.path || '';
      state.repoEntries = res.entries || [];
      state.repoFile = null;
      rerender();
    }
  }

  function renderRules({ snapshot, job, capabilities, canUndoChatRule }) {
    const children = [];
    const suggestion = job?.chatRuleSuggestion;
    const ruleEditor = el('textarea', {
      class: 'stca-textarea',
      rows: 3,
      placeholder: '在此编辑当前聊天的「仅此聊天」补充规则（仅保存在本聊天，后续新建分支继承）',
      value: state.chatRuleText ?? snapshot.ruleText ?? '',
      onInput: e => { state.chatRuleText = e.target.value; },
    });

    children.push(el('div', { class: 'stca-card' }, [
      el('div', { class: 'stca-card-title', text: '新分支继承创建时的规则，后续修改互不影响' }),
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
            state.chatRuleText = null;
            rerender();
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
            state.chatRuleText = null;
            rerender();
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
        el('div', { class: 'stca-muted', text: '发送首条消息或从历史对话中选择任务，即可查看改动。' }),
      ]);
    }
    const diff = job.diff || {};
    const fieldDiffs = diff.fieldDiffs || [];
    const ready = !isRunning(job) && !props.pending && !diff.staleExternalEdits && diff.canApply;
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
        text: diff.canApply ? '校验通过 · 可应用' : fieldDiffs.length ? '需检查后再应用' : '暂无可应用的改动',
      }),
    ]));

    if (diff.validation?.errors?.length) {
      children.push(el('div', { class: 'stca-banner stca-banner-warn', text: '校验未通过 · ' + diff.validation.errors.join('、') }));
    }
    if (diff.staleExternalEdits) {
      children.push(el('div', {
        class: 'stca-banner stca-banner-warn',
        text: '检测到仓库在外部被修改，请先点击「刷新校验与差异」后再提交。',
      }));
    }
    if (diff.stage1Report?.wholeCardReplacementBlocked) {
      children.push(el('div', {
        class: 'stca-banner stca-banner-info',
        text: '检测到卡片格式差异。写回时只更新勾选的文本字段，保留原卡其他内容。',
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
            state.confirmAction = null;
            rerender();
          },
        });
        children.push(el('div', { class: 'stca-card' }, [
          el('label', { class: 'stca-diff-head' }, [
            checkbox,
            el('strong', { text: fieldNames[item.path.replace(/^data\./, '')] || item.path, title: item.path }),
            item.blockedReason ? el('span', { class: 'stca-badge stca-badge-danger', text: item.blockedReason }) : null,
          ]),
          item.warning ? el('div', { class: 'stca-banner stca-banner-warn', text: item.warning }) : null,
          renderChanges(item.lineDiff || []),
        ]));
      }
    }

    const newNameInput = el('input', {
      class: 'stca-input',
      type: 'text',
      placeholder: '另存或导出时使用，可留空',
      value: state.newCardName,
      onInput: e => { state.newCardName = e.target.value; },
    });

    const canWriteCard = ready && props.targetMatches && snapshot.hasCharacter && !snapshot.isGroup
      && !capabilities.readOnlyMode && snapshot.avatar === job.owner.avatar;

    children.push(el('div', { class: 'stca-card' }, [
      el('div', { class: 'stca-card-title', text: '保存到角色卡 / 导出' }),
      el('div', { class: 'stca-field-row' }, [el('label', { text: '新卡名称' }), newNameInput]),
      el('div', { class: 'stca-row-actions' }, [
        el('button', {
          class: 'stca-btn stca-btn-primary stca-btn-sm',
          type: 'button',
          text: '更新原卡…',
          disabled: !canWriteCard || !selected.length,
          onClick: () => void runBusy(async () => {
            const freshness = await handlers.onCheckFreshness(selected);
            if (state.lastProps.job?.jobId !== job.jobId || state.lastProps.job.diff !== diff) return;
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
          disabled: !canUndoOriginalCard || !props.targetMatches || isRunning(job),
          onClick: () => void runBusy(async () => {
            await handlers.onUndoOriginalCard();
            setNotice('ok', '已撤销上一次原卡写回并通过回读校验');
          }),
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '另存为新卡',
          disabled: !canWriteCard || !selected.length,
          onClick: () => {
            state.confirmAction = { type: 'saveNew', newName: newNameInput.value, selectedFields: selected };
            rerender();
          },
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '导出 PNG',
          disabled: !ready || !selected.length,
          onClick: () => void runBusy(async () => {
            await handlers.onExportFile({ format: 'png', newName: newNameInput.value, selectedFields: selected });
            setNotice('ok', '已导出 PNG');
          }),
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '导出 JSON',
          disabled: !ready || !selected.length,
          onClick: () => void runBusy(async () => {
            await handlers.onExportFile({ format: 'json', newName: newNameInput.value, selectedFields: selected });
            setNotice('ok', '已导出 JSON');
          }),
        }),
      ]),
      state.confirmAction && canWriteCard ? el('div', { class: 'stca-confirm-box' }, [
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
              if (!action || state.lastProps.job?.jobId !== job.jobId || state.lastProps.job.diff !== diff) return;
              state.confirmAction = null;
              rerender();
              if (action.type === 'updateOriginal') {
                await handlers.onUpdateOriginalCard(action.selectedFields);
                setNotice('ok', '已更新原卡并完成服务端字段回读核验');
              } else {
                const saved = await handlers.onSaveAsNewCard({ newName: action.newName, selectedFields: action.selectedFields });
                state.savedNewAvatar = saved.newAvatar;
                rerender();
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
        el('div', { class: 'stca-muted', text: '发送首条消息后，会为本次对话创建独立仓库。' }),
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
            text: job.androidLogicalPath ? '在文件管理器中打开' : '在资源管理器中打开',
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
                const file = await handlers.onReadFile(entry.path, 0);
                if (state.lastProps.job?.jobId !== job.jobId) return;
                state.repoFile = file;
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
              const file = await handlers.onReadFile(state.repoFile.path, state.repoFile.nextOffset);
              if (state.lastProps.job?.jobId !== job.jobId) return;
              state.repoFile = file;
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
      !state.historyJobs.length ? el('p', { class: 'stca-muted', text: state.historyLoaded ? '暂无匹配的对话' : '正在读取历史对话…' }) : null,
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
            text: '打开对话',
            onClick: () => void runBusy(async () => {
              if (await handlers.onSelectJob(item.jobId)) close();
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

  async function refreshWorkspace() {
    if (!handlers.onRefreshWorkspace) return;
    await runBusy(() => handlers.onRefreshWorkspace());
    rerender();
  }

  function renderWorkspace({ workspace, connection }) {
    if (!connection?.health) {
      return el('div', { class: 'stca-tab-body' }, [
        el('div', { class: 'stca-muted', text: '请先在「连接设置」连接桥接服务，再查看或切换改卡仓库。' }),
      ]);
    }
    const current = workspace?.current || null;
    const workspaces = workspace?.workspaces || [];
    const currentPath = current?.androidLogicalPath || current?.displayPath || current?.path || '';
    const pathInput = el('input', {
      class: 'stca-input stca-mono',
      type: 'text',
      placeholder: '输入本机目录绝对路径（支持 ~/...）',
      value: state.workspaceInput ?? current?.path ?? '',
      'aria-label': '改卡仓库路径',
      onInput: e => { state.workspaceInput = e.target.value; },
    });
    const children = [];
    if (workspace?.warning) {
      children.push(el('div', { class: 'stca-banner stca-banner-warn', text: '上次保存的改卡仓库暂不可用，已回退至默认目录：' + workspace.warning }));
    }
    children.push(el('div', { class: 'stca-card' }, [
      el('div', { class: 'stca-row-actions' }, [
        el('div', { class: 'stca-card-title', text: '当前改卡仓库' }),
        el('span', {
          class: current?.registeredInDsh ? 'stca-badge stca-badge-ok' : 'stca-badge',
          text: current?.registeredInDsh ? '已同步为 DSH 工作区' : '自动同步为 DSH 工作区',
        }),
      ]),
      el('div', { class: 'stca-mono', text: currentPath || '正在读取…' }),
      el('div', { class: 'stca-muted', text: '所选目录会同步注册为 DSH 工作区，后续新建改卡会话将归入该工作区，不会落入「未分组」。已有历史任务仍可正常打开。' }),
    ]));
    if (workspaces.length) {
      children.push(el('div', { class: 'stca-card' }, [
        el('div', { class: 'stca-card-title', text: '已有 DSH 工作区' }),
        ...workspaces.map(w => el('button', {
          class: 'stca-line',
          type: 'button',
          onClick: () => void runBusy(async () => {
            await handlers.onSetWorkspace({ path: w.path });
            state.workspaceInput = null;
            setNotice('ok', '已切换改卡仓库并同步为 DSH 工作区');
            rerender();
          }),
        }, [
          el('span', { text: w.title || w.path }),
          el('small', { text: w.active ? '当前' : w.path }),
        ])),
      ]));
    }
    children.push(el('div', { class: 'stca-card' }, [
      el('div', { class: 'stca-card-title', text: '指定其他目录' }),
      pathInput,
      el('div', { class: 'stca-row-actions' }, [
        el('button', {
          class: 'stca-btn stca-btn-primary stca-btn-sm',
          type: 'button',
          text: '设为改卡仓库',
          onClick: () => void runBusy(async () => {
            const target = pathInput.value.trim();
            if (!target) { setNotice('warn', '请先输入目录路径'); return; }
            await handlers.onSetWorkspace({ path: target });
            state.workspaceInput = null;
            setNotice('ok', '已设置改卡仓库并同步为 DSH 工作区');
            rerender();
          }),
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '恢复默认',
          disabled: !workspace || workspace.isDefault,
          onClick: () => void runBusy(async () => {
            await handlers.onSetWorkspace({ reset: true });
            state.workspaceInput = null;
            setNotice('ok', '已恢复默认改卡仓库');
            rerender();
          }),
        }),
        el('button', {
          class: 'stca-btn stca-btn-sm',
          type: 'button',
          text: '刷新',
          onClick: () => void refreshWorkspace(),
        }),
      ]),
    ]));
    return el('div', { class: 'stca-tab-body' }, children);
  }

  return {
    render: { connection: renderConnection, workspace: renderWorkspace, rules: renderRules, diff: renderDiffTab, repo: renderRepoTab, history: renderHistoryTab },
    refreshHistory, loadRepoTree, refreshWorkspace,
  };
}
