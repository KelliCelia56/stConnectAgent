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
      const [data, setData] = useState(null);
      const [fetchError, setFetchError] = useState('');
      const [loading, setLoading] = useState(true);
      const [revealed, setRevealed] = useState(false);
      const [copiedField, setCopiedField] = useState('');
      const [fallback, setFallback] = useState(null);
      const copyTimerRef = useRef(null);
      const retryTimerRef = useRef(null);
      const abortRef = useRef(null);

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
          }
        } catch (err) {
          if (ac.signal.aborted) return;
          setFetchError(err?.message || (zh ? '无法连接到宿主服务' : 'Unable to reach host service'));
        } finally {
          if (!ac.signal.aborted) setLoading(false);
        }
      }, [zh]);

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

          h('div', { style: styles.card },
            h('div', { style: styles.cardLabel }, zh ? '分开复制（兼容旧版酒馆插件）' : 'Copy separately for older extensions'),
            h('div', { style: styles.valueBox, 'data-testid': 'stca-token-display' },
              token
                ? (revealed ? token : '••••••••••••••••••••••••••••••')
                : (zh ? '暂无可用凭据' : 'Not available yet')),
            h('div', { style: styles.row },
              h('button', {
                type: 'button',
                style: styles.btn,
                disabled: !token,
                onClick: () => { void handleCopy('token', token); }
              }, copiedField === 'token' ? (zh ? '已复制' : 'Copied') : (zh ? '复制配对凭据' : 'Copy Pair Token')),
              h('button', {
                type: 'button',
                style: styles.btn,
                disabled: !token,
                onClick: () => setRevealed(v => !v)
              }, revealed ? (zh ? '隐藏' : 'Hide') : (zh ? '显示' : 'Show'))
            ),
            fallback?.field === 'token' ? h('div', null,
              h('div', { style: styles.muted }, zh ? '自动复制受限，请全选下方文本框手动复制：' : 'Clipboard unavailable. Select and copy manually:'),
              h('input', {
                type: 'text',
                readOnly: true,
                value: fallback.text,
                style: styles.fallbackInput,
                onClick: e => e.target.select()
              })
            ) : null,
            h('div', { style: styles.row },
              h('button', {
                type: 'button',
                style: styles.btn,
                disabled: !data?.endpoint,
                onClick: () => { void handleCopy('endpoint', endpoint); }
              }, copiedField === 'endpoint' ? (zh ? '已复制' : 'Copied') : (zh ? '复制地址' : 'Copy URL'))
            ),
            fallback?.field === 'endpoint' ? h('div', null,
              h('div', { style: styles.muted }, zh ? '自动复制受限，请全选下方文本框手动复制：' : 'Clipboard unavailable. Select and copy manually:'),
              h('input', {
                type: 'text',
                readOnly: true,
                value: fallback.text,
                style: styles.fallbackInput,
                onClick: e => e.target.select()
              })
            ) : null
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
