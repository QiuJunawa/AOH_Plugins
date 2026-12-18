/* AI Router 插件
 * - 按已保存的 AI 预设批量派发子任务；每个任务可选择不同预设
 * - preset 为 self/current/active，或省略时，使用当前激活预设
 * - 子任务直接请求对应 OpenAI-compatible 端点；不返回 API Key
 */

const PLUGIN_ID = 'ai-router';
const MAX_TASKS = 8;
const MAX_CONCURRENCY = 4;
const DEFAULT_TIMEOUT_MS = 90000;
const MAX_RESULT_CHARS = 12000;

let lastRun = null;

function cfg() { return AgentAPI.cfg; }

function numOrDefault(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function readProfiles() {
  const raw = cfg().get('profiles');
  const list = Array.isArray(raw) ? raw : [];
  const active = Number(cfg().get('activeProfile'));

  const profiles = list.map((p, i) => ({
    index: i,
    name: String((p && p.name) || '').trim() || ('预设 ' + (i + 1)),
    baseUrl: String((p && p.baseUrl) || cfg().get('baseUrl') || '').trim(),
    apiKey: String((p && p.apiKey) || cfg().get('apiKey') || '').trim(),
    model: String((p && p.model) || cfg().get('model') || '').trim(),
    temperature: numOrDefault(p && p.temperature, numOrDefault(cfg().get('temperature'), 0.3)),
    reasoning: String((p && p.reasoning) || ''),
    maxOut: numOrDefault(p && p.maxOut, 0)
  }));

  if (!profiles.length) {
    profiles.push({
      index: 0,
      name: '当前',
      baseUrl: String(cfg().get('baseUrl') || '').trim(),
      apiKey: String(cfg().get('apiKey') || '').trim(),
      model: String(cfg().get('model') || '').trim(),
      temperature: numOrDefault(cfg().get('temperature'), 0.3),
      reasoning: String(cfg().get('reasoning') || ''),
      maxOut: numOrDefault(cfg().get('maxOut'), 0)
    });
  }

  const activeIndex = Number.isFinite(active) && active >= 0 && active < profiles.length ? active : 0;
  return { profiles, activeIndex };
}

function hostOf(url) {
  const u = String(url || '');
  try { return new URL(u).host; } catch (e) {
    return u.replace(/^https?:\/\//i, '').split('/')[0];
  }
}

function normalizeTask(raw, i) {
  if (typeof raw === 'string') {
    return {
      name: '任务-' + (i + 1),
      task: raw.trim(),
      preset: ''
    };
  }
  const t = raw || {};
  return {
    name: String(t.agent || t.name || t.role || ('任务-' + (i + 1))).slice(0, 24),
    task: String(t.task || t.prompt || t.instruction || t.content || '').trim(),
    preset: String(t.preset || t.profile || t.model || t.target || '').trim()
  };
}

function parseTasks(args) {
  let raw = args && args.tasks;

  if (typeof raw === 'string') {
    const s = raw.trim();
    try { raw = JSON.parse(s); }
    catch (e) { throw new Error('tasks 不是合法 JSON：' + s.slice(0, 200)); }
  }
  if (raw && !Array.isArray(raw) && typeof raw === 'object' && Array.isArray(raw.tasks)) raw = raw.tasks;
  if (raw && !Array.isArray(raw) && typeof raw === 'object') raw = [raw];
  if (!Array.isArray(raw)) raw = [];

  const tasks = raw.map(normalizeTask).filter((t) => t.task);
  if (!tasks.length) {
    throw new Error('tasks 为空。每项形如 {"agent":"调研A","task":"具体任务","preset":"self"}，task 必须自包含。');
  }
  if (tasks.length > MAX_TASKS) {
    throw new Error('一次最多派发 ' + MAX_TASKS + ' 个子任务，当前 ' + tasks.length + ' 个。');
  }
  return tasks;
}

function resolveProfile(preset, profiles, activeIndex) {
  const key = String(preset || '').trim().toLowerCase();
  const selfKeys = ['self', 'current', 'active', 'default', '当前', '自己'];

  if (!key || selfKeys.includes(key)) {
    return { profile: profiles[activeIndex], source: 'self' };
  }

  if (/^\d+$/.test(key)) {
    const idx = Number(key);
    if (idx < 0 || idx >= profiles.length) throw new Error('预设序号越界：' + key);
    return { profile: profiles[idx], source: 'index' };
  }

  const exact = profiles.find((p) => p.name.toLowerCase() === key);
  const hit = exact || profiles.find((p) => p.name.toLowerCase().includes(key));
  if (!hit) throw new Error('未找到匹配预设：' + preset);
  return { profile: hit, source: 'name' };
}

function ensureReady(profile) {
  const missing = [];
  if (!profile.baseUrl) missing.push('baseUrl');
  if (!profile.model) missing.push('model');
  if (missing.length) throw new Error('预设「' + profile.name + '」缺少配置：' + missing.join(' / '));
}

async function callOne(item, profile, context, signal) {
  ensureReady(profile);

  const base = profile.baseUrl.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  if (profile.apiKey) headers['Authorization'] = 'Bearer ' + profile.apiKey;

  const systemParts = [
    '你是 AI Router 插件派发的独立子任务执行者。',
    '只完成本子任务；结论先行，依据明确；不确定就明确写不确定，不要编造。',
    context ? '共享背景：\n' + String(context) : ''
  ].filter(Boolean);

  const messages = [
    { role: 'system', content: systemParts.join('\n') },
    { role: 'user', content: item.task }
  ];

  const body = {
    model: profile.model,
    messages,
    temperature: Number.isFinite(Number(profile.temperature)) ? Number(profile.temperature) : 0.3,
    stream: false
  };
  if (profile.reasoning) body.reasoning_effort = profile.reasoning;
  if (Number(profile.maxOut) > 0) body.max_tokens = Math.min(Number(profile.maxOut), 200000);

  let resp;
  try {
    resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('请求超时或被中止');
    throw new Error('网络请求失败：' + (e && e.message ? e.message : e));
  }

  const rawText = await resp.text();
  let json = null;
  try { json = rawText ? JSON.parse(rawText) : null; } catch (e) { json = null; }

  if (!resp.ok) {
    const detail = (json && json.error && json.error.message) || rawText.slice(0, 300);
    throw new Error('HTTP ' + resp.status + '：' + detail);
  }

  const message = json && json.choices && json.choices[0] && json.choices[0].message;
  if (!message) throw new Error('模型没有返回内容');
  const text = String(message.content || '').trim() || '（无内容）';
  return { text, usage: (json && json.usage) || null, model: profile.model };
}

async function pool(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  const runners = [];

  for (let k = 0; k < Math.min(limit, items.length); k++) {
    runners.push((async () => {
      while (true) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await worker(items[i], i);
      }
    })());
  }
  await Promise.all(runners);
  return out;
}

async function routerDispatch(args, ctx) {
  const tasks = parseTasks(args || {});
  const { profiles, activeIndex } = readProfiles();
  const context = String((args && args.context) || '').trim();

  const targets = tasks.map((t, i) => {
    const r = resolveProfile(t.preset, profiles, activeIndex);
    return Object.assign({}, t, { profile: r.profile, route: r.source, index: i });
  });

  const confirmFn = (ctx && ctx.confirm) || (window.AH && AH.ui && AH.ui.confirm);
  if (typeof confirmFn !== 'function') throw new Error('当前环境没有可用确认框');

  const routeLines = targets.map((t) =>
    '· ' + t.name + ' → ' + (t.profile.name || t.profile.model) + (t.route === 'self' ? '（当前预设）' : '')
  );
  const accepted = await confirmFn({
    title: '批量派发 AI 任务',
    text: '将派发 ' + targets.length + ' 个子任务：\n' + routeLines.join('\n') +
      '\n\n每个任务会按对应预设请求模型，token 消耗随任务数增长。是否继续？',
    rememberKey: 'ai-router-dispatch'
  });
  if (!accepted) return '用户取消了批量派发。';

  const requestedLimit = Number((args && args.concurrency) || MAX_CONCURRENCY);
  const limit = Math.max(1, Math.min(MAX_CONCURRENCY, Number.isFinite(requestedLimit) ? requestedLimit : MAX_CONCURRENCY, targets.length));

  const run = {
    started: Date.now(),
    done: false,
    ms: 0,
    limit,
    states: targets.map((t) => ({
      name: t.name,
      route: t.profile.name || t.profile.model,
      status: 'pending',
      ms: 0,
      text: '',
      error: ''
    })),
    results: []
  };
  lastRun = run;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

  try {
    const results = await pool(targets, limit, async (item, i) => {
      const state = run.states[i];
      state.status = 'working';
      const t0 = Date.now();
      try {
        const r = await callOne(item, item.profile, context, controller.signal);
        state.status = 'done';
        state.ms = Date.now() - t0;
        state.text = r.text;
        state.usage = r.usage;
        return { name: item.name, ok: true, text: r.text, ms: state.ms, model: r.model, usage: r.usage };
      } catch (e) {
        state.status = 'error';
        state.ms = Date.now() - t0;
        state.error = String(e && e.message ? e.message : e);
        return { name: item.name, ok: false, error: state.error, ms: state.ms, model: item.profile.model };
      }
    });
    run.results = results;
  } finally {
    clearTimeout(timer);
    run.done = true;
    run.ms = Date.now() - run.started;
  }

  const okCount = run.results.filter((r) => r.ok).length;
  const body = run.results.map((r, i) => {
    const state = run.states[i];
    const head = '─── [' + (i + 1) + '] ' + r.name + ' → ' + r.model + ' ' +
      (r.ok ? ('✓ ' + (r.ms / 1000).toFixed(1) + 's') : ('✗ ' + r.error)) + ' ───';
    const text = r.ok ? String(r.text || '') : '';
    return head + '\n' + (text.length > MAX_RESULT_CHARS
      ? text.slice(0, MAX_RESULT_CHARS) + '\n……（结果已截断）'
      : text || '（无内容）');
  }).join('\n\n');

  return [
    'AI Router：' + run.results.length + ' 个子任务完成（成功 ' + okCount + '/' + run.results.length +
    '，总耗时 ' + (run.ms / 1000).toFixed(1) + 's，' + limit + ' 路并发）',
    '',
    body,
    '',
    '提示：以上是各预设独立结论，可能重复或矛盾；请先核对、合并后再回答用户，不要直接堆叠原始结果。'
  ].join('\n');
}

function routerListProfiles() {
  const { profiles, activeIndex } = readProfiles();
  const lines = profiles.map((p, i) => {
    const ready = p.baseUrl && p.model;
    return '- ' + i + (i === activeIndex ? '（当前）' : '') + ' · ' + p.name +
      ' · ' + (p.model || '未填模型') + ' · ' + (hostOf(p.baseUrl) || '未填端点') +
      ' · ' + (ready ? '已配置' : '缺少配置');
  });
  return '可用 AI 预设：\n' + lines.join('\n') +
    '\n\npreset 可填 self/current/active、序号或预设名；省略时走当前预设。返回结果不包含 API Key。';
}

function routerStatus() {
  if (!lastRun) return 'AI Router 当前没有运行记录。';
  const head = 'AI Router：' + (lastRun.done ? '已结束（总耗时 ' + (lastRun.ms / 1000).toFixed(1) + 's）' : '运行中…');
  const lines = lastRun.states.map((s, i) => {
    const status = s.status === 'working' ? '运行中' : s.status === 'done' ? '完成 ' + (s.ms / 1000).toFixed(1) + 's' : s.status === 'error' ? '失败' : '排队';
    return '[' + (i + 1) + '] ' + s.name + ' → ' + s.route + ' — ' + status;
  });
  return head + '\n' + lines.join('\n');
}

AgentAPI.defineTool('router_list_profiles', {
  description: '列出当前保存的 AI 预设、当前激活项与配置完整度；供 router_dispatch 选择路由目标。不返回 API Key。',
  parameters: { type: 'object', properties: {} }
}, () => routerListProfiles());

AgentAPI.defineTool('router_dispatch', {
  description: '批量派发子任务到指定 AI 预设。每个任务可独立选择 preset；self/current/active 或省略表示当前预设。任务并行执行，返回各自模型与结论。适合多模型并行调研、多方案并行设计、分章节并行写作。',
  parameters: {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        description: '子任务列表，建议 2~4 个，最多 ' + MAX_TASKS + ' 个',
        items: {
          type: 'object',
          properties: {
            agent: { type: 'string', description: '任务代号，便于区分' },
            task: { type: 'string', description: '该子任务要完成的具体任务，必须自包含' },
            preset: { type: 'string', description: '目标预设：self/current/active、序号或预设名；省略时走当前预设' }
          },
          required: ['task']
        }
      },
      context: { type: 'string', description: '可选，共享背景：目标、约束、已知结论或关键文件路径，会注入每个子任务' },
      concurrency: { type: 'integer', description: '可选，同时运行数量，1~' + MAX_CONCURRENCY }
    },
    required: ['tasks']
  }
}, (args, ctx) => routerDispatch(args || {}, ctx));

AgentAPI.defineTool('router_status', {
  description: '查看最近一批 AI Router 子任务的状态（排队 / 运行中 / 完成 / 失败）与耗时。无参数。',
  parameters: { type: 'object', properties: {} }
}, () => routerStatus());

onUnload(() => { lastRun = null; });

AgentAPI.toast('ai-router 插件已加载');
