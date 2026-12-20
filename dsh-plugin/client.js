window.__ModuleLoader__.load({
  id: 'dsh-st-connect-agent',
  factory(require) {
    const React = require('react');
    const { createElement: h, useCallback, useEffect, useRef, useState } = React;

    function isZh(ctx) {
      let lang = '';
      try {
        const locale = typeof ctx?.get === 'function' ? ctx.get('locale') : ctx?.locale;
        if (typeof locale?.language === 'string') lang = locale.language;
        else if (typeof locale?.current?.getSnapshot === 'function') lang = String(locale.current.getSnapshot() || '');
      } catch {}
      if (!lang && typeof globalThis.navigator?.language === 'string') {
        lang = globalThis.navigator.language;
      }
      return lang.toLowerCase().startsWith('zh');
    }

    async function copyText(text) {
      if (typeof text !== 'string' || !text.length) return false;
      try {
        if (typeof globalThis.navigator?.clipboard?.writeText === 'function') {
          await globalThis.navigator.clipboard.writeText(text);
          return true;
        }
      } catch {}
      const doc = globalThis.document;
      if (!doc?.createElement || !doc?.body || typeof doc.execCommand !== 'function') return false;
      const active = doc.activeElement;
      const area = doc.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      area.style.opacity = '0';
      doc.body.appendChild(area);
      try {
        area.select();
        area.setSelectionRange?.(0, text.length);
        return Boolean(doc.execCommand('copy'));
      } catch {
        return false;
      } finally {
        area.remove();
        if (active && typeof active.focus === 'function') {
          try { active.focus({ preventScroll: true }); } catch {}
        }
      }
    }

    function PanelIcon(props) {
      const size = props?.size || 16;
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: '1.75',
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true'
      },
      h('circle', { cx: '7.5', cy: '15.5', r: '4.5' }),
      h('path', { d: 'm21 2-9.6 9.6' }),
      h('path', { d: 'm15.5 7.5 3 3L22 7l-3-3' }));
    }

    const styles = {
      root: {
        height: '100%',
        overflowY: 'auto',
        boxSizing: 'border-box',
        padding: 'clamp(20px, 4vw, 36px)',
        background: 'var(--dsw-alias-bg-base, transparent)',
        color: 'var(--dsw-alias-label-primary, inherit)'
      },
      container: {
        maxWidth: '640px',
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '16px'
      },
      header: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '12px',
        flexWrap: 'wrap'
      },
      title: {
        margin: 0,
        fontSize: '20px',
        fontWeight: 600,
        lineHeight: 1.3
      },
      subtitle: {
        margin: '4px 0 0',
        fontSize: '13px',
        color: 'var(--dsw-alias-label-secondary, rgba(128,128,128,0.9))'
      },
      headerRight: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px'
      },
      badge: {
        padding: '3px 10px',
        borderRadius: '999px',
        fontSize: '12px',
        fontWeight: 500,
        border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.28))',
        background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.12))'
      },
      card: {
        padding: '16px',
        borderRadius: '12px',
        border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.24))',
        background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.06))',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px'
      },
      cardLabel: {
        fontSize: '13px',
        fontWeight: 600,
        color: 'var(--dsw-alias-label-primary, inherit)'
      },
      valueBox: {
        padding: '10px 12px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.24))',
        background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.1))',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '13px',
        lineHeight: 1.5,
        overflowWrap: 'anywhere',
        wordBreak: 'break-all'
      },
      row: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap'
      },
      btnPrimary: {
        padding: '7px 14px',
        borderRadius: '8px',
        border: 'none',
        cursor: 'pointer',
        fontSize: '13px',
        fontWeight: 500,
        background: 'var(--dsw-alias-button-primary-fill, #2563eb)',
        color: 'var(--dsw-alias-label-primary-foreground, #ffffff)'
      },
      btn: {
        padding: '7px 12px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.3))',
        cursor: 'pointer',
        fontSize: '13px',
        fontWeight: 500,
        background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.1))',
        color: 'var(--dsw-alias-label-primary, inherit)'
      },
      muted: {
        fontSize: '12px',
        color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.85))',
        overflowWrap: 'anywhere'
      },
      fallbackInput: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '8px 10px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.3))',
        background: 'var(--dsw-alias-bg-base, transparent)',
        color: 'var(--dsw-alias-label-primary, inherit)',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '16px'
      },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '8px 10px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.3))',
        background: 'var(--dsw-alias-bg-base, transparent)',
        color: 'var(--dsw-alias-label-primary, inherit)',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '14px'
      },
      wsItem: {
        width: '100%',
        textAlign: 'left',
        padding: '9px 11px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.24))',
        background: 'var(--dsw-alias-bg-base, transparent)',
        color: 'var(--dsw-alias-label-primary, inherit)',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: '2px'
      },
      wsItemActive: {
        borderColor: 'var(--dsw-alias-button-primary-fill, #2563eb)',
        background: 'var(--dsw-alias-bg-layer-2, rgba(37,99,235,0.12))'
      },
      wsTitle: {
        fontSize: '13px',
        fontWeight: 600,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px'
      },
      wsPath: {
        fontSize: '12px',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        color: 'var(--dsw-alias-label-secondary, rgba(128,128,128,0.9))',
        overflowWrap: 'anywhere',
        wordBreak: 'break-all'
      },
      browseBox: {
        padding: '10px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.24))',
        background: 'var(--dsw-alias-bg-base, transparent)',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px'
      },
      browseList: {
        maxHeight: '220px',
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '4px'
      },
      errorBox: {
        padding: '10px 12px',
        overflowWrap: 'anywhere',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-state-error-primary, rgba(220,38,38,0.5))',
        color: 'var(--dsw-alias-state-error-primary, #ef4444)',
        fontSize: '13px'
      }
    };

    function PairingPanel(props) {
      const zh = isZh(props.ctx);
      const hasPreloadPicker = typeof globalThis.__DSH_DIRECTORY_PICKER__?.pick === 'function';
      const [data, setData] = useState(null);
      const [fetchError, setFetchError] = useState('');
      const [loading, setLoading] = useState(true);
      const [copiedField, setCopiedField] = useState('');
      const [fallback, setFallback] = useState(null);
      const [wsData, setWsData] = useState(null);
      const [wsInput, setWsInput] = useState('');
      const [wsBusy, setWsBusy] = useState(false);
      const [wsError, setWsError] = useState('');
      const [wsNotice, setWsNotice] = useState('');
      const [browseOpen, setBrowseOpen] = useState(false);
      const [browseListing, setBrowseListing] = useState(null);
      const [mkdirName, setMkdirName] = useState('');
      const copyTimerRef = useRef(null);
      const retryTimerRef = useRef(null);
      const abortRef = useRef(null);

      const loadWorkspace = useCallback(async (signal) => {
        try {
          const res = await fetch('/api/st-connect-agent/workspace', {
            credentials: 'same-origin',
            cache: 'no-store',
            signal
          });
          const json = await res.json();
          if (signal?.aborted) return;
          if (!res.ok || !json?.ok) {
            if (json?.status === 'starting') return;
            setWsError(json?.error || (zh ? `读取改卡仓库失败（HTTP ${res.status}）` : `Failed to load workspace (HTTP ${res.status})`));
            return;
          }
          setWsData(json);
          setWsInput(json?.current?.path || '');
          setWsError('');
        } catch (err) {
          if (signal?.aborted) return;
          setWsError(err?.message || (zh ? '无法读取改卡仓库设置' : 'Unable to load workspace settings'));
        }
      }, [zh]);

      const loadPairing = useCallback(async () => {
        abortRef.current?.abort();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        const ac = new AbortController();
        abortRef.current = ac;
        setLoading(true);
        try {
          const res = await fetch('/api/st-connect-agent/pairing', {
            credentials: 'same-origin',
            cache: 'no-store',
            signal: ac.signal
          });
          if (!res.ok) {
            setFetchError(
              res.status === 401 || res.status === 403
                ? (zh ? `无权读取配对信息（HTTP ${res.status}）` : `Unauthorized to read pairing info (HTTP ${res.status})`)
                : (zh ? `读取配对信息失败（HTTP ${res.status}）` : `Failed to load pairing info (HTTP ${res.status})`)
            );
            setData(null);
            return;
          }
          const json = await res.json();
          if (ac.signal.aborted) return;
          setData(json);
          setFetchError('');
          if (json?.status === 'starting') {
            retryTimerRef.current = setTimeout(() => { void loadPairing(); }, 800);
          } else if (json?.status === 'ready') {
            void loadWorkspace(ac.signal);
          }
        } catch (err) {
          if (ac.signal.aborted) return;
          setFetchError(err?.message || (zh ? '无法连接到宿主服务' : 'Unable to reach host service'));
        } finally {
          if (!ac.signal.aborted) setLoading(false);
        }
      }, [zh, loadWorkspace]);

      const saveWorkspace = useCallback(async (body) => {
        setWsBusy(true);
        setWsError('');
        setWsNotice('');
        try {
          const res = await fetch('/api/st-connect-agent/workspace', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
          });
          const json = await res.json();
          if (!res.ok || !json?.ok) {
            setWsError(json?.error || (zh ? `更新改卡仓库失败（HTTP ${res.status}）` : `Failed to update workspace (HTTP ${res.status})`));
            return false;
          }
          setWsData(json);
          setWsInput(json?.current?.path || '');
          setData(prev => prev ? {
            ...prev,
            storage: { mode: json.current.storageMode, jobsRoot: json.current.path }
          } : prev);
          setWsNotice(body?.reset
            ? (zh ? '已恢复默认改卡仓库目录。' : 'Reset to the default card workspace.')
            : (zh ? '已更新改卡仓库并同步为 DSH 工作区。' : 'Card workspace updated and synced with DSH.'));
          return true;
        } catch (err) {
          setWsError(err?.message || (zh ? '保存改卡仓库失败' : 'Failed to save workspace'));
          return false;
        } finally {
          setWsBusy(false);
        }
      }, [zh]);

      const pickNativeFolder = useCallback(async () => {
        setWsBusy(true);
        setWsError('');
        setWsNotice('');
        try {
          if (typeof globalThis.__DSH_DIRECTORY_PICKER__?.pick === 'function') {
            const picked = await globalThis.__DSH_DIRECTORY_PICKER__.pick();
            if (typeof picked === 'string' && picked) await saveWorkspace({ path: picked });
            return;
          }
          const res = await fetch('/api/st-connect-agent/directory', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'pick' })
          });
          const json = await res.json();
          if (!res.ok || !json?.ok) {
            setWsError(json?.error || (zh ? '打开系统文件夹选择器失败' : 'Failed to open folder picker'));
            return;
          }
          if (json.path) await saveWorkspace({ path: json.path });
        } catch (err) {
          setWsError(err?.message || (zh ? '打开系统文件夹选择器失败' : 'Failed to open folder picker'));
        } finally {
          setWsBusy(false);
        }
      }, [zh, saveWorkspace]);

      const browseDirectory = useCallback(async (dirPath) => {
        setWsBusy(true);
        setWsError('');
        try {
          const res = await fetch('/api/st-connect-agent/directory', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'list', ...(dirPath ? { path: dirPath } : {}) })
          });
          const json = await res.json();
          if (!res.ok || !json?.ok) {
            setWsError(json?.error || (zh ? '读取目录列表失败' : 'Failed to list directory'));
            return;
          }
          setBrowseListing(json.listing);
          setBrowseOpen(true);
        } catch (err) {
          setWsError(err?.message || (zh ? '读取目录列表失败' : 'Failed to list directory'));
        } finally {
          setWsBusy(false);
        }
      }, [zh]);

      const createFolder = useCallback(async () => {
        const name = mkdirName.trim();
        if (!name || !browseListing?.path) return;
        setWsBusy(true);
        setWsError('');
        try {
          const res = await fetch('/api/st-connect-agent/directory', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'mkdir', path: browseListing.path, name })
          });
          const json = await res.json();
          if (!res.ok || !json?.ok) {
            setWsError(json?.error || (zh ? '新建文件夹失败' : 'Failed to create folder'));
            return;
          }
          setMkdirName('');
          await browseDirectory(json.path || browseListing.path);
        } catch (err) {
          setWsError(err?.message || (zh ? '新建文件夹失败' : 'Failed to create folder'));
        } finally {
          setWsBusy(false);
        }
      }, [zh, mkdirName, browseListing, browseDirectory]);

      useEffect(() => {
        void loadPairing();
        return () => {
          abortRef.current?.abort();
          if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        };
      }, [loadPairing]);

      const handleCopy = useCallback(async (field, text) => {
        if (!text) return;
        const ok = await copyText(text);
        if (ok) {
          setFallback(null);
          setCopiedField(field);
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
          copyTimerRef.current = setTimeout(() => setCopiedField(''), 2000);
        } else {
          setFallback({ field, text });
        }
      }, []);

      const status = data?.status || (loading ? 'starting' : 'error');
      const statusLabels = zh
        ? { ready: '运行中', starting: '启动中…', disabled: '已禁用', error: '启动异常' }
        : { ready: 'Running', starting: 'Starting…', disabled: 'Disabled', error: 'Error' };
      const statusColors = {
        ready: 'var(--dsw-alias-state-success-primary, #16a34a)',
        starting: 'var(--dsw-alias-state-warn-primary, #d97706)',
        disabled: 'var(--dsw-alias-label-tertiary, inherit)',
        error: 'var(--dsw-alias-state-error-primary, #dc2626)'
      };
      const sourceLabels = zh
        ? { generated: '自动生成并持久化', file: '从私有文件读取', env: '来自环境变量 STCA_PAIR_TOKEN', config: '来自插件配置' }
        : { generated: 'Auto-generated', file: 'Loaded from file', env: 'From STCA_PAIR_TOKEN', config: 'From plugin config' };

      const token = data?.pairToken || '';
      const pairing = token && data.endpoint && status === 'ready'
        ? 'STCA1:' + JSON.stringify({ bridgeUrl: data.endpoint, pairToken: token }) : '';
      const endpoint = data?.endpoint || (zh ? '暂不可用' : 'Not available yet');
      const storageLabels = zh
        ? { shared: '共享存储', home: '当前环境的主目录', configured: '指定目录' }
        : { shared: 'Shared storage', home: 'Current home directory', configured: 'Configured location' };
      const startupError = data?.error === 'incompatible-dsh-api'
        ? (zh ? '当前 DSH 缺少会话等待或权限设置接口，请使用 DSH 0.3.0-rc.1 至 0.3.x。'
          : 'This DSH host lacks session or permission APIs. Use DSH 0.3.0-rc.1 through 0.3.x.')
        : data?.error;

      return h('div', { style: styles.root },
        h('div', { style: styles.container },
          h('div', { style: styles.header },
            h('div', null,
              h('h2', { style: styles.title }, zh ? '改卡 Agent · 配对连接' : 'stConnectAgent Pairing'),
              h('p', { style: styles.subtitle },
                zh ? '复制一次，在酒馆「魔法棒 → 改卡 Agent → 连接设置」粘贴并连接。'
                  : 'Copy once, then paste in SillyTavern → Extensions menu → stConnectAgent → Connection.')
            ),
            h('div', { style: styles.headerRight },
              h('span', { style: { ...styles.badge, color: statusColors[status] || 'inherit' } },
                statusLabels[status] || status),
              h('button', {
                type: 'button',
                style: styles.btn,
                onClick: () => { void loadPairing(); }
              }, zh ? '刷新' : 'Refresh')
            )
          ),

          (fetchError || startupError) ? h('div', { style: styles.errorBox }, fetchError || startupError) : null,

          h('div', { style: styles.card },
            h('div', { style: styles.cardLabel }, zh ? '连接 SillyTavern' : 'Connect SillyTavern'),
            h('div', { style: styles.valueBox, 'data-testid': 'stca-endpoint-display' }, endpoint),
            h('button', {
              type: 'button', style: { ...styles.btnPrimary, minHeight: '44px' },
              disabled: !pairing, onClick: () => { void handleCopy('pairing', pairing); }
            }, copiedField === 'pairing' ? (zh ? '已复制地址和凭据' : 'Copied URL and token')
              : (zh ? '复制配对信息' : 'Copy pairing info')),
            fallback?.field === 'pairing' ? h('input', {
              type: 'text', readOnly: true, value: fallback.text,
              'aria-label': zh ? '手动复制配对信息' : 'Copy pairing info manually',
              style: styles.fallbackInput, onClick: e => e.target.select()
            }) : null,
            h('div', { style: styles.muted }, zh ? '包含桥接地址与配对凭据，仅供你自己的酒馆使用。请勿分享或用于 DSH 网页登录。'
              : 'Contains the bridge address and pair token. Keep private and use only in your own SillyTavern.')
          ),

          h('div', { style: styles.card, 'data-testid': 'stca-workspace-card' },
            h('div', { style: styles.row },
              h('div', { style: { ...styles.cardLabel, marginRight: 'auto' } },
                zh ? '改卡仓库（同步为 DSH 工作区）' : 'Card Workspace (Synced with DSH)'),
              wsData?.current ? h('span', {
                style: {
                  ...styles.badge,
                  color: wsData.current.registeredInDsh
                    ? 'var(--dsw-alias-state-success-primary, #16a34a)'
                    : 'var(--dsw-alias-label-secondary, inherit)'
                }
              }, wsData.current.registeredInDsh
                ? (zh ? '已同步为 DSH 工作区' : 'Synced with DSH')
                : (zh ? '创建任务时自动注册为 DSH 工作区' : 'Auto-registers on first job')) : null
            ),
            h('div', { style: styles.valueBox, 'data-testid': 'stca-workspace-path' },
              wsData?.current?.androidLogicalPath || wsData?.current?.displayPath || wsData?.current?.path ||
                data?.storage?.jobsRoot || (zh ? '等待桥接服务就绪…' : 'Waiting for bridge…')),
            h('div', { style: styles.muted },
              zh ? '选择改卡仓库目录后会同步为 DSH 工作区，改卡会话将直接归入该工作区，不会进入「未分组」。切换后已有历史任务仍可正常打开。'
                : 'Selected folder syncs as a DSH workspace so card-editing sessions are grouped inside it instead of Ungrouped. Existing jobs remain accessible.'),
            wsError ? h('div', { style: styles.errorBox }, wsError) : null,
            wsData?.warning ? h('div', { style: styles.errorBox },
              zh ? '上次保存的改卡仓库暂不可用，已回退到默认目录：' + wsData.warning
                : 'Saved workspace unavailable; using default path: ' + wsData.warning) : null,
            wsNotice ? h('div', { style: { ...styles.muted, color: 'var(--dsw-alias-state-success-primary, #16a34a)' } }, wsNotice) : null,
            wsData?.workspaces?.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              h('div', { style: styles.muted }, zh ? '已有 DSH 工作区（点击切换）：' : 'Existing DSH workspaces (click to switch):'),
              ...wsData.workspaces.map(w => h('button', {
                key: w.workspaceId || w.path,
                type: 'button',
                disabled: wsBusy || status !== 'ready',
                style: w.active ? { ...styles.wsItem, ...styles.wsItemActive } : styles.wsItem,
                onClick: () => { void saveWorkspace({ path: w.path }); }
              },
                h('div', { style: styles.wsTitle },
                  h('span', null, w.title || w.path),
                  w.active ? h('span', { style: styles.badge }, zh ? '当前' : 'Active') : null
                ),
                h('div', { style: styles.wsPath }, w.path)
              ))
            ) : null,
            h('div', { style: styles.row },
              (hasPreloadPicker || wsData?.pickerKind === 'native') ? h('button', {
                type: 'button',
                style: styles.btn,
                disabled: wsBusy || status !== 'ready',
                onClick: () => { void pickNativeFolder(); }
              }, zh ? '选择文件夹…' : 'Pick folder…') : null,
              wsData?.pickerKind === 'browse' ? h('button', {
                type: 'button',
                style: styles.btn,
                disabled: wsBusy || status !== 'ready',
                onClick: () => {
                  if (browseOpen) setBrowseOpen(false);
                  else void browseDirectory(wsData?.current?.path || '');
                }
              }, browseOpen ? (zh ? '收起浏览' : 'Close browser') : (zh ? '浏览文件夹…' : 'Browse folder…')) : null,
              h('button', {
                type: 'button',
                style: styles.btn,
                disabled: wsBusy || status !== 'ready' || !wsData || wsData.isDefault,
                onClick: () => { void saveWorkspace({ reset: true }); }
              }, zh ? '恢复默认' : 'Reset to default')
            ),
            browseOpen && browseListing ? h('div', { style: styles.browseBox },
              h('div', { style: styles.row },
                ...(browseListing.crumbs || []).map(c => h('button', {
                  key: c.path,
                  type: 'button',
                  style: { ...styles.btn, padding: '4px 8px', fontSize: '12px' },
                  disabled: wsBusy,
                  onClick: () => { void browseDirectory(c.path); }
                }, c.name || c.path))
              ),
              h('div', { style: styles.browseList },
                ...(browseListing.entries || []).filter(e => e.type !== 'file').map(e => h('button', {
                  key: e.path || e.name,
                  type: 'button',
                  style: styles.wsItem,
                  disabled: wsBusy,
                  onClick: () => { void browseDirectory(e.path); }
                }, e.name))
              ),
              h('div', { style: styles.row },
                h('input', {
                  type: 'text',
                  value: mkdirName,
                  placeholder: zh ? '新建子文件夹名称' : 'New subfolder name',
                  style: { ...styles.input, flex: '1 1 160px' },
                  onChange: e => setMkdirName(e.target.value)
                }),
                h('button', {
                  type: 'button',
                  style: styles.btn,
                  disabled: wsBusy || !mkdirName.trim(),
                  onClick: () => { void createFolder(); }
                }, zh ? '新建文件夹' : 'New folder'),
                h('button', {
                  type: 'button',
                  style: styles.btnPrimary,
                  disabled: wsBusy || !browseListing.path,
                  onClick: () => {
                    void saveWorkspace({ path: browseListing.path }).then(ok => {
                      if (ok) setBrowseOpen(false);
                    });
                  }
                }, zh ? '选择当前目录' : 'Select this folder')
              )
            ) : null,
            h('div', { style: styles.row },
              h('input', {
                type: 'text',
                value: wsInput,
                placeholder: zh ? '输入目录绝对路径（支持 ~/...）' : 'Absolute directory path (supports ~/...)',
                'aria-label': zh ? '改卡仓库路径' : 'Card workspace path',
                style: { ...styles.input, flex: '1 1 240px' },
                onChange: e => setWsInput(e.target.value)
              }),
              h('button', {
                type: 'button',
                style: styles.btnPrimary,
                disabled: wsBusy || status !== 'ready' || !wsInput.trim(),
                onClick: () => { void saveWorkspace({ path: wsInput.trim() }); }
              }, zh ? '应用路径' : 'Apply path')
            )
          ),

          h('details', { style: styles.muted },
            h('summary', { style: { cursor: 'pointer', padding: '8px 0' } },
              zh ? '任务目录与凭据来源' : 'Job storage and token source'),
            data?.storage ? h('div', { 'data-testid': 'stca-storage' },
              storageLabels[data.storage.mode], h('div', null, data.storage.jobsRoot)) : null,
            data?.tokenFile ? h('p', null, (sourceLabels[data.tokenSource] || data.tokenSource || '-') +
              ' · ' + data.tokenFile) : null
          )
        )
      );
    }

    function apply(ctx) {
      ctx.effect(() => {
        const disposeMain = ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: 'st-connect-agent' }, function BoundPanel() {
            return h(PairingPanel, { ctx });
          })
        );
        const disposeSidebar = ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({
            name: 'sidebar.panellist',
            id: 'st-connect-agent',
            order: 50,
            label: () => (isZh(ctx) ? '改卡 Agent' : 'stConnectAgent')
          }, PanelIcon)
        );
        return () => {
          if (typeof disposeSidebar === 'function') disposeSidebar();
          if (typeof disposeMain === 'function') disposeMain();
        };
      });
    }

    const mod = { inject: ['slots'], apply };
    Object.defineProperty(mod, Symbol.toStringTag, { value: 'Module' });
    return mod;
  }
});
