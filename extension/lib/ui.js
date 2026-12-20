import { copyPlainText } from './clipboard.js';
import { formatBridgeError } from './api.js';
import { button, el, fitInput, icon, iconButton } from './dom.js';
import { createContextPicker } from './context-picker.js';
import { createTranscript } from './transcript.js';
import { createTools } from './tools.js';
import { isRunning } from './session.js';

const titles = {
  history: '历史对话', connection: '连接设置', context: '聊天摘录', confirm: '发送前确认',
  model: '选择模型', permission: '本轮权限', menu: '更多选项', rules: '仅此聊天', diff: '审阅改动', repo: '角色仓库', workspace: '改卡仓库',
};
const statuses = { idle: '未配对', checking: '连接中', ready: '已连接', waiting: '等待 DSH', error: '连接失败' };

export function mountPanel(handlers) {
  const { storage } = handlers;
  const state = { lastProps: null, historyQuery: '', historyJobs: [], permission: 'workspace-write', model: null };
  let drawer = null, previousFocus, toastTimer, draftKey, destroy = false, submitting = null;
  const picker = createContextPicker(handlers.onCollectPreview);
  const root = el('section', { id: 'stca-panel', class: 'stca-panel stca-hidden', 'aria-label': '改卡 Agent' });
  const notice = el('div', { class: 'stca-toast', hidden: true, role: 'status', 'aria-live': 'polite' });
  function setNotice(type, text) {
    clearTimeout(toastTimer);
    notice.hidden = !text;
    notice.className = 'stca-toast stca-banner-' + type;
    notice.replaceChildren(el('span', { text }), iconButton('关闭提示', 'xmark', () => { notice.hidden = true; }));
    if (type !== 'error') toastTimer = setTimeout(() => { notice.hidden = true; }, 3400);
  }
  async function runBusy(fn) {
    const key = state.lastProps?.key;
    try { return await fn(); }
    catch (error) {
      if (!destroy && key === state.lastProps?.key) setNotice('error', error?.message || formatBridgeError(error));
      return null;
    }
  }
  async function doCopy(text) {
    const res = await copyPlainText(text);
    if (res.ok) setNotice('ok', '已复制');
    else {
      setNotice('error', '请手动复制');
      const input = el('textarea', { class: 'stca-input', readonly: true, value: text, 'aria-label': '复制内容' });
      notice.prepend(input);
      input.select();
    }
  }

  const name = el('strong', { class: 'stca-title' });
  const statusLabel = el('span');
  const status = el('button', { type: 'button', class: 'stca-status', onClick: () => open('connection') },
    [el('span', { class: 'stca-dot' }), statusLabel]);
  const expand = iconButton('全屏', 'expand', toggleFullscreen, 'stca-expand');
  const history = iconButton('历史对话', 'clock-rotate-left', () => open('history'));
  const newButton = iconButton('新建对话', 'pen-to-square', newChat);
  const header = el('header', { class: 'stca-head' }, [
    history, name, status, newButton, expand, iconButton('更多选项', 'ellipsis', () => open('menu')),
    iconButton('收起', 'xmark', hide),
  ]);
  const transcript = createTranscript({
    open, copy: doCopy, retry: handlers.onRetryWait,
    choosePrompt: seed => {
      if (!field.value.trim()) { field.value = seed; inputChanged(); }
      field.focus();
    },
  });
  const field = el('textarea', {
    class: 'stca-prompt', rows: 1, 'aria-label': '改卡消息',
    onInput: inputChanged,
    onKeydown: event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229
          && !matchMedia('(pointer: coarse)').matches) {
        event.preventDefault();
        if (!send.disabled && !isRunning(state.lastProps.job)) requestSend();
      }
    },
  });
  const countLabel = el('span');
  const context = el('button', { class: 'stca-mini stca-context', type: 'button', 'aria-label': '聊天摘录',
    onClick: () => open('context') }, [icon('paperclip'), countLabel]);
  const modelLabel = el('span');
  const model = el('button', { class: 'stca-mini stca-model', type: 'button', 'aria-label': '选择模型',
    onClick: () => open('model') }, [modelLabel, icon('chevron-down')]);
  const permissionLabel = el('span');
  const permission = el('button', { class: 'stca-mini stca-permission', type: 'button', 'aria-label': '本轮权限',
    onClick: () => open('permission') }, [icon('sliders'), permissionLabel]);
  const send = iconButton('发送', 'arrow-up', () => {
    if (isRunning(state.lastProps.job)) void runBusy(handlers.onCancelTurn);
    else requestSend();
  }, 'stca-send');
  const footer = el('footer', { class: 'stca-foot' }, [
    el('div', { class: 'stca-composer' }, [
      field, el('div', { class: 'stca-toolbar' }, [context, model, permission, send]),
    ]),
  ]);
  const main = el('div', { class: 'stca-main' }, [header, transcript.root, footer]);
  const heading = el('strong', { id: 'stca-sheet-title' });
  const content = el('div', { class: 'stca-content' });
  const closeButton = iconButton('关闭抽屉', 'xmark', close);
  const sheet = el('div', { class: 'stca-sheet', role: 'dialog', 'aria-labelledby': heading.id }, [
    el('div', { class: 'stca-sheet-head' }, [heading, closeButton]), content,
  ]);
  const layer = el('div', { class: 'stca-layer', hidden: true, onClick: e => { if (e.target === layer) close(); } }, [sheet]);
  const tools = createTools({ handlers, state, rerender, close, runBusy, doCopy, setNotice, connect });
  const handle = el('div', { class: 'stca-resize', role: 'separator', 'aria-orientation': 'vertical',
    'aria-label': '调整面板宽度', tabindex: 0 });
  const width = Number(storage.get('width'));
  if (width >= 400 && width <= 1440) root.style.setProperty('--stca-width', width + 'px');
  function setWidth(pixels) {
    const n = Math.max(400, Math.min(innerWidth - 32, 1440, Math.round(pixels)));
    root.style.setProperty('--stca-width', n + 'px');
    handle.setAttribute('aria-valuenow', String(n));
    storage.set('width', String(n));
    fitInput(field);
  }
  handle.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', e => {
    if (handle.hasPointerCapture(e.pointerId)) setWidth(root.getBoundingClientRect().right - e.clientX);
  });
  handle.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    setWidth(root.offsetWidth + (e.key === 'ArrowLeft' ? 24 : -24));
  });
  function toggleFullscreen() {
    const full = root.classList.toggle('stca-full');
    expand.replaceChildren(icon(full ? 'compress' : 'expand'));
    expand.title = full ? '退出全屏' : '全屏';
    expand.setAttribute('aria-label', expand.title);
    fitInput(field);
  }
  root.append(main, handle, layer, notice);
  document.body.append(root);
  root.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      if (drawer) close();
      else if (root.classList.contains('stca-full')) toggleFullscreen();
      else hide();
    }
  });
  function close() {
    drawer = null;
    state.confirmAction = null;
    state.deleteConfirmTarget = null;
    layer.hidden = true;
    main.inert = false;
    content.replaceChildren();
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    previousFocus = null;
  }
  function hide() {
    close();
    root.classList.add('stca-hidden');
    notice.hidden = true;
  }
  function open(which) {
    if (!drawer) previousFocus = document.activeElement;
    drawer = which;
    main.inert = true;
    layer.hidden = false;
    sheet.dataset.view = which;
    heading.textContent = titles[which];
    notice.hidden = true;
    state.confirmAction = null;
    if (which === 'history') state.historyLoaded = false;
    rerender(true);
    closeButton.focus({ preventScroll: true });
    if (which === 'history') void tools.refreshHistory();
    if (which === 'repo' && state.lastProps.job) void tools.loadRepoTree('');
    if (which === 'workspace' && state.lastProps.connection?.health) void tools.refreshWorkspace();
  }
  function rerender(top = false) {
    if (!drawer || destroy) return;
    const scroll = top ? 0 : content.scrollTop;
    const props = state.lastProps;
    const create = tools.render[drawer];
    content.replaceChildren(create ? create(props) : options(props));
    content.scrollTop = scroll;
    if (state.confirmAction || state.deleteConfirmTarget) {
      content.querySelector('.stca-confirm-box')?.scrollIntoView({ block: 'nearest' });
    }
  }

  function line(text, glyph, action, detail = '', disabled = false) {
    return el('button', { class: 'stca-line', type: 'button', onClick: action, disabled }, [
      icon(glyph), el('span', { text }), detail ? el('small', { text: detail }) : null, icon('chevron-right'),
    ]);
  }
  function options(props) {
    const { job, models, snapshot, targetMatches } = props;
    if (drawer === 'context' || drawer === 'confirm') {
      return picker.render({
        props, confirm: drawer === 'confirm', message: field.value.trim(), submit, close,
        permission: state.permission, model: state.model?.label || '会话默认模型',
        onChange: updateComposer, onError: text => setNotice('error', text),
        newChat: () => { newChat(); open('context'); },
      });
    }
    const body = el('div', { class: 'stca-tab-body' });
    if (drawer === 'menu') {
      if (job) body.append(el('div', { class: 'stca-muted', text: job.owner.cardName + ' · ' + job.owner.chatId }));
      body.append(
        line('查看改动', 'file-lines', () => open('diff'), job?.diff?.fieldDiffs?.length ? job.diff.fieldDiffs.length + ' 处' : ''),
        line('仅此聊天', 'comment-dots', () => open('rules'), snapshot.ruleEnabled ? '已启用' : '未启用', !targetMatches),
        line('改卡仓库', 'folder-tree', () => open('workspace'), props.workspace?.current?.workspaceTitle || ''),
        line('角色仓库', 'folder-open', () => open('repo')),
        line('连接设置', 'plug', () => open('connection'), statusLabel.textContent),
      );
      if (job) body.append(line('复制任务 ID', 'copy', () => doCopy(job.jobId)));
    }
    if (drawer === 'permission') {
      for (const [preset, label, note] of [['workspace-write', '允许改稿', '只改任务仓库'], ['read-only', '只读分析', '禁止改稿']]) {
        body.append(line(label, preset === state.permission ? 'check' : 'shield', () => {
          state.permission = preset;
          storage.set('permission.' + props.key, preset);
          updateComposer();
          close();
        }, note));
      }
    }
    if (drawer === 'model') {
      if (models?.sharedInstanceWarning) body.append(el('p', { class: 'stca-banner stca-banner-warn',
        text: '选择其他模型会在下次发送时切换，也可能改变共享 DSH 实例的默认模型。' }));
      body.append(line('会话默认', state.model ? 'sliders' : 'check', () => chooseModel(null)));
      if (!models?.groups?.length) body.append(line('重新获取模型', 'rotate-right', () => void connect()));
      for (const group of models?.groups || []) {
        body.append(el('strong', { text: group.name || group.id }));
        for (const item of group.models || []) {
          const chosen = state.model?.provider === group.id && state.model.model === item.id;
          body.append(line(item.name || item.id, chosen ? 'check' : 'microchip', () => {
            chooseModel({ provider: group.id, model: item.id, label: item.name || item.id });
          }));
        }
      }
    }
    return body;
  }
  function chooseModel(value) {
    state.model = value;
    updateComposer();
    close();
  }
  function newChat() {
    if (state.lastProps.pending) return;
    close();
    handlers.onNew();
    picker.reset();
    state.model = null;
    updateComposer();
    field.focus();
  }
  function updateComposer() {
    const { pending, job, snapshot, capabilities, targetMatches, connection } = state.lastProps;
    const running = isRunning(job);
    countLabel.textContent = job ? '摘录' : picker.label(snapshot.messageCount);
    context.title = job ? '查看本次对话的上下文说明' : '选择要附带的聊天记录';
    modelLabel.textContent = state.model?.label || '会话默认';
    model.title = modelLabel.textContent;
    permissionLabel.textContent = state.permission === 'read-only' ? '只读' : '可改稿';
    permission.title = permissionLabel.textContent;
    permission.setAttribute('aria-label', '本轮权限 · ' + permissionLabel.textContent);
    permission.classList.toggle('stca-readonly', state.permission === 'read-only');
    const blocked = !targetMatches || !snapshot.hasCharacter || capabilities.readOnlyMode;
    field.disabled = blocked;
    field.readOnly = !!submitting;
    field.placeholder = !targetMatches ? '请切回任务对应的聊天，或新建对话'
      : !snapshot.hasCharacter ? '请先选择一张角色卡'
      : job ? '继续描述你想改的地方…' : '你希望怎么调整这张卡？';
    send.disabled = pending || submitting || (running ? job.status === 'cancelling'
      : blocked || !field.value.trim() || connection.status === 'checking');
    history.disabled = newButton.disabled = pending || !!submitting;
    send.title = running ? '中止本轮' : '发送';
    send.setAttribute('aria-label', send.title);
    send.classList.toggle('stca-stop', running);
    send.firstChild.className = 'fa-solid fa-' + (running ? 'stop' : 'arrow-up');
  }
  function inputChanged() {
    storage.set(draftKey, field.value);
    fitInput(field);
    updateComposer();
  }
  function requestSend() {
    const props = state.lastProps;
    if (send.disabled || submitting || isRunning(props.job)) return;
    if (!props.connection.health) { open('connection'); return; }
    if (!props.job?.requestId) open('confirm');
    else void submit();
  }
  async function submit(preview) {
    const { key, job } = state.lastProps;
    const message = field.value.trim();
    if (submitting || !message) return;
    const choice = state.model;
    const attempt = {};
    submitting = attempt;
    close();
    notice.hidden = true;
    updateComposer();
    transcript.follow();
    const result = await runBusy(() => handlers.onSubmit({
      message, preview, expectedKey: key, jobId: job?.jobId, permissionPreset: state.permission,
      model: choice && { provider: choice.provider, model: choice.model },
    }));
    if (destroy || submitting !== attempt) return;
    submitting = null;
    if (result) {
      if (state.lastProps.key === key && state.lastProps.job?.jobId === result.jobId) {
        field.value = '';
        inputChanged();
        if (!matchMedia('(pointer: coarse)').matches && !drawer) field.focus();
      }
    }
    updateComposer();
  }
  async function connect(cfg) {
    const health = await runBusy(() => handlers.onConnect(cfg));
    if (destroy) return;
    if (cfg && health && drawer === 'connection') {
      close();
      setNotice('ok', '桥接已连接 · ' + (health.dsh?.ready ? 'DSH 就绪' : '等待 DSH'));
    } else if (drawer === 'model') rerender();
  }
  function render(props) {
    const prev = state.lastProps;
    state.lastProps = props;
    const changed = prev?.key !== props.key;
    const switched = changed || prev?.job?.jobId !== props.job?.jobId;
    if (switched) {
      if (changed) submitting = null;
      if (drawer && !(drawer === 'connection' && changed)) close();
      notice.hidden = true;
      picker.reset();
      Object.assign(state, { repoPath: '', repoEntries: [], repoFile: null, selectedFields: null, newCardName: '',
        savedNewAvatar: null, chatRuleText: null, confirmAction: null, historyJobs: [], historyQuery: '' });
      if (changed || !submitting) state.model = null;
      const selected = storage.get('permission.' + props.key) || props.job?.verifiedPermissionPreset;
      state.permission = selected === 'read-only' ? 'read-only' : 'workspace-write';
      const previousDraft = draftKey;
      draftKey = 'draft.' + JSON.stringify([props.key, props.job?.jobId]);
      if (submitting) {
        storage.set(draftKey, field.value);
        storage.set(previousDraft, '');
      }
      else field.value = storage.get(draftKey);
      fitInput(field);
    }
    if (props.job?.diff !== prev?.job?.diff) {
      state.selectedFields = null;
      state.confirmAction = null;
    }
    name.textContent = props.job?.owner?.cardName || props.snapshot.cardName || '改卡 Agent';
    name.title = name.textContent;
    status.dataset.status = props.connection.status;
    statusLabel.textContent = statuses[props.connection.status];
    status.title = statusLabel.textContent + ' · 连接设置';
    status.setAttribute('aria-label', status.title);
    transcript.render(props);
    updateComposer();
    if (drawer === 'diff' && (prev?.job?.diff !== props.job?.diff || prev?.canUndoOriginalCard !== props.canUndoOriginalCard)) rerender();
    if (drawer === 'rules' && prev?.snapshot.ruleRevision !== props.snapshot.ruleRevision) rerender();
    if (drawer === 'model' && prev?.models !== props.models) rerender();
    if (drawer === 'workspace' && prev?.workspace !== props.workspace) rerender();
  }
  const isOpen = () => !root.classList.contains('stca-hidden');
  return {
    render, isOpen, restore: () => runBusy(handlers.onRestore),
    handleBack() {
      if (!isOpen()) return false;
      if (drawer) { close(); return true; }
      hide();
      return true;
    },
    toggleOpen() {
      if (isOpen()) { hide(); return; }
      root.classList.remove('stca-hidden');
      fitInput(field);
      void connect();
    },
    destroy() {
      destroy = true;
      clearTimeout(toastTimer);
      transcript.destroy();
      root.remove();
    },
  };
}
