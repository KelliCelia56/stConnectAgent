import { el, button, iconButton } from './dom.js';

// Confirmation and submission use the same projected messages. Edits to the
// chat while the sheet is open must never silently change the outgoing sample.
export function createContextPicker(collect) {
  let mode = 'recent', count = 20, start = 0, end = 50;
  let excluded = new Set(), sample = null;
  function reset() {
    mode = 'recent';
    count = 20;
    start = 0;
    end = 50;
    excluded = new Set();
    sample = null;
  }
  function capture() {
    sample = collect({ mode, count, rangeStart: start, rangeEnd: end, excludedIds: [...excluded] });
  }
  function label() {
    if (sample) return sample.messages.length ? sample.messages.length + ' 条' : '不附聊天';
    return mode === 'range' ? '指定楼层' : mode === 'recent' ? count + ' 条' : '不附聊天';
  }

  function render({ props, confirm, message, submit, close, onChange, onError, newChat }) {
    const { job, snapshot } = props;
    const body = el('div', { class: 'stca-tab-body' });
    if (job) {
      body.append(el('p', { text: '本次对话沿用建任务时的角色卡和摘录，追问不会重复附带聊天。' }));
      if (!confirm) {
        body.append(button('新建对话并重新选择', newChat, { glyph: 'square-pen', disabled: props.pending }));
        return body;
      }
    }
    if (confirm) body.append(
      el('strong', { text: '角色卡 · ' + snapshot.cardName }),
      el('div', { class: 'stca-quote', text: message }),
      el('div', { class: 'stca-banner stca-banner-info', text: 'DSH 使用的远程模型可能收到这张角色卡、世界书名称和所选聊天内容。请检查后再发送。' }),
    );
    const controls = el('div', { class: 'stca-row-actions' });
    const preview = el('div', { class: 'stca-excerpts' });
    const confirmButton = button(confirm ? '确认并发送' : '使用所选内容', () => {
      if (confirm) submit(job ? { messages: [] } : sample);
      else close();
    }, { className: 'stca-btn stca-btn-primary', glyph: confirm ? 'arrow-up' : 'check' });
    const renderSample = () => {
      confirmButton.disabled = !sample;
      onChange();
      preview.replaceChildren();
      if (!sample) return;
      preview.append(el('strong', { text: sample.messages.length ? '将附带 ' + sample.messages.length + ' 条消息' : '不附带聊天记录' }));
      for (const msg of sample.messages) {
        const remove = iconButton('移除第 ' + msg.message_id + ' 楼', 'xmark', () => {
          excluded.add(msg.message_id);
          sample.messages = sample.messages.filter(m => m !== msg);
          renderSample();
        });
        preview.append(el('div', { class: 'stca-excerpt' }, [
          el('div', { class: 'stca-row-actions' }, [el('strong', { text: '#' + msg.message_id + ' · ' + msg.name }), remove]),
          el('div', { text: msg.message }),
        ]));
      }
    };
    function refresh() {
      sample = null;
      try {
        if (mode === 'range' && start > end) throw new Error('起始楼层不能大于结束楼层');
        capture();
      } catch (error) { onError(error.message); }
      renderSample();
    }
    const numeric = (name, value, min, max, change) => el('input', {
      type: 'number', class: 'stca-input stca-input-num', 'aria-label': name, value, min, max,
      onInput: e => {
        const input = e.target;
        if (!input.value || !input.validity.valid) {
          sample = null;
          renderSample();
          return;
        }
        change(input.valueAsNumber);
        refresh();
      },
    });
    function renderControls() {
      const select = el('select', { class: 'stca-select', 'aria-label': '附带范围', onChange: e => {
        mode = e.target.value;
        excluded.clear();
        renderControls();
        refresh();
      } }, [
        el('option', { value: 'recent', text: '最近消息' }),
        el('option', { value: 'range', text: '指定楼层' }),
        el('option', { value: 'none', text: '不附聊天' }),
      ]);
      select.value = mode;
      controls.replaceChildren(select);
      if (mode === 'recent') controls.append(numeric('消息条数', count, 1, 200, n => { count = n; }), '条');
      if (mode === 'range') controls.append(numeric('起始楼层', start, 0, 999999, n => { start = n; }),
        '至', numeric('结束楼层', end, 0, 999999, n => { end = n; }));
      controls.append(iconButton('刷新摘录并恢复移除项', 'rotate-right', () => { excluded.clear(); refresh(); }));
    }
    if (!job) {
      renderControls();
      if (sample) renderSample();
      else refresh();
      body.append(controls, preview);
    }
    body.append(el('div', { class: 'stca-sheet-actions' }, [button('返回', close), confirmButton]));
    return body;
  }
  return { reset, label, render };
}
