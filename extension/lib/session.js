// Only keep local UI state in this tab. Never put prompts, credentials or job IDs
// in ST's chat metadata (which is copied when the player forks a chat).
export function createTabStorage() {
  const memory = new Map();
  return {
    get(key) {
      if (memory.has(key)) return memory.get(key);
      try { return globalThis.sessionStorage?.getItem('stca.' + key) || ''; }
      catch { return ''; }
    },
    set(key, value) {
      memory.set(key, value || '');
      try {
        if (value) globalThis.sessionStorage?.setItem('stca.' + key, value);
        else globalThis.sessionStorage?.removeItem('stca.' + key);
      } catch { /* Private browsing or quota exceeded: keep the in-memory copy. */ }
    },
  };
}

export function conversationKey(bridgeUrl, snapshot) {
  return JSON.stringify([bridgeUrl, snapshot.userScope, snapshot.avatar, snapshot.chatId || 'default']);
}

export function matchesTarget(job, snapshot) {
  return !!snapshot.hasCharacter && job?.owner?.avatar === snapshot.avatar
    && job.owner.chatId === (snapshot.chatId || 'default');
}

export const isRunning = job => job?.status === 'running' || job?.status === 'cancelling';

// Every asynchronous operation belongs to one ST conversation and one job.
// A late wait/get response must not replace the newly selected conversation.
export function createSession({ api, storage, getKey, getSnapshot, onChange }) {
  let key, job = null, revision = 0, waiting = false, pending = false, waitError = '';
  function reset(next = null) {
    revision++;
    job = next;
    pending = waiting = false;
    waitError = '';
  }
  function sync() {
    const current = getKey();
    if (current !== key) {
      key = current;
      reset();
    }
  }
  const valid = id => id === revision && key === getKey();
  const remember = id => storage.set('job.' + key, id);
  function check(id) {
    if (!valid(id)) throw new Error('当前聊天已切换，请在原聊天里继续');
  }
  async function poll() {
    if (!isRunning(job) || waiting) return;
    const id = revision;
    waiting = true;
    waitError = '';
    onChange();
    try {
      while (valid(id) && isRunning(job)) {
        const result = await api.chatWait(job.jobId, { afterSeq: job.cursor ?? 0, timeoutMs: 15000 });
        if (!valid(id)) return;
        if (result.reason === 'idle' || result.reason === 'input-required') {
          const latest = await api.getJob(job.jobId);
          if (valid(id)) job = latest;
          break;
        }
        // Append only new events. Reconcile with the persisted transcript at turn end.
        const updates = (result.events ?? []).filter(e => e.seq == null || e.seq > (job.cursor ?? 0));
        job = { ...job, cursor: result.cursor ?? job.cursor, events: [...(job.events || []), ...updates] };
        if (updates.length) onChange();
      }
    } catch (error) {
      if (valid(id)) waitError = error.message;
    } finally {
      if (valid(id)) { waiting = false; onChange(); }
    }
  }
  async function load(jobId, restoring = false) {
    sync();
    if (pending || !jobId) return;
    const id = ++revision;
    pending = true;
    onChange();
    try {
      const next = await api.getJob(jobId);
      if (!valid(id)) return;
      if (matchesTarget(next, getSnapshot())) remember(jobId);
      else if (restoring) { remember(''); return; }
      job = next;
      waitError = '';
      return next;
    } catch (error) {
      if (!valid(id)) return;
      if (restoring && error.status === 404) { remember(''); return; }
      throw error;
    } finally {
      if (valid(id)) {
        pending = waiting = false;
        onChange();
        if (isRunning(job)) void poll();
      }
    }
  }
  async function submit({ message, permissionPreset, model, preview, expectedKey, jobId, create }) {
    sync();
    if (key !== expectedKey || job?.jobId !== jobId || (job && !matchesTarget(job, getSnapshot()))) {
      throw new Error('聊天或任务已切换，请重新确认');
    }
    if (pending || isRunning(job)) throw new Error('请等待本轮结束');
    if (!message.trim()) throw new Error('请输入消息');
    if (!job?.requestId && !preview) throw new Error('请先确认本次附带的内容');
    const id = revision;
    pending = true;
    waitError = '';
    onChange();
    try {
      if (!job) {
        const created = await create(preview, () => check(id));
        check(id);
        job = created;
        remember(job.jobId);
      }
      const accepted = await api.chatSend(job.jobId, { message, permissionPreset, ...(model && { model }) });
      if (!valid(id)) return null;
      job = { ...job, ...accepted, status: 'running', events: [...(job.events || []),
        { type: 'user/message', role: 'user', text: message, requestId: accepted.requestId }] };
      return job;
    } finally {
      if (valid(id)) {
        pending = false;
        onChange();
        if (isRunning(job)) void poll();
      }
    }
  }
  return {
    get job() { return job; },
    get state() { return { key, job, pending, waiting, waitError }; },
    sync, load, submit, poll, reset,
    async restore() {
      sync();
      if (!job && !pending) await load(storage.get('job.' + key), true);
      else if (isRunning(job) && !waiting) void poll();
    },
    clear() {
      sync();
      if (pending) return;
      remember('');
      reset();
      onChange();
    },
    async refreshDiff() {
      const id = revision;
      const diff = await api.refreshDiff(job.jobId);
      check(id);
      job = { ...job, diff };
      onChange();
      return diff;
    },
    async cancel() {
      if (!isRunning(job)) return;
      const id = revision;
      await api.chatCancel(job.jobId);
      if (valid(id) && isRunning(job)) {
        job = { ...job, status: 'cancelling' };
        onChange();
        if (!waiting) void poll();
      }
    },
  };
}
