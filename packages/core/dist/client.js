window.__ModuleLoader__.load({
  id: 'dsh-silkline',
  factory(require) {
    const { createElement: h, useCallback, useEffect, useRef, useState } = require('react');

    const NS = 'settings.dshSilkline';
    const STYLE_ID = 'dsh-silkline/settings.css';
    const ZH_DICT = {
      nav: '丝鸢 Silkline',
      heading: '丝鸢 DSH Silkline · 离席审批与轻量控向',
      sub: '免装 App 手机端 PWA、双端并发竞速审批、E2EE v2 与 IM 推送/飞书交互卡片（企微为单向 Webhook 推送）。',
      statusCard: '连接状态、穿透隧道与审批模式',
      publicUrl: '访问地址',
      copy: '复制',
      copied: '已复制',
      tunnelLabel: '穿透模式',
      tunnelLan: '局域网直连 (LAN)',
      tunnelTailscale: 'Tailscale Serve (固定 HTTPS)',
      tunnelCf: 'Cloudflare Tunnel',
      applyTunnel: '应用并重连',
      selfCheck: '连通性自检',
      exportDiag: '导出脱敏诊断包',
      diagCopied: '已导出诊断 JSON',
      modeLabel: '审批模式',
      modeConcurrent: '双端并发竞速（推荐）',
      modeCompanion: '伴随提醒（仅桌面作答）',
      modeTakeover: '离席接管（仅手机/IM 作答）',
      qrCard: '扫码配对新设备',
      qrHint: '生成 60 秒一次性二维码票据，配对时同步下发 AES-256-GCM 会话密钥。',
      genQr: '生成配对二维码',
      level1: 'L1 · 只读观察',
      level2: 'L2 · 插话与续轮',
      level3: 'L3 · 远程高危审批',
      pendingCard: '待确认配对请求',
      noPending: '暂无待确认的配对请求。',
      approveL1: '批准 L1',
      approveL2: '批准 L2',
      approveL3: '批准 L3',
      reject: '拒绝',
      devicesCard: '已配对设备',
      noDevices: '暂无已配对设备。',
      revoke: '吊销',
      revokeAll: '全部吊销',
      revokedBadge: '已吊销',
      onlineBadge: '在线',
      imCard: 'IM 推送、降噪策略与一键测试',
      saveIm: '保存 IM 配置',
      testIm: '测试推送',
      saved: '已保存',
      refresh: '刷新状态',
      footerLabel: '丝鸢 Silkline 远程控制台',
      openSettings: '打开完整设置',
      quickQr: '一键扫码',
      hideQr: '收起二维码',
      onlineCount: '在线设备',
      pendingCount: '待处理审批/提问',
      notifyApproval: '审批通知',
      notifyQuestion: '提问通知',
      notifyDone: '完成总结',
      notifyError: '异常提醒',
      barkHighRisk: 'Bark 仅高危强提醒',
    };
    const DICT = {
      en: {
        nav: 'DSH Silkline',
        heading: 'DSH Silkline — Remote Approval & Mobile Control',
        sub: 'Zero-install mobile PWA, concurrent desktop/mobile approval race, E2EE v2 & IM notifications (WeCom one-way Markdown webhook).',
        statusCard: 'Connection, Tunnel & Approval Mode',
        publicUrl: 'Access URL',
        copy: 'Copy',
        copied: 'Copied',
        tunnelLabel: 'Tunnel transport',
        tunnelLan: 'LAN direct',
        tunnelTailscale: 'Tailscale Serve (HTTPS)',
        tunnelCf: 'Cloudflare Tunnel',
        applyTunnel: 'Apply tunnel',
        selfCheck: 'Connectivity self-check',
        exportDiag: 'Export diagnostics',
        diagCopied: 'Diagnostics exported',
        modeLabel: 'Approval mode',
        modeConcurrent: 'Concurrent (Desktop + Mobile race)',
        modeCompanion: 'Companion (Alert only, Desktop decides)',
        modeTakeover: 'Takeover (Mobile / IM exclusive)',
        qrCard: 'Pair a new mobile device',
        qrHint: 'Generate a 60-second single-use QR ticket with AES-256-GCM device key.',
        genQr: 'Generate QR code',
        level1: 'L1 · Read-only',
        level2: 'L2 · Steer & Followup',
        level3: 'L3 · Remote Approval',
        pendingCard: 'Pending pairing requests',
        noPending: 'No pending requests.',
        approveL1: 'Approve L1',
        approveL2: 'Approve L2',
        approveL3: 'Approve L3',
        reject: 'Reject',
        devicesCard: 'Paired devices',
        noDevices: 'No paired devices yet.',
        revoke: 'Revoke',
        revokeAll: 'Revoke all',
        revokedBadge: 'Revoked',
        onlineBadge: 'Online',
        imCard: 'IM notifications, noise filters & test',
        saveIm: 'Save IM settings',
        testIm: 'Test',
        saved: 'Saved',
        refresh: 'Refresh',
        footerLabel: 'DSH Silkline remote control',
        openSettings: 'Open full settings',
        quickQr: 'Quick QR pair',
        hideQr: 'Hide QR',
        onlineCount: 'Online devices',
        pendingCount: 'Pending items',
        notifyApproval: 'Approvals',
        notifyQuestion: 'Questions',
        notifyDone: 'Turn done',
        notifyError: 'Turn error',
        barkHighRisk: 'Bark high-risk only',
      },
      zh: ZH_DICT,
      'zh-CN': ZH_DICT,
    };

    const CSS = `
.dshsl_root{display:flex;flex-direction:column;gap:14px;width:100%;max-width:780px;color:var(--dsw-alias-label-primary)}
.dshsl_head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.dshsl_h2{margin:0;font-size:18px;font-weight:600}
.dshsl_note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dshsl_card{border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);padding:14px 16px;display:flex;flex-direction:column;gap:10px}
.dshsl_cardTitle{margin:0;font-size:14px;font-weight:600;line-height:20px}
.dshsl_row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.dshsl_rowBetween{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.dshsl_mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;word-break:break-all;color:var(--dsw-alias-label-secondary)}
.dshsl_btn{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;font:inherit;font-size:12px;line-height:18px;padding:5px 11px;display:inline-flex;align-items:center;gap:6px}
.dshsl_btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dshsl_btn:disabled{opacity:.45;cursor:default}
.dshsl_btnPrimary{background:var(--dsw-alias-state-business-primary);border-color:transparent;color:var(--dsw-alias-bg-layer-1)}
.dshsl_btnDanger{color:var(--dsw-alias-state-error-primary)}
.dshsl_input,.dshsl_select{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:5px 8px;min-width:160px}
.dshsl_selectSm{min-width:96px;padding:3px 6px}
.dshsl_pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11px;border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary)}
.dshsl_pillOk{color:#10b981;border-color:rgba(16,185,129,.4)}
.dshsl_pillWarn{color:#f59e0b;border-color:rgba(245,158,11,.4)}
.dshsl_pillErr{color:var(--dsw-alias-state-error-primary);border-color:rgba(244,63,94,.4)}
.dshsl_dot{width:7px;height:7px;border-radius:999px;background:var(--dsw-alias-label-tertiary);display:inline-block}
.dshsl_dotOnline{background:#10b981}
.dshsl_qrWrap{display:flex;flex-wrap:wrap;align-items:center;gap:14px;padding:10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-settings-card-stroke)}
.dshsl_qrImg{width:144px;height:144px;border-radius:8px;background:#fff;flex:none}
.dshsl_item{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-settings-card-stroke)}
.dshsl_checkRow{display:flex;align-items:flex-start;gap:8px;font-size:12px;padding:6px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1)}
.dshsl_err{margin:0;padding:8px 10px;border-radius:var(--dsw-radius-md);font-size:12px;color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.dshsl_footWrap{position:relative;display:inline-flex;align-items:center}
.dshsl_footBtn{position:relative;flex:none;width:28px;height:28px;margin:0 2px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
.dshsl_footBtn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshsl_badge{position:absolute;top:2px;right:2px;width:7px;height:7px;border-radius:999px;background:var(--dsw-alias-state-warning-primary)}
.dshsl_pop{position:fixed;bottom:52px;left:12px;z-index:1200;width:292px;padding:12px;border-radius:var(--dsw-radius-lg);border:.5px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-bg-layer-1);box-shadow:0 12px 32px rgba(0,0,0,.32);display:flex;flex-direction:column;gap:10px;color:var(--dsw-alias-label-primary)}
.dshsl_seg{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
.dshsl_segBtn{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:4px 6px;cursor:pointer;text-align:center}
.dshsl_segBtnActive{background:var(--dsw-alias-state-business-primary);border-color:transparent;color:var(--dsw-alias-bg-layer-1);font-weight:600}
`;

    async function apiCall(subpath, options = {}) {
      const clean = subpath.startsWith('/') ? subpath : `/${subpath}`;
      const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : location.href;
      const url = new URL(`api/silkline/host${clean}`, base).href;
      const resp = await fetch(url, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          ...(options.headers || {}),
        },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      return data;
    }

    function copyText(text, onDone) {
      if (!text || !navigator.clipboard?.writeText) return;
      navigator.clipboard.writeText(text).then(() => onDone?.()).catch(() => {});
    }

    function SilklineSettingsSection({ t }) {
      const [status, setStatus] = useState(null);
      const [error, setError] = useState('');
      const [qrLevel, setQrLevel] = useState(3);
      const [qrData, setQrData] = useState(null);
      const [qrRemainSec, setQrRemainSec] = useState(0);
      const [copiedFlag, setCopiedFlag] = useState('');
      const [transportDraft, setTransportDraft] = useState('lan');
      const [cfTokenDraft, setCfTokenDraft] = useState('');
      const [cfHostDraft, setCfHostDraft] = useState('');
      const [selfCheckRes, setSelfCheckRes] = useState(null);
      const [imSavedMsg, setImSavedMsg] = useState('');
      const [imTestMsg, setImTestMsg] = useState('');
      const imDirtyRef = useRef(false);
      const imInitRef = useRef(false);
      const [imDraft, setImDraft] = useState({
        notifyOnApproval: true,
        notifyOnQuestion: true,
        notifyOnTurnComplete: true,
        notifyOnTurnError: true,
        highRiskOnlyForBark: false,
        barkEnabled: false,
        barkServerUrl: 'https://api.day.app',
        barkDeviceKey: '',
        tgEnabled: false,
        tgBotToken: '',
        tgChatId: '',
        tgMode: 'polling',
        fsEnabled: false,
        fsWebhookUrl: '',
        fsSigningSecret: '',
        fsVerificationToken: '',
        fsEncryptKey: '',
        wecomEnabled: false,
        wecomWebhookUrl: '',
      });

      const syncImFromServer = useCallback((im, force = false) => {
        if (!im || (imDirtyRef.current && !force) || (imInitRef.current && !force)) return;
        imInitRef.current = true;
        setImDraft((prev) => ({
          ...prev,
          notifyOnApproval: im.notifyOnApproval ?? true,
          notifyOnQuestion: im.notifyOnQuestion ?? true,
          notifyOnTurnComplete: im.notifyOnTurnComplete ?? true,
          notifyOnTurnError: im.notifyOnTurnError ?? true,
          highRiskOnlyForBark: Boolean(im.highRiskOnlyForBark),
          barkEnabled: Boolean(im.bark?.enabled),
          barkServerUrl: im.bark?.serverUrl || 'https://api.day.app',
          tgEnabled: Boolean(im.telegram?.enabled),
          tgChatId: im.telegram?.chatId || '',
          tgMode: im.telegram?.mode || 'polling',
          fsEnabled: Boolean(im.feishu?.enabled),
          wecomEnabled: Boolean(im.wecom?.enabled),
        }));
      }, []);

      const refresh = useCallback(async () => {
        try {
          const data = await apiCall('/status');
          setStatus(data);
          setError('');
          if (data.transport && !imDirtyRef.current) {
            setTransportDraft(data.transport);
          }
          syncImFromServer(data.imConfig, false);
        } catch (err) {
          setError(err.message || 'Failed to load Silkline host status');
        }
      }, [syncImFromServer]);

      useEffect(() => {
        void refresh();
        const timer = setInterval(() => void refresh(), 5000);
        return () => clearInterval(timer);
      }, [refresh]);

      useEffect(() => {
        if (!qrData?.expiresAt) {
          setQrRemainSec(0);
          return undefined;
        }
        const tick = () => {
          setQrRemainSec(Math.max(0, Math.ceil((qrData.expiresAt - Date.now()) / 1000)));
        };
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
      }, [qrData]);

      function updateImField(patch) {
        imDirtyRef.current = true;
        setImDraft((prev) => ({ ...prev, ...patch }));
      }

      async function generateQr() {
        try {
          const res = await apiCall('/pairings', {
            method: 'POST',
            body: JSON.stringify({ deviceName: 'Mobile Browser', level: Number(qrLevel) }),
          });
          setQrData(res);
          setError('');
          void refresh();
        } catch (err) {
          setError(err.message);
        }
      }

      async function switchMode(mode) {
        try {
          await apiCall('/mode', { method: 'POST', body: JSON.stringify({ mode }) });
          void refresh();
        } catch (err) {
          setError(err.message);
        }
      }

      async function applyTransport() {
        try {
          await apiCall('/transport', {
            method: 'POST',
            body: JSON.stringify({
              transport: transportDraft,
              ...(transportDraft === 'cloudflare-tunnel' && cfTokenDraft ? { cloudflareTunnelToken: cfTokenDraft } : {}),
              ...(transportDraft === 'cloudflare-tunnel' && cfHostDraft ? { cloudflarePublicHostname: cfHostDraft } : {}),
            }),
          });
          void refresh();
        } catch (err) {
          setError(err.message);
        }
      }

      async function runSelfCheck() {
        try {
          const res = await apiCall('/selfcheck');
          setSelfCheckRes(res);
        } catch (err) {
          setError(err.message);
        }
      }

      async function exportDiagnostics() {
        try {
          const diag = await apiCall('/diagnostics');
          const jsonText = JSON.stringify(diag, null, 2);
          try {
            const blob = new Blob([jsonText], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `dsh-silkline-diagnostics-${Date.now()}.json`;
            a.click();
            URL.revokeObjectURL(url);
          } catch {
            copyText(jsonText);
          }
          setCopiedFlag('diag');
          setTimeout(() => setCopiedFlag(''), 2500);
        } catch (err) {
          setError(err.message);
        }
      }

      async function confirmPairing(pairingId, level) {
        try {
          await apiCall('/pairings/confirm', { method: 'POST', body: JSON.stringify({ pairingId, level }) });
          void refresh();
        } catch (err) {
          setError(err.message);
        }
      }

      async function rejectPairing(pairingId) {
        try {
          await apiCall('/pairings/reject', { method: 'POST', body: JSON.stringify({ pairingId }) });
          void refresh();
        } catch (err) {
          setError(err.message);
        }
      }

      async function changeDeviceLevel(deviceId, level) {
        try {
          await apiCall('/devices/level', { method: 'POST', body: JSON.stringify({ deviceId, level: Number(level) }) });
          void refresh();
        } catch (err) {
          setError(err.message);
        }
      }

      async function revokeDevice(deviceId) {
        try {
          await apiCall('/devices/revoke', { method: 'POST', body: JSON.stringify({ deviceId }) });
          void refresh();
        } catch (err) {
          setError(err.message);
        }
      }

      async function revokeAll() {
        try {
          await apiCall('/devices/revoke-all', { method: 'POST', body: '{}' });
          void refresh();
        } catch (err) {
          setError(err.message);
        }
      }

      async function saveImConfig() {
        try {
          const saved = await apiCall('/im-config', {
            method: 'POST',
            body: JSON.stringify({
              notifyOnApproval: imDraft.notifyOnApproval,
              notifyOnQuestion: imDraft.notifyOnQuestion,
              notifyOnTurnComplete: imDraft.notifyOnTurnComplete,
              notifyOnTurnError: imDraft.notifyOnTurnError,
              highRiskOnlyForBark: imDraft.highRiskOnlyForBark,
              bark: {
                enabled: imDraft.barkEnabled,
                serverUrl: imDraft.barkServerUrl,
                ...(imDraft.barkDeviceKey ? { deviceKey: imDraft.barkDeviceKey } : {}),
              },
              telegram: {
                enabled: imDraft.tgEnabled,
                chatId: imDraft.tgChatId,
                mode: imDraft.tgMode,
                ...(imDraft.tgBotToken ? { botToken: imDraft.tgBotToken } : {}),
              },
              feishu: {
                enabled: imDraft.fsEnabled,
                ...(imDraft.fsWebhookUrl ? { webhookUrl: imDraft.fsWebhookUrl } : {}),
                ...(imDraft.fsSigningSecret ? { signingSecret: imDraft.fsSigningSecret } : {}),
                ...(imDraft.fsVerificationToken ? { verificationToken: imDraft.fsVerificationToken } : {}),
                ...(imDraft.fsEncryptKey ? { encryptKey: imDraft.fsEncryptKey } : {}),
              },
              wecom: {
                enabled: imDraft.wecomEnabled,
                ...(imDraft.wecomWebhookUrl ? { webhookUrl: imDraft.wecomWebhookUrl } : {}),
              },
            }),
          });
          imDirtyRef.current = false;
          syncImFromServer(saved.imConfig, true);
          setImSavedMsg(t('saved'));
          setTimeout(() => setImSavedMsg(''), 2500);
          void refresh();
        } catch (err) {
          setError(err.message);
        }
      }

      async function testImChannel(channel) {
        setImTestMsg(`Testing ${channel}...`);
        try {
          await apiCall('/im-test', { method: 'POST', body: JSON.stringify({ channel }) });
          setImTestMsg(`OK: ${channel}`);
        } catch (err) {
          setImTestMsg(`ERR: ${channel}: ${err.message}`);
        }
        setTimeout(() => setImTestMsg(''), 4000);
      }

      const pairings = status?.pairings || [];
      const devices = status?.devices || [];
      const tunnelState = status?.tunnel?.state || 'off';
      const tunnelClass =
        tunnelState === 'connected' ? 'dshsl_pillOk' : tunnelState === 'error' ? 'dshsl_pillErr' : 'dshsl_pillWarn';

      return h(
        'div',
        { className: 'dshsl_root' },
        h(
          'div',
          { className: 'dshsl_head' },
          h('div', {}, h('h2', { className: 'dshsl_h2' }, t('heading')), h('p', { className: 'dshsl_note' }, t('sub'))),
          h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void refresh() }, t('refresh'))
        ),
        error ? h('p', { className: 'dshsl_err' }, error) : null,

        // Status, Tunnel & Mode Card
        h(
          'div',
          { className: 'dshsl_card' },
          h(
            'div',
            { className: 'dshsl_rowBetween' },
            h('h3', { className: 'dshsl_cardTitle' }, t('statusCard')),
            h('span', { className: `dshsl_pill ${tunnelClass}` }, `${status?.transport || 'lan'} · ${tunnelState}`)
          ),
          h(
            'div',
            { className: 'dshsl_rowBetween' },
            h('span', { className: 'dshsl_note' }, t('publicUrl')),
            h(
              'div',
              { className: 'dshsl_row' },
              h('span', { className: 'dshsl_mono' }, status?.publicUrl || '—'),
              status?.publicUrl
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshsl_btn',
                      onClick: () =>
                        copyText(status.publicUrl, () => {
                          setCopiedFlag('url');
                          setTimeout(() => setCopiedFlag(''), 1800);
                        }),
                    },
                    copiedFlag === 'url' ? t('copied') : t('copy')
                  )
                : null
            )
          ),
          h(
            'div',
            { className: 'dshsl_rowBetween' },
            h('span', { className: 'dshsl_note' }, t('tunnelLabel')),
            h(
              'div',
              { className: 'dshsl_row' },
              h(
                'select',
                {
                  className: 'dshsl_select',
                  value: transportDraft,
                  onChange: (e) => setTransportDraft(e.target.value),
                },
                h('option', { value: 'lan' }, t('tunnelLan')),
                h('option', { value: 'tailscale' }, t('tunnelTailscale')),
                h('option', { value: 'cloudflare-tunnel' }, t('tunnelCf'))
              ),
              h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void applyTransport() }, t('applyTunnel'))
            )
          ),
          transportDraft === 'cloudflare-tunnel'
            ? h(
                'div',
                { className: 'dshsl_row' },
                h('input', {
                  className: 'dshsl_input',
                  type: 'password',
                  placeholder: 'CF Named Tunnel Token (选填，留空走 Quick Tunnel)',
                  value: cfTokenDraft,
                  onChange: (e) => setCfTokenDraft(e.target.value),
                }),
                h('input', {
                  className: 'dshsl_input',
                  type: 'text',
                  placeholder: 'Public Hostname (如 silkline.example.com)',
                  value: cfHostDraft,
                  onChange: (e) => setCfHostDraft(e.target.value),
                })
              )
            : null,
          h(
            'div',
            { className: 'dshsl_rowBetween' },
            h('span', { className: 'dshsl_note' }, t('modeLabel')),
            h(
              'select',
              {
                className: 'dshsl_select',
                value: status?.approvalMode || 'concurrent',
                onChange: (e) => void switchMode(e.target.value),
              },
              h('option', { value: 'concurrent' }, t('modeConcurrent')),
              h('option', { value: 'companion' }, t('modeCompanion')),
              h('option', { value: 'takeover' }, t('modeTakeover'))
            )
          ),
          h(
            'div',
            { className: 'dshsl_row' },
            h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void runSelfCheck() }, t('selfCheck')),
            h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void exportDiagnostics() }, copiedFlag === 'diag' ? t('diagCopied') : t('exportDiag'))
          ),
          selfCheckRes
            ? h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                (selfCheckRes.checks || []).map((c) =>
                  h(
                    'div',
                    { key: c.id, className: 'dshsl_checkRow' },
                    h('span', { className: 'dshsl_mono' }, c.status === 'pass' ? '[OK]' : c.status === 'warn' ? '[!]' : '[ERR]'),
                    h('div', {}, h('strong', {}, c.label), h('div', { className: 'dshsl_note' }, c.detail))
                  )
                )
              )
            : null
        ),

        // QR Pairing Card
        h(
          'div',
          { className: 'dshsl_card' },
          h('h3', { className: 'dshsl_cardTitle' }, t('qrCard')),
          h('p', { className: 'dshsl_note' }, t('qrHint')),
          h(
            'div',
            { className: 'dshsl_row' },
            h(
              'select',
              {
                className: 'dshsl_select',
                value: String(qrLevel),
                onChange: (e) => setQrLevel(Number(e.target.value)),
              },
              h('option', { value: '1' }, t('level1')),
              h('option', { value: '2' }, t('level2')),
              h('option', { value: '3' }, t('level3'))
            ),
            h('button', { type: 'button', className: 'dshsl_btn dshsl_btnPrimary', onClick: () => void generateQr() }, t('genQr'))
          ),
          qrData
            ? h(
                'div',
                { className: 'dshsl_qrWrap' },
                qrData.qrSvg
                  ? h('img', {
                      className: 'dshsl_qrImg',
                      alt: 'QR',
                      src: `data:image/svg+xml;utf8,${encodeURIComponent(qrData.qrSvg)}`,
                    })
                  : null,
                h(
                  'div',
                  { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '6px' } },
                  h('span', { className: 'dshsl_mono' }, qrData.pairUrl),
                  h('span', { className: 'dshsl_note' }, `OTP: ${qrData.otp} · L${qrData.level} · ${qrRemainSec}s`),
                  h(
                    'div',
                    { className: 'dshsl_row' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dshsl_btn',
                        onClick: () =>
                          copyText(qrData.pairUrl, () => {
                            setCopiedFlag('qr');
                            setTimeout(() => setCopiedFlag(''), 1800);
                          }),
                      },
                      copiedFlag === 'qr' ? t('copied') : t('copy')
                    )
                  )
                )
              )
            : null
        ),

        // Pending Pairing Requests
        h(
          'div',
          { className: 'dshsl_card' },
          h('h3', { className: 'dshsl_cardTitle' }, t('pendingCard')),
          pairings.length === 0
            ? h('p', { className: 'dshsl_note' }, t('noPending'))
            : pairings.map((p) =>
                h(
                  'div',
                  { key: p.id, className: 'dshsl_item' },
                  h(
                    'div',
                    {},
                    h('strong', { style: { fontSize: '13px' } }, p.deviceName),
                    h('div', { className: 'dshsl_mono' }, `OTP: ${p.otp} · requested L${p.level}`)
                  ),
                  h(
                    'div',
                    { className: 'dshsl_row' },
                    h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void confirmPairing(p.id, 1) }, t('approveL1')),
                    h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void confirmPairing(p.id, 2) }, t('approveL2')),
                    h('button', { type: 'button', className: 'dshsl_btn dshsl_btnPrimary', onClick: () => void confirmPairing(p.id, 3) }, t('approveL3')),
                    h('button', { type: 'button', className: 'dshsl_btn dshsl_btnDanger', onClick: () => void rejectPairing(p.id) }, t('reject'))
                  )
                )
              )
        ),

        // Paired Devices
        h(
          'div',
          { className: 'dshsl_card' },
          h(
            'div',
            { className: 'dshsl_rowBetween' },
            h('h3', { className: 'dshsl_cardTitle' }, t('devicesCard')),
            devices.some((d) => !d.revokedAt)
              ? h('button', { type: 'button', className: 'dshsl_btn dshsl_btnDanger', onClick: () => void revokeAll() }, t('revokeAll'))
              : null
          ),
          devices.length === 0
            ? h('p', { className: 'dshsl_note' }, t('noDevices'))
            : devices.map((d) =>
                h(
                  'div',
                  { key: d.id, className: 'dshsl_item' },
                  h(
                    'div',
                    {},
                    h(
                      'div',
                      { className: 'dshsl_row' },
                      h('span', { className: `dshsl_dot ${d.online ? 'dshsl_dotOnline' : ''}` }),
                      h('strong', { style: { fontSize: '13px' } }, d.name),
                      d.online ? h('span', { className: 'dshsl_pill dshsl_pillOk' }, t('onlineBadge')) : null
                    ),
                    h(
                      'div',
                      { className: 'dshsl_note' },
                      d.revokedAt
                        ? t('revokedBadge')
                        : `${d.lastIp ? `${d.lastIp} · ` : ''}${new Date(d.lastSeenAt || d.createdAt).toLocaleString()}`
                    )
                  ),
                  !d.revokedAt
                    ? h(
                        'div',
                        { className: 'dshsl_row' },
                        h(
                          'select',
                          {
                            className: 'dshsl_select dshsl_selectSm',
                            value: String(d.level),
                            onChange: (e) => void changeDeviceLevel(d.id, e.target.value),
                          },
                          h('option', { value: '1' }, 'L1'),
                          h('option', { value: '2' }, 'L2'),
                          h('option', { value: '3' }, 'L3')
                        ),
                        h('button', { type: 'button', className: 'dshsl_btn dshsl_btnDanger', onClick: () => void revokeDevice(d.id) }, t('revoke'))
                      )
                    : null
                )
              )
        ),

        // IM Configuration Card
        h(
          'div',
          { className: 'dshsl_card' },
          h(
            'div',
            { className: 'dshsl_rowBetween' },
            h('h3', { className: 'dshsl_cardTitle' }, t('imCard')),
            h('span', { className: 'dshsl_note' }, imTestMsg || imSavedMsg)
          ),
          h(
            'div',
            { className: 'dshsl_row' },
            h('label', { className: 'dshsl_row' }, h('input', { type: 'checkbox', checked: imDraft.notifyOnApproval, onChange: (e) => updateImField({ notifyOnApproval: e.target.checked }) }), t('notifyApproval')),
            h('label', { className: 'dshsl_row' }, h('input', { type: 'checkbox', checked: imDraft.notifyOnQuestion, onChange: (e) => updateImField({ notifyOnQuestion: e.target.checked }) }), t('notifyQuestion')),
            h('label', { className: 'dshsl_row' }, h('input', { type: 'checkbox', checked: imDraft.notifyOnTurnComplete, onChange: (e) => updateImField({ notifyOnTurnComplete: e.target.checked }) }), t('notifyDone')),
            h('label', { className: 'dshsl_row' }, h('input', { type: 'checkbox', checked: imDraft.notifyOnTurnError, onChange: (e) => updateImField({ notifyOnTurnError: e.target.checked }) }), t('notifyError')),
            h('label', { className: 'dshsl_row' }, h('input', { type: 'checkbox', checked: imDraft.highRiskOnlyForBark, onChange: (e) => updateImField({ highRiskOnlyForBark: e.target.checked }) }), t('barkHighRisk'))
          ),
          h(
            'div',
            { className: 'dshsl_row' },
            h('label', { className: 'dshsl_row' }, h('input', { type: 'checkbox', checked: imDraft.barkEnabled, onChange: (e) => updateImField({ barkEnabled: e.target.checked }) }), 'Bark'),
            h('input', { className: 'dshsl_input', type: 'text', placeholder: 'Bark Server URL', value: imDraft.barkServerUrl, onChange: (e) => updateImField({ barkServerUrl: e.target.value }) }),
            h('input', { className: 'dshsl_input', type: 'password', placeholder: status?.imConfig?.bark?.hasDeviceKey ? 'Key saved (leave blank to keep)' : 'Bark Device Key', value: imDraft.barkDeviceKey, onChange: (e) => updateImField({ barkDeviceKey: e.target.value }) }),
            h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void testImChannel('bark') }, t('testIm'))
          ),
          h(
            'div',
            { className: 'dshsl_row' },
            h('label', { className: 'dshsl_row' }, h('input', { type: 'checkbox', checked: imDraft.tgEnabled, onChange: (e) => updateImField({ tgEnabled: e.target.checked }) }), 'Telegram'),
            h('input', { className: 'dshsl_input', type: 'password', placeholder: status?.imConfig?.telegram?.hasBotToken ? 'Token saved' : 'Bot Token', value: imDraft.tgBotToken, onChange: (e) => updateImField({ tgBotToken: e.target.value }) }),
            h('input', { className: 'dshsl_input', type: 'text', placeholder: 'Chat ID', value: imDraft.tgChatId, onChange: (e) => updateImField({ tgChatId: e.target.value }) }),
            h(
              'select',
              {
                className: 'dshsl_select dshsl_selectSm',
                value: imDraft.tgMode,
                onChange: (e) => updateImField({ tgMode: e.target.value }),
              },
              h('option', { value: 'polling' }, 'polling'),
              h('option', { value: 'webhook' }, 'webhook')
            ),
            h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void testImChannel('telegram') }, t('testIm'))
          ),
          imDraft.tgMode === 'webhook' && status?.imConfig?.telegram?.webhookSecret
            ? h(
                'div',
                { className: 'dshsl_row' },
                h(
                  'span',
                  { className: 'dshsl_mono' },
                  `Webhook: ${status?.publicUrl || ''}/api/v1/im/telegram/webhook/${status.imConfig.telegram.webhookSecret}`
                )
              )
            : null,
          h(
            'div',
            { className: 'dshsl_row' },
            h('label', { className: 'dshsl_row' }, h('input', { type: 'checkbox', checked: imDraft.fsEnabled, onChange: (e) => updateImField({ fsEnabled: e.target.checked }) }), 'Feishu'),
            h('input', { className: 'dshsl_input', type: 'password', placeholder: status?.imConfig?.feishu?.hasWebhookUrl ? 'Webhook saved' : 'Feishu Webhook URL', value: imDraft.fsWebhookUrl, onChange: (e) => updateImField({ fsWebhookUrl: e.target.value }) }),
            h('input', { className: 'dshsl_input', type: 'password', placeholder: status?.imConfig?.feishu?.hasSigningSecret ? 'Signing secret saved' : 'Signing Secret (optional)', value: imDraft.fsSigningSecret, onChange: (e) => updateImField({ fsSigningSecret: e.target.value }) }),
            h('input', { className: 'dshsl_input', type: 'password', placeholder: status?.imConfig?.feishu?.hasVerificationToken ? 'Verification token saved' : 'Verification Token (callback)', value: imDraft.fsVerificationToken, onChange: (e) => updateImField({ fsVerificationToken: e.target.value }) }),
            h('input', { className: 'dshsl_input', type: 'password', placeholder: status?.imConfig?.feishu?.hasEncryptKey ? 'Encrypt Key saved' : 'Encrypt Key (X-Lark-Signature)', value: imDraft.fsEncryptKey, onChange: (e) => updateImField({ fsEncryptKey: e.target.value }) }),
            h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void testImChannel('feishu') }, t('testIm'))
          ),
          h(
            'div',
            { className: 'dshsl_row' },
            h('label', { className: 'dshsl_row' }, h('input', { type: 'checkbox', checked: imDraft.wecomEnabled, onChange: (e) => updateImField({ wecomEnabled: e.target.checked }) }), 'WeCom (one-way Markdown push)'),
            h('input', { className: 'dshsl_input', type: 'password', placeholder: status?.imConfig?.wecom?.hasWebhookUrl ? 'Webhook saved' : 'WeCom Webhook URL', value: imDraft.wecomWebhookUrl, onChange: (e) => updateImField({ wecomWebhookUrl: e.target.value }) }),
            h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void testImChannel('wecom') }, t('testIm'))
          ),
          h(
            'div',
            { className: 'dshsl_row' },
            h('button', { type: 'button', className: 'dshsl_btn dshsl_btnPrimary', onClick: () => void saveImConfig() }, t('saveIm'))
          )
        )
      );
    }

    function SilklineFooterAction({ t }) {
      const [status, setStatus] = useState(null);
      const [open, setOpen] = useState(false);
      const [quickQr, setQuickQr] = useState(null);
      const wrapRef = useRef(null);

      const poll = useCallback(async () => {
        try {
          const data = await apiCall('/status');
          setStatus(data);
        } catch {
          // Host side inactive
        }
      }, []);

      useEffect(() => {
        void poll();
        const timer = setInterval(() => void poll(), 8000);
        return () => clearInterval(timer);
      }, [poll]);

      useEffect(() => {
        if (!open) return undefined;
        const onDocClick = (e) => {
          if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
        };
        const onKey = (e) => {
          if (e.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', onDocClick);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onDocClick);
          document.removeEventListener('keydown', onKey);
        };
      }, [open]);

      async function setModeQuick(mode) {
        try {
          await apiCall('/mode', { method: 'POST', body: JSON.stringify({ mode }) });
          void poll();
        } catch {
          // Ignore
        }
      }

      async function toggleQuickQr() {
        if (quickQr) {
          setQuickQr(null);
          return;
        }
        try {
          const res = await apiCall('/pairings', {
            method: 'POST',
            body: JSON.stringify({ deviceName: 'Mobile Quick Pair', level: 3 }),
          });
          setQuickQr(res);
        } catch {
          // Ignore
        }
      }

      async function decideApprovalQuick(approvalId, decision) {
        try {
          await apiCall('/approvals/decide', {
            method: 'POST',
            body: JSON.stringify({ approvalId, decision }),
          });
          void poll();
        } catch {
          // Ignore
        }
      }

      const pendingApprovals = status?.pendingApprovals || [];
      const pendingCount = pendingApprovals.length + (status?.pendingQuestions?.length || 0);
      const curMode = status?.approvalMode || 'concurrent';

      return h(
        'div',
        { ref: wrapRef, className: 'dshsl_footWrap' },
        h(
          'button',
          {
            type: 'button',
            className: 'dshsl_footBtn',
            title: t('footerLabel'),
            'aria-label': t('footerLabel'),
            onClick: () => {
              const next = !open;
              setOpen(next);
              if (next) void poll();
            },
          },
          h(
            'svg',
            {
              viewBox: '0 0 24 24',
              width: 16,
              height: 16,
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.8,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              'aria-hidden': 'true',
            },
            h('path', { d: 'M12 2L21 10L12 18L3 10Z' }),
            h('path', { d: 'M12 2V18M12 18C12 20.5 14 21 16 22' })
          ),
          pendingCount > 0 ? h('span', { className: 'dshsl_badge' }) : null
        ),
        open
          ? h(
              'div',
              { className: 'dshsl_pop', role: 'dialog', 'aria-label': t('footerLabel') },
              h(
                'div',
                { className: 'dshsl_rowBetween' },
                h('strong', { style: { fontSize: '13px' } }, 'DSH Silkline'),
                h('span', { className: 'dshsl_pill' }, status?.transport || 'lan')
              ),
              h(
                'div',
                { className: 'dshsl_rowBetween' },
                h('span', { className: 'dshsl_note' }, t('onlineCount')),
                h('span', { className: 'dshsl_mono' }, `${status?.onlineDeviceCount ?? 0} / ${status?.deviceCount ?? 0}`)
              ),
              h(
                'div',
                { className: 'dshsl_rowBetween' },
                h('span', { className: 'dshsl_note' }, t('pendingCount')),
                h('span', { className: 'dshsl_mono' }, String(pendingCount))
              ),
              h(
                'div',
                { className: 'dshsl_seg' },
                h('button', { type: 'button', className: `dshsl_segBtn ${curMode === 'concurrent' ? 'dshsl_segBtnActive' : ''}`, onClick: () => void setModeQuick('concurrent') }, '并发'),
                h('button', { type: 'button', className: `dshsl_segBtn ${curMode === 'companion' ? 'dshsl_segBtnActive' : ''}`, onClick: () => void setModeQuick('companion') }, '伴随'),
                h('button', { type: 'button', className: `dshsl_segBtn ${curMode === 'takeover' ? 'dshsl_segBtnActive' : ''}`, onClick: () => void setModeQuick('takeover') }, '接管')
              ),
              pendingApprovals.length > 0
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '140px', overflowY: 'auto' } },
                    pendingApprovals.slice(0, 3).map((a) =>
                      h(
                        'div',
                        { key: a.id, className: 'dshsl_item', style: { padding: '6px 8px' } },
                        h(
                          'div',
                          { style: { minWidth: 0, flex: 1 } },
                          h('strong', { style: { fontSize: '11px' } }, a.toolName),
                          h('div', { className: 'dshsl_note' }, a.fact || a.argsSummary)
                        ),
                        h(
                          'div',
                          { className: 'dshsl_row' },
                          h('button', { type: 'button', className: 'dshsl_btn dshsl_btnPrimary', onClick: () => void decideApprovalQuick(a.id, 'allowed-once') }, '批准'),
                          h('button', { type: 'button', className: 'dshsl_btn dshsl_btnDanger', onClick: () => void decideApprovalQuick(a.id, 'rejected') }, '拒绝')
                        )
                      )
                    )
                  )
                : null,
              quickQr?.qrSvg
                ? h(
                    'div',
                    { className: 'dshsl_qrWrap', style: { justifyContent: 'center' } },
                    h('img', {
                      className: 'dshsl_qrImg',
                      alt: 'QR',
                      src: `data:image/svg+xml;utf8,${encodeURIComponent(quickQr.qrSvg)}`,
                    }),
                    h('span', { className: 'dshsl_mono' }, `OTP: ${quickQr.otp}`)
                  )
                : null,
              h(
                'div',
                { className: 'dshsl_rowBetween' },
                h('button', { type: 'button', className: 'dshsl_btn', onClick: () => void toggleQuickQr() }, quickQr ? t('hideQr') : t('quickQr')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshsl_btn dshsl_btnPrimary',
                    onClick: () => {
                      setOpen(false);
                      const btn = document.querySelector('[data-slot="settings.launcher"]');
                      if (btn && typeof btn.click === 'function') btn.click();
                    },
                  },
                  t('openSettings')
                )
              )
            )
          : null
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          if (typeof document === 'undefined') return undefined;
          let tag = document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`);
          if (!tag) {
            tag = document.createElement('style');
            tag.dataset.pluginCss = STYLE_ID;
            tag.textContent = CSS;
            document.head.appendChild(tag);
          }
          return () => {
            tag?.remove();
          };
        }, 'dsh-silkline: styles');

        ctx.effect(() => {
          const off = ctx.locale.register(NS, DICT);
          return () => {
            if (typeof off === 'function') off();
          };
        }, 'dsh-silkline: locale');

        const t = ctx.locale.bind(NS);

        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'dsh-silkline',
              order: 25,
              label: () => t('nav'),
              locale: NS,
              inject: () => ({ t }),
            },
            SilklineSettingsSection
          )
        );

        ctx.slots.inject('sidebar.footer.action', () =>
          ctx.slots.register(
            {
              name: 'sidebar.footer.action',
              id: 'dsh-silkline-footer',
              order: 15,
              label: () => t('footerLabel'),
              locale: NS,
              inject: () => ({ t }),
            },
            SilklineFooterAction
          )
        );
      },
    };
  },
});
