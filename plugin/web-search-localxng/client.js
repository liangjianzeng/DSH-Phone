/**
 * web-search-localxng — Client 半区（Web）。
 *
 * 2026-12-16 第二版：配置表单改用官方原语栈（与 dsh-client-ui-settings-agent-loop
 * 等官方设置页完全同构），修掉手搓表单在真实客户端里整片只读的问题：
 *
 *  · SettingsFormModel（@deepseek-ai/dsh-client-ui-primitives/client）绑定
 *    configForms.get('web-search-localxng') 控制器：staged 草稿、dirty/invalid/
 *    saving/failed 状态、save→scope.mutate(ops, baseline.revision) 全由官方模型
 *    管理——与用户浏览器里验证可用的官方设置页（模型设置等）同一套状态流。
 *  · 官方字段 spec 只支持单层 path（path:[field]），本配置含嵌套 dict
 *    （engines.* 与 budgets.* 两族），故用 LocalxngFormModel 子类覆写
 *    sectionValue/baseValue/stored/plan 以支持点号嵌套路径；boolean 字段用
 *    自定义 settingsBooleanField spec（'true'/'false' 文本），引擎开关渲染为
 *    原生 checkbox（官方无 checkbox 原语，settings-web-search 亦只有文本/数字）。
 *  · whileServed 门控：设置镜像未供给本命名空间前不注册槽位住户（官方同款），
 *    避免镜像未加载完成时渲染出半死状态。
 *  · 顶部保留一行诊断（status/writable/rev），确认无误后可删。
 *
 * 槽位：plugins.row.config（行详情，key=包名#行id）与 plugins.bundle.config
 * （包详情，key=包名）各住一个官方同款组件；视图契约 view==='summary' 返回
 * 一行摘要文本。
 */
window.__ModuleLoader__.load({
  id: 'web-search-localxng',
  factory(require) {
    const React = require('react');
    const { createElement: h } = React;
    const prim = require('@deepseek-ai/dsh-client-ui-primitives/client');
    const { SettingsForm, SettingsFormModel, SettingsValueField } = prim;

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

    // ---- 字段 spec（官方 settingsNumberField/settingsTextField 同款接口）----
    // 数字：留空=clear（unset，回退默认/分级默认）；越界客户端夹紧，宿主 schema 兜底。
    const numSpec = (field, min, max) => ({
      field,
      format: (value) => (typeof value === 'number' ? String(value) : ''),
      parse: (text) => {
        const t = text.trim();
        if (t === '') return { kind: 'clear' };
        const n = Number(t);
        if (!Number.isFinite(n)) return void 0;
        return { kind: 'set', value: Math.min(max, Math.max(min, Math.round(n))) };
      },
    });
    // 布尔：文本 'true'/'false'；缺省（undefined）视为 true。
    const boolSpec = (field) => ({
      field,
      format: (value) => (value === false ? 'false' : 'true'),
      parse: (text) => ({ kind: 'set', value: text.trim() !== 'false' }),
    });

    // 全部字段（嵌套点号命名）：引擎 6 + 限额 6 + 标量 5。
    const BOOL_FIELDS = ENGINE_IDS.map((id) => `engines.${id}`);
    const BUDGET_FIELDS = ENGINE_IDS.map((id) => `budgets.${id}`);
    const SCALAR_FIELDS = [
      { key: 'lowRiskPerWindow', min: 1, max: 10 },
      { key: 'highRiskPerWindow', min: 1, max: 6 },
      { key: 'budgetWindowMinutes', min: 1, max: 1440 },
      { key: 'maxResults', min: 1, max: 20 },
      { key: 'requestTimeoutMs', min: 1000, max: 120000 },
    ];
    const FIELD_SPECS = [
      ...BOOL_FIELDS.map((f) => boolSpec(f)),
      ...BUDGET_FIELDS.map((f) => numSpec(f, 0, 30)),
      ...SCALAR_FIELDS.map((f) => numSpec(f.key, f.min, f.max)),
      boolSpec('resolveLinks'),
    ];
    const ALL_FIELDS = FIELD_SPECS.map((s) => s.field);

    // ---- 嵌套路径版 SettingsFormModel ----
    // 官方 plan()/sectionValue()/baseValue()/stored() 都按单层 path 写字段；
    // 这里按点号拆路径，其余（stage/baseline/save/subscribe）全部继承官方实现。
    class LocalxngFormModel extends SettingsFormModel {
      pathOf(field) { return field.split('.'); }
      getIn(root, field) {
        let cur = root;
        for (const key of this.pathOf(field)) {
          if (cur === null || typeof cur !== 'object') return void 0;
          cur = cur[key];
        }
        return cur;
      }
      sectionValue(field) { return this.getIn(this.snapshotOf().value, field); }
      baseValue(field) { return this.getIn(this.snapshotOf().base, field); }
      stored(field) {
        let cur = this.snapshotOf().user;
        for (const key of this.pathOf(field)) {
          if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, key)) return false;
          cur = cur[key];
        }
        return true;
      }
      plan() {
        const plan = [];
        for (const [field, staged] of this.staged) {
          const spec = this.spec(field);
          const path = this.pathOf(field);
          if (staged.clear) {
            if (this.stored(field)) plan.push({ field, op: { op: 'unset', path } });
            continue;
          }
          if (staged.text === spec.format(this.sectionValue(field))) continue;
          const write = spec.parse(staged.text);
          if (write === void 0) plan.push({ field });
          else if (write.kind === 'clear') plan.push({ field, op: { op: 'unset', path } });
          else plan.push({ field, op: { op: 'set', path, value: write.value } });
        }
        return plan;
      }
    }

    // ---- 字典 ----
    const DICTS = {
      zh: {
        'section.title': '搜索配置',
        'section.hint': '保存在本机 profile 的 cordis.patch.yml；保存后即时生效（volatile 字段，无需重启）。离开本页时未保存的修改会丢弃。',
        'section.engines': '引擎开关',
        'section.engines.hint': '停用后该引擎不再参与搜索；全部停用 ⇒ provider 不可用。',
        'section.budgets': '单引擎限额',
        'section.budgets.hint': '每窗口真实请求数（0=不限）。留空=回退下方风险分级默认。',
        'section.tiers': '风险分级默认与窗口',
        'section.results': '结果与请求',
        'field.lowRiskPerWindow': '低风险引擎每窗口请求数（1-10）',
        'field.highRiskPerWindow': '高风险引擎每窗口请求数（1-6）',
        'field.budgetWindowMinutes': '限额窗口长度（分钟）',
        'field.maxResults': '每次搜索结果条数上限（1-20）',
        'field.requestTimeoutMs': '单引擎 HTTP 请求超时（毫秒，1000-120000）',
        'field.resolveLinks': '解析引擎跳转链接为真实 URL',
        'badge.overridden': '已覆盖',
        'btn.reset': '恢复默认',
        'btn.save': '保存',
        'btn.saving': '保存中…',
        'msg.loading': '正在加载配置…',
        'msg.unavailable': '配置不可用：该条目未出现在设置清单中。',
        'msg.readonly': '当前配置为只读（被更高优先级层覆盖）。',
        'msg.saveFailed': '保存失败：部署未接受这些值，已保留供你修改。',
        'msg.invalidNumber': '请填数字；留空表示使用默认值。',
        'diag': '诊断',
        'summary.line': '引擎与限额：在详情页配置',
      },
      en: {
        'section.title': 'Search configuration',
        'section.hint': 'Saved to this machine\'s profile cordis.patch.yml; applies immediately (volatile fields, no restart). Unsaved edits are discarded when you leave this page.',
        'section.engines': 'Engines',
        'section.engines.hint': 'Disabled engines are skipped; all disabled ⇒ provider unavailable.',
        'section.budgets': 'Per-engine budgets',
        'section.budgets.hint': 'Real requests per window (0=unlimited). Blank = fall back to the tier defaults below.',
        'section.tiers': 'Tier defaults & window',
        'section.results': 'Results & request',
        'field.lowRiskPerWindow': 'Low-risk engines, requests per window (1-10)',
        'field.highRiskPerWindow': 'High-risk engines, requests per window (1-6)',
        'field.budgetWindowMinutes': 'Budget window length (minutes)',
        'field.maxResults': 'Max results per search (1-20)',
        'field.requestTimeoutMs': 'Per-engine HTTP timeout (ms, 1000-120000)',
        'field.resolveLinks': 'Resolve engine redirect links to real URLs',
        'badge.overridden': 'Overridden',
        'btn.reset': 'Reset to default',
        'btn.save': 'Save',
        'btn.saving': 'Saving…',
        'msg.loading': 'Loading configuration…',
        'msg.unavailable': 'Configuration unavailable: entry missing from the settings inventory.',
        'msg.readonly': 'This configuration is read-only (overridden by a higher-priority layer).',
        'msg.saveFailed': 'The deployment did not accept these values; they were left for you to correct.',
        'msg.invalidNumber': 'Enter a number, or leave blank to use the default.',
        'diag': 'Diagnostics',
        'summary.line': 'Engines & budgets: configurable on the detail page',
      },
    };

    const P = {
      hint: { fontSize: 11, color: 'var(--dsw-alias-label-secondary, #6b7683)', margin: '4px 0' },
    };
    const sectionStyle = {
      marginTop: 14, padding: '10px 12px', borderRadius: 10,
      border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.08))',
      background: 'var(--dsw-alias-bg-layer-1, rgba(0,0,0,.02))',
    };
    const sectionTitle = { fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary, #1f2328)' };
    const labelRowStyle = { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, margin: '4px 0', color: 'var(--dsw-alias-label-primary, #1f2328)' };
    const diagStyle = { fontSize: 10, color: 'var(--dsw-alias-label-secondary, #6b7683)', margin: '2px 0 6px', fontFamily: 'monospace' };

    // ---- 配置表单组件（官方 SettingsForm 外壳 + SettingsValueField 字段）----
    function ConfigSettings(props) {
      const { useLocalxngForm, t, view, edit, resetField, save, discard } = props;
      const state = useLocalxngForm((s) => s);

      // summary 视图：列表卡片上只渲染一行摘要文本（官方同约）。
      if (view === 'summary') {
        return h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary, #6b7683)' } },
          t('summary.line'));
      }

      const labels = {
        unavailable: t('msg.unavailable'),
        readOnly: t('msg.readonly'),
        saveFailed: t('msg.saveFailed'),
        save: t('btn.save'),
        saving: t('btn.saving'),
      };
      const blocked = !state.writable || state.saving;
      const fieldProps = (name) => ({
        id: `localxng-${name.replace('.', '-')}`,
        ...state[name], // {text, overridden, invalid}
        disabled: blocked,
        onEdit: (text) => edit(name, text),
        onReset: () => resetField(name),
      });

      const diag = h('div', { style: diagStyle },
        `${t('diag')}: status=${state.status} writable=${String(state.writable)} rev=${String(state.revision)} dirty=${String(state.dirty)}`);

      const enginesSection = h('div', { style: sectionStyle, key: 'engines' },
        h('div', { style: sectionTitle }, t('section.engines')),
        h('div', { style: P.hint }, t('section.engines.hint')),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 12px', marginTop: 6 } },
          ENGINE_IDS.map((id) => {
            const name = `engines.${id}`;
            return h('label', { key: id, style: labelRowStyle },
              h('input', {
                type: 'checkbox',
                checked: state[name]?.text === 'true',
                disabled: blocked,
                onChange: (e) => edit(name, String(e.target.checked)),
              }),
              h('span', null, ENGINE_LABELS[id]),
              state[name]?.overridden ? h('span', { style: { fontSize: 10, color: 'var(--dsw-alias-label-secondary, #6b7683)' } }, ` (${t('badge.overridden')})`) : null,
            );
          }),
        ),
      );

      const budgetsSection = h('div', { style: sectionStyle, key: 'budgets' },
        h('div', { style: sectionTitle }, t('section.budgets')),
        h('div', { style: P.hint }, t('section.budgets.hint')),
        BUDGET_FIELDS.map((name) => h(SettingsValueField, {
          key: name,
          label: ENGINE_LABELS[name.split('.')[1]] ?? name,
          hint: t('section.budgets.hint'),
          overriddenLabel: t('badge.overridden'),
          resetLabel: t('btn.reset'),
          invalidLabel: t('msg.invalidNumber'),
          numeric: true,
          ...fieldProps(name),
        })),
      );

      const tiersSection = h('div', { style: sectionStyle, key: 'tiers' },
        h('div', { style: sectionTitle }, t('section.tiers')),
        SCALAR_FIELDS.slice(0, 3).map((f) => h(SettingsValueField, {
          key: f.key,
          label: t(`field.${f.key}`),
          overriddenLabel: t('badge.overridden'),
          resetLabel: t('btn.reset'),
          invalidLabel: t('msg.invalidNumber'),
          numeric: true,
          ...fieldProps(f.key),
        })),
      );

      const resultsSection = h('div', { style: sectionStyle, key: 'results' },
        h('div', { style: sectionTitle }, t('section.results')),
        SCALAR_FIELDS.slice(3).map((f) => h(SettingsValueField, {
          key: f.key,
          label: t(`field.${f.key}`),
          overriddenLabel: t('badge.overridden'),
          resetLabel: t('btn.reset'),
          invalidLabel: t('msg.invalidNumber'),
          numeric: true,
          ...fieldProps(f.key),
        })),
        h('label', { key: 'resolveLinks', style: labelRowStyle },
          h('input', {
            type: 'checkbox',
            checked: state['resolveLinks']?.text === 'true',
            disabled: blocked,
            onChange: (e) => edit('resolveLinks', String(e.target.checked)),
          }),
          h('span', null, t('field.resolveLinks')),
          state['resolveLinks']?.overridden ? h('span', { style: { fontSize: 10, color: 'var(--dsw-alias-label-secondary, #6b7683)' } }, ` (${t('badge.overridden')})`) : null,
        ),
      );

      const form = h(SettingsForm, { labels, state, onSave: save, onDiscard: discard },
        enginesSection, budgetsSection, tiersSection, resultsSection);

      return h(React.Fragment, null, diag, form);
    }

    return {
      inject: ['configForms', 'slots', 'locale'],
      apply(ctx) {
        const configForms = ctx.get?.('configForms') ?? ctx.configForms;
        const slots = ctx.get?.('slots') ?? ctx.slots;
        const locale = ctx.get?.('locale') ?? ctx.locale;
        if (!slots?.inject || !slots?.register || !configForms?.get || !SettingsFormModel) return void 0;

        try {
          if (locale?.register) {
            for (const [lang, dict] of Object.entries(DICTS)) locale.register(NS, lang, dict);
          }
        } catch { /* 字典重复注册时忽略 */ }

        const controller = configForms.get(CONFIG_ID);
        const model = new LocalxngFormModel(controller, FIELD_SPECS);
        const store = model.bind(() => ({
          ...model.shell(),
          status: model.snapshotOf().status,
          revision: model.snapshotOf().revision,
          ...Object.fromEntries(ALL_FIELDS.map((f) => [f, model.field(f)])),
        }));
        const injectPayload = () => ({ hooks: { localxngForm: store }, ...model.actions() });

        // whileServed 门控（官方同款）：镜像供给本命名空间后才注册住户。
        const registerBoth = () => {
          const offRow = slots.inject('plugins.row.config', () => slots.register({
            name: 'plugins.row.config',
            key: `${CONFIG_ID}#${CONFIG_ID}`, // rowConfigKey 同式：包名#行id
            locale: NS,
            store,
            inject: injectPayload,
          }, ConfigSettings));
          const offBundle = slots.inject('plugins.bundle.config', () => slots.register({
            name: 'plugins.bundle.config',
            key: CONFIG_ID,
            locale: NS,
            store,
            inject: injectPayload,
          }, ConfigSettings));
          return () => { offRow?.(); offBundle?.(); };
        };

        let unregisterServed;
        try {
          unregisterServed = configForms.whileServed([CONFIG_ID], registerBoth);
        } catch {
          unregisterServed = registerBoth(); // whileServed 不可用时直接注册
        }

        return () => {
          try { unregisterServed?.(); } catch { /* 忽略 */ }
          try { model.dispose(); } catch { /* 忽略 */ }
        };
      },
    };
  },
});