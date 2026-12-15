/**
 * web-search-localxng — Client 半区（Web，2026-12-16 新增）。
 *
 * Host 半区（lib/index.js）声明了完整 Config schema，但此前没有 GUI 配置面：
 * 插件详情页的 `plugins.bundle.config` 插槽没有住户，配置只能改
 * profile 的 cordis.patch.yml。本文件补上这个住户——按 dsh-timeline 同款
 * 模式注册配置表单：
 *
 *  · ctx.configForms.get('web-search-localxng') 拿到 ConfigFormController
 *    （snapshot: {status, value, revision, writable}；mutate(ops, revision)
 *    经 settings 服务写回 profile，普通字段保存后宿主自动重启该插件生效）；
 *  · slots.register 进 plugins.bundle.config（key=包名），插件管理器的
 *    PackageDetail 检测到该住户后渲染「配置」区（configured 判据同源）；
 *  · 草稿式编辑：改动先进 draft，点「保存」才落盘；「放弃」丢弃草稿。
 *
 * 表单分组与 Config schema 一一对应：引擎开关 / 单引擎限额 / 分级默认与
 * 窗口 / 结果与请求。限额留空=回退风险分级默认，0=不限。
 */
window.__ModuleLoader__.load({
  id: 'web-search-localxng',
  factory(require) {
    const React = require('react');
    const { createElement: h, useCallback, useRef } = React;
    const clientStore = require('@deepseek-ai/dsh-client-store');

    const NS = 'webSearchLocalxng';
    const CONFIG_ID = 'web-search-localxng'; // = 条目 id = 包名（settings 命名空间与插槽 key 同源）

    const ENGINE_IDS = ['bing_cn', 'baidu', 'sogou', 'so360', 'quark', 'chinaso'];
    const ENGINE_LABELS = {
      bing_cn: '必应中国 bing_cn',
      baidu: '百度 baidu',
      sogou: '搜狗 sogou',
      so360: '360搜索 so360',
      quark: '夸克 quark',
      chinaso: '中国搜索 chinaso',
    };
    // 与 Host 端 Config schema 同界的标量字段（默认值=代码默认）。
    const SCALAR_FIELDS = [
      { key: 'lowRiskPerWindow', min: 1, max: 10, def: 6 },
      { key: 'highRiskPerWindow', min: 1, max: 6, def: 2 },
      { key: 'budgetWindowMinutes', min: 1, max: 1440, def: 10 },
      { key: 'maxResults', min: 1, max: 20, def: 8 },
      { key: 'requestTimeoutMs', min: 1000, max: 120000, def: 12000 },
    ];

    const DICTS = {
      zh: {
        'section.title': '搜索配置',
        'section.hint': '保存在本机 profile 的 cordis.patch.yml；保存后即时生效（volatile 字段，无需重启）。',
        'section.engines': '引擎开关',
        'section.engines.hint': '停用后该引擎不再参与搜索；全部停用 ⇒ provider 不可用。',
        'section.budgets': '单引擎限额',
        'section.budgets.hint': '每窗口真实请求数（0=不限）。留空=回退下方风险分级默认。',
        'section.tiers': '风险分级默认与窗口',
        'section.results': '结果与请求',
        'field.budgetPlaceholder': '分级默认',
        'field.lowRiskPerWindow': '低风险引擎每窗口请求数（1-10）',
        'field.highRiskPerWindow': '高风险引擎每窗口请求数（1-6）',
        'field.budgetWindowMinutes': '限额窗口长度（分钟）',
        'field.maxResults': '每次搜索返回条数上限（1-20）',
        'field.requestTimeoutMs': '单引擎 HTTP 超时（毫秒）',
        'field.resolveLinks': '解析跳转链接为真实 URL',
        'btn.save': '保存',
        'btn.discard': '放弃改动',
        'btn.saving': '保存中…',
        'msg.saved': '已保存，已即时生效。',
        'msg.saveFailed': '保存失败，请重试。',
        'msg.loading': '正在加载配置…',
        'msg.unavailable': '配置不可用：该条目未出现在设置清单中。',
        'msg.readonly': '当前配置为只读（被更高优先级层覆盖）。',
        'msg.dirty': '有未保存的改动。',
        'summary.line': '搜索引擎与限额：可在详情页配置',
      },
      en: {
        'section.title': 'Search configuration',
        'section.hint': 'Saved to this machine\'s profile cordis.patch.yml; applies immediately (volatile fields, no restart).',
        'section.engines': 'Engine toggles',
        'section.engines.hint': 'Disabled engines are skipped; all disabled ⇒ provider unavailable.',
        'section.budgets': 'Per-engine budgets',
        'section.budgets.hint': 'Real requests per window (0 = unlimited). Empty = fall back to the risk-tier defaults below.',
        'section.tiers': 'Risk-tier defaults & window',
        'section.results': 'Results & requests',
        'field.budgetPlaceholder': 'tier default',
        'field.lowRiskPerWindow': 'Low-risk engines: requests per window (1-10)',
        'field.highRiskPerWindow': 'High-risk engines: requests per window (1-6)',
        'field.budgetWindowMinutes': 'Budget window length (minutes)',
        'field.maxResults': 'Max results per search (1-20)',
        'field.requestTimeoutMs': 'Per-engine HTTP timeout (ms)',
        'field.resolveLinks': 'Resolve redirect links to real URLs',
        'btn.save': 'Save',
        'btn.discard': 'Discard',
        'btn.saving': 'Saving…',
        'msg.saved': 'Saved; applied immediately.',
        'msg.saveFailed': 'Save failed, please retry.',
        'msg.loading': 'Loading configuration…',
        'msg.unavailable': 'Configuration unavailable: entry missing from the settings inventory.',
        'msg.readonly': 'Configuration is read-only (overridden by a higher layer).',
        'msg.dirty': 'Unsaved changes.',
        'summary.line': 'Engines & budgets: configurable on the detail page',
      },
    };

    // ---- 取值助手：draft ?? 当前配置；缺省按代码默认显示 ----
    const enginesOf = (v) => v?.engines ?? {};
    const budgetsOf = (v) => v?.budgets ?? {};
    const engineOn = (v, id) => enginesOf(v)[id] !== false;
    const budgetOf = (v, id) => {
      const n = budgetsOf(v)[id];
      return Number.isFinite(n) ? n : '';
    };
    const scalarOf = (v, f) => {
      const n = v?.[f.key];
      return Number.isFinite(n) ? n : f.def;
    };
    const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

    // ---- 草稿 → mutate ops ----
    function opsFromDraft(draft) {
      const ops = [];
      const engines = {};
      for (const id of ENGINE_IDS) engines[id] = draft.engines?.[id] !== false;
      ops.push({ op: 'set', path: ['engines'], value: engines });
      const budgets = {};
      for (const [id, n] of Object.entries(draft.budgets ?? {})) {
        if (Number.isFinite(n)) budgets[id] = clamp(Math.round(n), 0, 30);
      }
      ops.push({ op: 'set', path: ['budgets'], value: budgets });
      for (const f of SCALAR_FIELDS) {
        const n = draft[f.key];
        if (n === '' || n === undefined || n === null) ops.push({ op: 'unset', path: [f.key] });
        else ops.push({ op: 'set', path: [f.key], value: clamp(Math.round(Number(n)), f.min, f.max) });
      }
      ops.push({ op: 'set', path: ['resolveLinks'], value: draft.resolveLinks !== false });
      return ops;
    }

    function createSettingsStore() {
      return clientStore.defineStore({
        init: () => ({ draft: null, revision: void 0, saving: false, messageKey: null }),
      });
    }

    // ---- 配置表单组件（槽位契约与 dsh-timeline / dsh-experimental-client-ui-forge 同款）----
    // 属主分派载荷会带 view（'summary'=列表卡片一行摘要 / 'page'=详情页整表单）；
    // 行卡片与包详情分别经 plugins.row.config / plugins.bundle.config 分派。
    function ConfigSettings(props) {
      const { useSettings, useLocale, useStore, actions, save, t, view } = props;
      const source = useSettings((s) => s);
      const state = useStore((s) => s);
      const pending = useRef(false);
      const value = state.draft ?? (source.value ?? {});
      const dirty = state.draft !== null;

      // summary 视图：列表卡片上只渲染一行摘要文本（与 forge 的 WorktreeSettings 同约）。
      if (view === 'summary') {
        return h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary, #6b7683)' } },
          t('summary.line'));
      }

      const edit = useCallback((patch) => {
        actions.update({
          draft: { ...(state.draft ?? source.value ?? {}), ...patch },
          revision: state.draft === null ? source.revision : state.revision,
          messageKey: state.messageKey,
        });
      }, [actions, source.value, source.revision, state.draft, state.revision, state.messageKey]);

      const submit = useCallback(async () => {
        if (pending.current || state.draft === null) return;
        pending.current = true;
        actions.update({ saving: true, messageKey: null });
        try {
          const accepted = await save(opsFromDraft(state.draft), state.revision);
          actions.update({
            draft: accepted ? null : state.draft,
            saving: false,
            messageKey: accepted ? 'msg.saved' : 'msg.saveFailed',
          });
        } catch {
          actions.update({ saving: false, messageKey: 'msg.saveFailed' });
        } finally {
          pending.current = false;
        }
      }, [actions, save, state.draft, state.revision]);

      const discard = useCallback(() => {
        actions.update({ draft: null, messageKey: null });
      }, [actions]);

      if (source.status === 'loading') {
        return h('p', { style: P.hint }, t('msg.loading'));
      }
      if (source.status === 'unavailable' || source.value === undefined) {
        return h('p', { style: P.hint }, t('msg.unavailable'));
      }

      const disabled = state.saving || source.writable === false;
      const inputStyle = (active) => ({
        padding: '4px 8px', borderRadius: 8, fontSize: 12, width: 90,
        border: `1px solid ${active ? 'var(--dsw-alias-brand-primary, #247bbf)' : 'var(--dsw-alias-border-l2, rgba(0,0,0,.1))'}`,
        background: 'var(--dsw-alias-bg-base, #fff)',
        color: 'var(--dsw-alias-label-primary, #1f2328)',
      });
      const rowStyle = { display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0' };
      const labelStyle = { fontSize: 12, color: 'var(--dsw-alias-label-primary, #1f2328)', minWidth: 150 };
      const sectionStyle = {
        marginTop: 14, padding: '10px 12px', borderRadius: 10,
        border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.08))',
        background: 'var(--dsw-alias-bg-sunken, rgba(0,0,0,.02))',
      };
      const sectionTitle = { fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary, #1f2328)' };

      return h('div', { style: { fontSize: 12 } },
        h('div', { style: { fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary, #1f2328)' } }, t('section.title')),
        h('div', { style: P.hint }, t('section.hint')),
        source.writable === false ? h('div', { style: { ...P.hint, color: 'var(--dsw-alias-status-warning, #b26a00)' } }, t('msg.readonly')) : null,

        // 引擎开关
        h('div', { style: sectionStyle },
          h('div', { style: sectionTitle }, t('section.engines')),
          h('div', { style: P.hint }, t('section.engines.hint')),
          h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 12px', marginTop: 6 } },
            ENGINE_IDS.map((id) => h('label', { key: id, style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 } },
              h('input', {
                type: 'checkbox', checked: engineOn(value, id), disabled,
                onChange: (e) => edit({ engines: { ...enginesOf(value), [id]: e.target.checked } }),
              }),
              ENGINE_LABELS[id] ?? id,
            )),
          ),
        ),

        // 单引擎限额
        h('div', { style: sectionStyle },
          h('div', { style: sectionTitle }, t('section.budgets')),
          h('div', { style: P.hint }, t('section.budgets.hint')),
          ENGINE_IDS.map((id) => h('div', { key: id, style: rowStyle },
            h('span', { style: labelStyle }, ENGINE_LABELS[id] ?? id),
            h('input', {
              type: 'number', min: 0, max: 30, step: 1,
              value: budgetOf(value, id),
              placeholder: t('field.budgetPlaceholder'),
              disabled, style: inputStyle(budgetOf(value, id) !== ''),
              onChange: (e) => {
                const raw = e.target.value;
                const next = { ...budgetsOf(value) };
                if (raw === '') delete next[id];
                else next[id] = clamp(Math.round(Number(raw)), 0, 30);
                edit({ budgets: next });
              },
            }),
          )),
        ),

        // 分级默认与窗口
        h('div', { style: sectionStyle },
          h('div', { style: sectionTitle }, t('section.tiers')),
          SCALAR_FIELDS.filter((f) => f.key === 'lowRiskPerWindow' || f.key === 'highRiskPerWindow' || f.key === 'budgetWindowMinutes')
            .map((f) => h('div', { key: f.key, style: rowStyle },
              h('span', { style: labelStyle }, t(`field.${f.key}`)),
              h('input', {
                type: 'number', min: f.min, max: f.max, step: 1,
                value: scalarOf(value, f), disabled, style: inputStyle(true),
                onChange: (e) => edit({ [f.key]: e.target.value === '' ? '' : Number(e.target.value) }),
              }),
            )),
        ),

        // 结果与请求
        h('div', { style: sectionStyle },
          h('div', { style: sectionTitle }, t('section.results')),
          h('div', { style: rowStyle },
            h('span', { style: labelStyle }, t('field.maxResults')),
            h('input', {
              type: 'number', min: 1, max: 20, step: 1,
              value: scalarOf(value, SCALAR_FIELDS.find((f) => f.key === 'maxResults')), disabled, style: inputStyle(true),
              onChange: (e) => edit({ maxResults: e.target.value === '' ? '' : Number(e.target.value) }),
            }),
          ),
          h('div', { style: rowStyle },
            h('span', { style: labelStyle }, t('field.requestTimeoutMs')),
            h('input', {
              type: 'number', min: 1000, max: 120000, step: 500,
              value: scalarOf(value, SCALAR_FIELDS.find((f) => f.key === 'requestTimeoutMs')), disabled, style: inputStyle(true),
              onChange: (e) => edit({ requestTimeoutMs: e.target.value === '' ? '' : Number(e.target.value) }),
            }),
          ),
          h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 } },
            h('input', {
              type: 'checkbox', checked: value.resolveLinks !== false, disabled,
              onChange: (e) => edit({ resolveLinks: e.target.checked }),
            }),
            t('field.resolveLinks'),
          ),
        ),

        // 保存条
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 14 } },
          h('button', {
            type: 'button', disabled: disabled || !dirty,
            onClick: () => void submit(),
            style: {
              padding: '6px 16px', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: dirty && !disabled ? 'pointer' : 'default',
              border: '1px solid var(--dsw-alias-brand-primary, #247bbf)',
              background: dirty && !disabled ? 'var(--dsw-alias-brand-primary, #247bbf)' : 'var(--dsw-alias-bg-sunken, rgba(0,0,0,.04))',
              color: dirty && !disabled ? '#fff' : 'var(--dsw-alias-label-secondary, #6b7683)',
            },
          }, state.saving ? t('btn.saving') : t('btn.save')),
          h('button', {
            type: 'button', disabled: disabled || !dirty, onClick: discard,
            style: {
              padding: '6px 12px', borderRadius: 8, fontSize: 12,
              border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
              background: 'var(--dsw-alias-bg-base, #fff)',
              color: 'var(--dsw-alias-label-primary, #1f2328)',
            },
          }, t('btn.discard')),
          state.messageKey ? h('span', { style: P.hint }, t(state.messageKey)) : (dirty ? h('span', { style: P.hint }, t('msg.dirty')) : null),
        ),
      );
    }

    const P = {
      hint: { fontSize: 11, color: 'var(--dsw-alias-label-secondary, #6b7683)', margin: '4px 0' },
    };

    return {
      inject: ['configForms', 'slots', 'locale'],
      apply(ctx) {
        const configForms = ctx.get?.('configForms') ?? ctx.configForms;
        const slots = ctx.get?.('slots') ?? ctx.slots;
        const locale = ctx.get?.('locale') ?? ctx.locale;
        if (!slots?.inject || !slots?.register || !configForms?.get) return undefined;

        try {
          if (locale?.register) {
            for (const [lang, dict] of Object.entries(DICTS)) {
              locale.register(NS, lang, dict);
            }
          }
        } catch { /* 字典重复注册时忽略 */ }

        const settings = configForms.get(CONFIG_ID);
        const store = createSettingsStore();
        const payload = () => ({
          hooks: { settings, locale },
          save: (ops, revision) => settings.mutate(ops, revision),
        });

        // 包详情页（插件管理器 PackageDetail）：key=包名。
        slots.inject('plugins.bundle.config', () => slots.register({
          name: 'plugins.bundle.config',
          key: CONFIG_ID,
          locale: NS,
          store,
          inject: payload,
        }, ConfigSettings));

        // 行详情页（RowDetail）：key=`${包名}#${行id}`（rowConfigKey 同式）。
        // 单行 bundle 时用户点开的往往就是行详情——两个插槽都住进去才找得到配置。
        slots.inject('plugins.row.config', () => slots.register({
          name: 'plugins.row.config',
          key: `${CONFIG_ID}#${CONFIG_ID}`,
          locale: NS,
          store,
          inject: payload,
        }, ConfigSettings));

        return () => {
          try { store.dispose?.(); } catch { /* 忽略 */ }
        };
      },
    };
  },
});
