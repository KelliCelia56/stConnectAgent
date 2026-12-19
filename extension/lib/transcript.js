import { el, icon, button, iconButton } from './dom.js';
import { isRunning } from './session.js';

// Render a small Markdown subset entirely with DOM nodes. Never evaluate ST
// macros, embed remote images or pass model output to an HTML parser.
function inline(node, text) {
  const spans = /(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g;
  let start = 0;
  for (const match of text.matchAll(spans)) {
    const token = match[0];
    node.append(text.slice(start, match.index));
    if (token.startsWith('[')) {
      const pos = token.indexOf('](');
      node.append(el('a', { href: token.slice(pos + 2, -1), text: token.slice(1, pos),
        target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer' }));
    } else {
      const tag = token.startsWith('**') ? 'strong' : token.startsWith('~~') ? 'del'
        : token.startsWith('*') ? 'em' : 'code';
      const n = tag === 'strong' || tag === 'del' ? 2 : 1;
      node.append(el(tag, { text: token.slice(n, -n) }));
    }
    start = match.index + token.length;
  }
  node.append(text.slice(start));
  return node;
}

export function renderMarkdown(source, copy) {
  const body = el('div', { class: 'stca-markdown' });
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  let block = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^ {0,3}\x60{3}([^\x60]*)$/.exec(line);
    if (fence) {
      const code = [];
      while (++i < lines.length && !/^ {0,3}\x60{3,}\s*$/.test(lines[i])) code.push(lines[i]);
      const raw = code.join('\n');
      body.append(el('div', { class: 'stca-code' }, [
        el('div', {}, [el('span', { text: fence[1].trim() || '代码' }),
          iconButton('复制代码', 'copy', () => copy(raw))]),
        el('pre', {}, [el('code', { text: raw })]),
      ]));
      block = null;
      continue;
    }
    if (!line.trim()) { block = null; continue; }
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    if (heading) {
      body.append(inline(el('h' + Math.min(6, heading[1].length + 2)), heading[2]));
      block = null;
      continue;
    }
    const item = /^\s*([-+*]|\d+\.)\s+(.+)/.exec(line);
    const tag = item ? (item[1].endsWith('.') ? 'ol' : 'ul') : /^>\s?/.test(line) ? 'blockquote' : 'p';
    if (block?.localName !== tag) {
      block = el(tag);
      body.append(block);
    }
    if (item) block.append(inline(el('li'), item[2]));
    else {
      if (block.childNodes.length) block.append(el('br'));
      inline(block, tag === 'blockquote' ? line.replace(/^>\s?/, '') : line);
    }
  }
  return body;
}

// Older bridges stored replies newest-first. User messages have no DSH
// sequence number and must stay between their respective turns.
function* byTurn(events) {
  let turn = [];
  for (const event of events) {
    if (event.role === 'user') {
      yield* turn.sort((a, b) => a.seq - b.seq);
      turn = [];
      yield event;
    } else turn.push(event);
  }
  yield* turn.sort((a, b) => a.seq - b.seq);
}

export function rowsForEvents(events) {
  const rows = [];
  for (const event of byTurn(events)) {
    if (event.role === 'user' || event.role === 'assistant') {
      if (event.text) rows.push({ role: event.role, text: event.text });
    } else if (event.type === 'tool/start') {
      const name = event.name || '工具调用';
      const last = rows.at(-1);
      if (last?.role === 'tools') last.text += '\n' + name;
      else rows.push({ role: 'tools', text: name });
    } else if (event.type === 'turn/end' && ['failed', 'aborted', 'error'].includes(event.kind)) {
      rows.push({ role: 'meta', text: event.kind === 'aborted' ? '已停止生成' : '本轮执行失败，请检查 DSH' });
    }
  }
  return rows;
}

export function createTranscript({ copy, open, choosePrompt, retry }) {
  const list = el('div', { class: 'stca-messages', role: 'log', 'aria-live': 'polite', 'aria-label': '改卡对话' });
  const empty = el('div', { class: 'stca-empty' });
  const result = el('div', { class: 'stca-result' });
  const log = el('div', { class: 'stca-transcript' }, [empty, list, result]);
  const jump = iconButton('回到最新消息', 'arrow-down', () => follow(), 'stca-jump');
  const root = el('div', { class: 'stca-thread' }, [log, jump]);
  let rows = [], followEnd = true, viewKey, resultKey, emptyKey;
  function follow() {
    followEnd = true;
    log.scrollTop = log.scrollHeight;
    jump.hidden = true;
  }
  jump.hidden = true;
  log.addEventListener('scroll', () => {
    if (!log.clientHeight) return;
    followEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    jump.hidden = followEnd;
  });
  const observer = new ResizeObserver(() => {
    if (followEnd && log.clientHeight) follow();
  });
  observer.observe(log);
  observer.observe(list);

  function messageNode({ role, text }) {
    if (role === 'meta') return el('p', { class: 'stca-meta', text });
    if (role === 'tools') {
      const names = text.split('\n');
      return el('details', { class: 'stca-trace' }, [
        el('summary', { text: '调用工具 · ' + names.length + ' 次' }),
        ...names.map(name => el('div', { text: name })),
      ]);
    }
    const user = role === 'user';
    const copyButton = iconButton('复制消息', 'copy', () => copy(text), 'stca-copy');
    return el('article', { class: 'stca-msg stca-msg-' + role, 'aria-label': user ? '你' : '改卡 Agent' },
      user ? [copyButton, el('div', { class: 'stca-bubble', text })] : [
        el('div', { class: 'stca-byline' }, [icon('book-open'), el('strong', { text: '改卡 Agent' }), copyButton]),
        renderMarkdown(text, copy),
      ]);
  }

  function render(props) {
    const { key, job, snapshot, pending, waitError, connection, targetMatches } = props;
    const nextKey = JSON.stringify([key, job?.jobId]);
    if (viewKey !== nextKey) {
      viewKey = nextKey;
      list.replaceChildren();
      rows = [];
      resultKey = emptyKey = null;
      followEnd = true;
    }
    const next = rowsForEvents(job?.events || []);
    let index = 0;
    while (index < rows.length && rows[index]?.role === next[index]?.role && rows[index].text === next[index].text) index++;
    while (list.childElementCount > index) list.lastElementChild.remove();
    for (let i = index; i < next.length; i++) list.append(messageNode(next[i]));
    rows = next;
    empty.hidden = !!rows.length || pending || isRunning(job);
    const hint = !snapshot.hasCharacter ? '请先在酒馆选择一张角色卡'
      : !connection.health && connection.status !== 'checking' ? '先连接你的改卡 Agent'
      : '想调整这张卡的哪段设定？';
    if (!empty.hidden && emptyKey !== hint) {
      emptyKey = hint;
      empty.replaceChildren(icon('book-open'), el('strong', { text: hint }));
      if (snapshot.hasCharacter && !connection.health && connection.status !== 'checking') {
        empty.append(button('连接设置', () => open('connection'), { glyph: 'plug' }));
      } else if (snapshot.hasCharacter) {
        for (const [label, seed] of [
          ['检查设定矛盾', '帮我找出角色设定和最近剧情里互相矛盾的地方，先给出建议。'],
          ['调整说话风格', '保留人物经历和故事背景，调整角色的说话风格。'],
        ]) empty.append(button(label, () => choosePrompt(seed), { glyph: 'arrow-up-right-from-square', className: 'stca-starter' }));
      }
    }
    const diff = job?.diff;
    const count = diff?.fieldDiffs?.length || 0;
    const blocked = diff?.blockedChanges?.length || diff?.validation?.errors?.length;
    const signature = JSON.stringify([pending, job?.status, count, blocked, diff?.canApply, job?.chatRuleSuggestion?.text,
      waitError, targetMatches]);
    if (signature !== resultKey) {
      resultKey = signature;
      result.replaceChildren();
      const status = text => result.append(el('div', { class: 'stca-meta', text, role: 'status' }));
      if (waitError) {
        status(waitError);
        result.append(button('继续接收回复', retry, { glyph: 'rotate-right' }));
      } else if (pending) status('正在准备对话…');
      else if (isRunning(job)) status(job.status === 'cancelling' ? '正在停止…' : 'Agent 正在处理…');
      else if (job?.status === 'input-required') status('Agent 正在等待输入或授权，请在 DSH 中检查。');
      else if (job?.status === 'error' && rows.at(-1)?.role !== 'meta') status('本轮未完成，请在 DSH 中查看详情。');
      if (!pending && !isRunning(job)) {
        if (count || blocked) {
          result.append(el('button', { class: 'stca-change', type: 'button', onClick: () => open('diff') }, [
            icon('file-lines'), el('strong', { text: count ? '查看 ' + count + ' 处改动' : '查看校验结果' }),
            el('span', { text: diff.canApply ? '审阅草稿' : '需检查' }), icon('chevron-right'),
          ]));
        }
        if (job?.chatRuleSuggestion && targetMatches) {
          result.append(button('查看「仅此聊天」建议', () => open('rules'), { glyph: 'comment-dots' }));
        }
      }
    }
    if (followEnd) follow();
  }
  return { root, render, follow, destroy: () => observer.disconnect() };
}
