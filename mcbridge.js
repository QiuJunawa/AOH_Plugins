/* mcbridge · AOH 插件 ↔ NeoForge Java 模组本地桥接
 *
 * 这个插件只通过 HTTP/JSON 调用 Java 模组内嵌的桥接服务，不修改宿主 index.html。
 * 默认连接本机：http://127.0.0.1:25580；局域网或 Token 在 mcbridge_config 工具中配置。
 */

const DEFAULTS = {
  baseUrl: 'http://127.0.0.1:25580',
  token: '',
  timeoutMs: 5000
};

const CONFIG_PATH = '/mcbridge/config.json';
const bridgeCfg = {
  baseUrl: DEFAULTS.baseUrl,
  token: DEFAULTS.token,
  timeoutMs: DEFAULTS.timeoutMs,
  pairId: '',
  nonce: '',
  hint: '',
  sessionToken: '',
  pairedAt: ''
};

const runtime = (AgentAPI && AgentAPI.runtime) || {};
const fallbackParams = new URLSearchParams(location.search);
const pickRuntime = (key, fallbackKey) => {
  if (runtime[key] != null && runtime[key] !== '') return String(runtime[key]);
  return fallbackParams.get(fallbackKey) || '';
};
const environment = {
  inGame: runtime.inGame != null ? !!runtime.inGame : fallbackParams.get('mcbridge') === '1',
  realHost: runtime.realHost != null ? !!runtime.realHost : fallbackParams.get('real_host') === '1',
  side: pickRuntime('side', 'side'),
  hostOs: pickRuntime('hostOs', 'host_os'),
  gameVersion: pickRuntime('gameVersion', 'game_version'),
  modVersion: pickRuntime('modVersion', 'mod_version'),
  layout: pickRuntime('layout', 'layout') || 'panel',
  session: pickRuntime('session', 'session'),
  pair: pickRuntime('pair', 'pair'),
  hint: pickRuntime('hint', 'hint'),
  bridge: pickRuntime('bridge', 'bridge'),
  snapshot: null
};

function clampTimeout(value) {
  return Math.max(500, Math.min(120000, Number(value) || DEFAULTS.timeoutMs));
}

function normalizeBaseUrl(raw) {
  let value = String(raw || DEFAULTS.baseUrl).trim();
  if (value && !/^https?:\/\//i.test(value)) value = 'http://' + value;
  return value.replace(/\/+$/, '');
}

function bridgeConfig() {
  return {
    baseUrl: normalizeBaseUrl(bridgeCfg.baseUrl || DEFAULTS.baseUrl),
    token: String(bridgeCfg.token || ''),
    sessionToken: String(bridgeCfg.sessionToken || ''),
    timeoutMs: clampTimeout(bridgeCfg.timeoutMs)
  };
}

async function loadStoredConfig() {
  try {
    const raw = AgentAPI.VFS && await AgentAPI.VFS.read(CONFIG_PATH);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed.baseUrl) bridgeCfg.baseUrl = String(parsed.baseUrl);
    if (parsed.token != null) bridgeCfg.token = String(parsed.token);
    if (parsed.timeoutMs != null) bridgeCfg.timeoutMs = clampTimeout(parsed.timeoutMs);
    if (parsed.pairId != null) bridgeCfg.pairId = String(parsed.pairId);
    if (parsed.nonce != null) bridgeCfg.nonce = String(parsed.nonce);
    if (parsed.hint != null) bridgeCfg.hint = String(parsed.hint);
    if (parsed.sessionToken != null) bridgeCfg.sessionToken = String(parsed.sessionToken);
    if (parsed.pairedAt != null) bridgeCfg.pairedAt = String(parsed.pairedAt);
  } catch (e) {
    // 配置损坏或 VFS 不可用时保留默认值。
  }
}

async function persistConfig(ctx) {
  const vfs = (ctx && ctx.VFS) || AgentAPI.VFS;
  if (vfs && typeof vfs.write === 'function') {
    await vfs.write(CONFIG_PATH, JSON.stringify(bridgeCfg, null, 2));
  }
}

const REQUESTED_CAPABILITIES = [
  'host_fs', 'host_cmd',
  'state', 'players', 'nearby_entities', 'block_at',
  'chat', 'command', 'look', 'jump', 'attack', 'break_block', 'use', 'hotbar_slot'
];

function activeProfile() {
  const cfgData = (AgentAPI.cfg && AgentAPI.cfg.data) || {};
  return {
    baseUrl: String(cfgData.baseUrl || '').trim(),
    apiKey: String(cfgData.apiKey || '').trim(),
    model: String(cfgData.model || '').trim(),
    temperature: Number(cfgData.temperature != null ? cfgData.temperature : 0.3)
  };
}

async function startPairing() {
  if (!bridgeCfg.pairId) {
    const started = await bridgeFetch('POST', '/auth/start', {
      id: 'aoh-mcbridge',
      name: 'AOH mcbridge',
      capabilities: REQUESTED_CAPABILITIES
    });
    bridgeCfg.pairId = String(started.pairId || '');
    bridgeCfg.nonce = String(started.nonce || '');
    if (started.expiresAt) bridgeCfg.hint = String(started.expiresAt);
    await persistConfig();
  }
  return { pairId: bridgeCfg.pairId, nonce: bridgeCfg.nonce };
}

async function verifyPairing(code) {
  const verified = await bridgeFetch('POST', '/auth/verify', {
    pairId: bridgeCfg.pairId,
    nonce: bridgeCfg.nonce,
    code: String(code || '').trim()
  });
  bridgeCfg.sessionToken = String(verified.sessionToken || '');
  bridgeCfg.pairedAt = String(verified.expiresAt || '');
  await persistConfig();
  return verified;
}

async function pushActiveCredential() {
  return await bridgeFetch('POST', '/ai/credential', activeProfile());
}

async function completePairing(args) {
  let code = args && args.code != null ? String(args.code).trim() : '';
  if (!code) {
    const promptInput = AgentAPI.prompt || (typeof prompt === 'function' ? prompt : null);
    if (!promptInput) throw new Error('当前页面不支持输入配对码，请在模组命令中查看状态。');
    code = String(promptInput(`输入游戏内 /ai pair 显示的 6 位配对码${bridgeCfg.hint ? `（提示：${bridgeCfg.hint}）` : ''}：`) || '').trim();
  }
  if (!code) return '已取消配对。';

  await startPairing();
  const verified = await verifyPairing(code);
  await pushActiveCredential();
  return JSON.stringify({
    paired: true,
    id: verified.id,
    name: verified.name,
    capabilities: verified.capabilities,
    note: '会话 Token 已缓存；游戏重启后需重新配对。'
  }, null, 2);
}

loadStoredConfig();
if (environment.bridge) bridgeCfg.baseUrl = normalizeBaseUrl(environment.bridge);
if (environment.pair) bridgeCfg.pairId = environment.pair;
if (environment.hint) bridgeCfg.hint = environment.hint;

function authHeaders(c) {
  const headers = { Accept: 'application/json' };
  if (c.sessionToken) {
    headers.Authorization = 'Bearer ' + c.sessionToken;
  } else if (c.token) {
    headers.Authorization = 'Bearer ' + c.token;
  }
  return headers;
}

async function readError(resp) {
  const contentType = resp.headers.get('content-type') || '';
  if (contentType.includes('json')) {
    try {
      const body = await resp.json();
      return body.error || ('HTTP ' + resp.status);
    } catch (e) {
      // Fall through to plain HTTP status.
    }
  }
  return 'HTTP ' + resp.status;
}

function normalizeArgs(args) {
  const value = args && args.args;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value;
  }
  return {};
}

function toolArgs(args) {
  return args && typeof args === 'object' && !Array.isArray(args) ? args : {};
}

async function bridgeFetch(method, path, body, unavailableAsResult) {
  const c = bridgeConfig();
  const headers = authHeaders(c);
  let payload;

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), c.timeoutMs);
  let resp;
  try {
    resp = await fetch(c.baseUrl + path, {
      method: method,
      headers: headers,
      body: payload,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }

  if (!resp.ok) {
    if (resp.status === 401 && c.sessionToken) {
      bridgeCfg.sessionToken = '';
      persistConfig().catch(() => {});
    }
    if (unavailableAsResult && resp.status === 501) {
      try {
        return await resp.json();
      } catch (e) {
        return { available: false, status: 501 };
      }
    }
    throw new Error(await readError(resp));
  }

  if (path === '/screenshot') {
    const blob = await resp.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('截图读取失败'));
      reader.readAsDataURL(blob);
    });
    return {
      available: true,
      contentType: resp.headers.get('content-type') || 'image/png',
      size: blob.size,
      dataUrl: dataUrl
    };
  }

  return await resp.json();
}

const HOST_TOOLS = [
  ['mcbridge_host_list_files', 'list_files', '列出 Agent 工作区一级文件与目录。', {
    path: { type: 'string', description: '工作区相对路径；默认根目录。' }
  }, []],
  ['mcbridge_host_read_file', 'read_file', '读取工作区内 UTF-8 文本文件，可按行偏移和行数截取。', {
    path: { type: 'string', description: '文件路径。' },
    offset: { type: 'integer', description: '1 起始行号；默认 1。' },
    limit: { type: 'integer', description: '最大行数；默认 200。' }
  }, ['path']],
  ['mcbridge_host_write_file', 'write_file', '创建或覆盖工作区内 UTF-8 文本文件。', {
    path: { type: 'string', description: '文件路径。' },
    content: { type: 'string', description: '完整文件内容。' }
  }, ['path', 'content']],
  ['mcbridge_host_append_file', 'append_file', '向工作区内现有文件追加 UTF-8 文本。', {
    path: { type: 'string', description: '文件路径。' },
    content: { type: 'string', description: '追加文本。' }
  }, ['path', 'content']],
  ['mcbridge_host_edit_file', 'edit_file', '在工作区文本文件中替换第一处精确字面量。', {
    path: { type: 'string', description: '文件路径。' },
    old: { type: 'string', description: '待替换的精确文本。' },
    new: { type: 'string', description: '替换文本。' }
  }, ['path', 'old', 'new']],
  ['mcbridge_host_create_dir', 'create_dir', '创建目录及缺失的父目录。', {
    path: { type: 'string', description: '目录路径。' }
  }, ['path']],
  ['mcbridge_host_move_path', 'move_path', '在允许路径内移动或重命名文件/目录。', {
    from: { type: 'string', description: '源路径。' },
    to: { type: 'string', description: '目标路径。' }
  }, ['from', 'to']],
  ['mcbridge_host_delete_path', 'delete_path', '删除文件或目录；目录递归删除。', {
    path: { type: 'string', description: '待删除路径。' }
  }, ['path']],
  ['mcbridge_host_search_files', 'search_files', '按文件名子串和可选内容子串搜索工作区文件。', {
    name: { type: 'string', description: '文件名子串；可选。' },
    content: { type: 'string', description: '区分大小写的内容子串；可选。' },
    limit: { type: 'integer', description: '最大结果数；默认 50。' }
  }, []],
  ['mcbridge_host_run_cmd', 'run_cmd', '运行宿主终端命令并捕获输出；Windows 用 cmd.exe，Linux/macOS 用系统 shell；受模组终端策略、超时和输出截断约束。', {
    command: { type: 'string', description: '终端/shell 命令文本。' },
    cwd: { type: 'string', description: '可选工作目录。' },
    timeout_sec: { type: 'integer', description: '可选超时秒数；默认 30，上限 120。' }
  }, ['command']]
];

function registerHostTools(snapshot) {
  if (!snapshot || !snapshot.realHost) return;
  for (const [toolName, modTool, description, properties, required] of HOST_TOOLS) {
    AgentAPI.defineTool(toolName, {
      description: description,
      parameters: { type: 'object', properties: properties, required: required }
    }, async (args) => {
      const response = await bridgeFetch('POST', '/agent/tool', {
        tool: modTool,
        args: toolArgs(args)
      });
      return response.result;
    });
  }
}

async function refreshEnvironment() {
  const layout = environment.layout;
  try {
    const snapshot = await bridgeFetch('GET', '/agent/environment?layout=' + encodeURIComponent(layout));
    environment.snapshot = snapshot;
    environment.realHost = environment.realHost && !!snapshot.realHost;
  } catch (e) {
    environment.snapshot = { realHost: false, error: String(e) };
    environment.realHost = false;
    return;
  }

  if (!environment.realHost) return;
  const markerKey = 'mcbridge:hostToolsLoaded';
  const alreadyReloaded = localStorage.getItem(markerKey) === '1';
  if (!alreadyReloaded && typeof AgentAPI.reloadPlugin === 'function') {
    localStorage.setItem(markerKey, '1');
    await AgentAPI.reloadPlugin();
    return;
  }
  registerHostTools(environment.snapshot);
}

refreshEnvironment();

AgentAPI.defineTool('mcbridge_health', {
  description: '检查 Java 桥接模组是否在线、HTTP 端口是否可访问。用户询问 MC 模组连接状态时先用。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return await bridgeFetch('GET', '/health');
});

AgentAPI.defineTool('mcbridge_info', {
  description: '读取 Java 桥接端信息：客户端/服务端、可用状态、监听模式、端口和工具清单。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return await bridgeFetch('GET', '/info');
});

AgentAPI.defineTool('mcbridge_pair_status', {
  description: '查看 mcbridge 配对状态、桥接地址和已授权能力；不返回会话 Token 原文。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  const info = await bridgeFetch('GET', '/info');
  const cfg = bridgeConfig();
  return JSON.stringify({
    paired: !!cfg.sessionToken,
    baseUrl: cfg.baseUrl,
    caller: info.caller || null,
    available: !!info.available,
    side: info.side,
    sessionCached: !!cfg.sessionToken,
    note: '未配对时先调用 mcbridge_pair 输入游戏内显示的配对码。'
  }, null, 2);
});

AgentAPI.defineTool('mcbridge_pair', {
  description: '与 mcbridge 模组完成配对。无 code 时弹出输入框；配对成功后把当前 AI 预设推送到模组。',
  parameters: {
    type: 'object',
    properties: {
      code: { type: 'string', description: '可选：游戏内 /ai pair 显示的 6 位配对码。' }
    }
  }
}, async (args) => completePairing(args));

AgentAPI.defineTool('mcbridge_plugins', {
  description: '读取 Java 模组已登记的插件身份清单；响应不包含 Token 原文。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return await bridgeFetch('GET', '/plugins');
});

AgentAPI.defineTool('mcbridge_state', {
  description: '读取游戏状态快照：玩家位置、生命、饥饿、维度、背包、准星目标等；客户端与服务端返回字段不同。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return await bridgeFetch('GET', '/state');
});

AgentAPI.defineTool('mcbridge_players', {
  description: '读取当前在线或客户端可见玩家列表。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return await bridgeFetch('GET', '/players');
});

AgentAPI.defineTool('mcbridge_screenshot', {
  description: '获取客户端 PNG 截图。服务端没有帧缓冲时模组返回不可用；截图 Base64 会尽量写入 VFS，避免把大图塞进模型上下文。',
  parameters: { type: 'object', properties: {} }
}, async (args, ctx) => {
  const shot = await bridgeFetch('GET', '/screenshot', undefined, true);
  if (shot.ok === false || !shot.available) {
    return { available: false, reason: shot.error || 'Screenshot is not available on this side.' };
  }

  const dataUrl = String(shot.dataUrl || '');
  const base64 = dataUrl.split(',')[1] || '';
  const vfs = ctx && ctx.VFS;

  if (base64 && vfs && typeof vfs.writeFile === 'function') {
    const stamp = new Date().toISOString().replace(/[^0-9]/g, '');
    const path = '/mcbridge/screenshot-' + stamp + '.b64';
    await vfs.writeFile(path, base64);
    return {
      saved: path,
      size: shot.size,
      contentType: shot.contentType,
      note: 'Base64 PNG 已写入 VFS，需解码为 .png；dataUrl 未回传模型以节省上下文。'
    };
  }

  return {
    size: shot.size,
    contentType: shot.contentType,
    dataUrl: dataUrl.slice(0, 4096),
    truncated: dataUrl.length > 4096
  };
});

AgentAPI.defineTool('mcbridge_action', {
  description: '调用 Java 模组桥接动作。客户端动作：chat、command、look、jump、attack、break_block、use、hotbar_slot、nearby_entities、block_at；服务端动作：command、say、nearby_entities、block_at。',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        description: '动作名，如 chat、command、look、jump、attack、break_block、use、hotbar_slot、nearby_entities、block_at'
      },
      args: {
        type: 'object',
        description: '动作参数对象，按动作名传入；例如 {"message":"hello"} 或 {"slot":2}'
      }
    },
    required: ['action']
  }
}, async (args) => {
  const action = String((args && args.action) || '').trim();
  if (!action) {
    throw new Error('action 不能为空');
  }
  return await bridgeFetch('POST', '/action', { action: action, args: normalizeArgs(args) });
});

AgentAPI.defineTool('mcbridge_register', {
  description: '在 Java 模组中登记或更新 AOH 插件身份、独立 Token 与动作能力清单。响应不回显 Token 原文。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '插件稳定标识，如 aoh-mcbridge' },
      name: { type: 'string', description: '插件显示名称' },
      token: { type: 'string', description: '插件独立 Bearer Token；留空则不更新现有 Token' },
      trusted: { type: 'boolean', description: '是否标记为可信插件' },
      capabilities: { type: 'array', items: { type: 'string' }, description: '允许调用的动作名清单' },
      note: { type: 'string', description: '备注信息' }
    },
    required: ['id']
  }
}, async (args) => {
  const id = String((args && args.id) || '').trim();
  if (!id) {
    throw new Error('插件 id 不能为空');
  }
  const capabilities = Array.isArray(args && args.capabilities)
    ? args.capabilities.map(item => String(item))
    : [];
  return await bridgeFetch('POST', '/plugins/register', {
    id: id,
    name: String((args && args.name) || id),
    token: String((args && args.token) || ''),
    trusted: !!(args && args.trusted),
    capabilities: capabilities,
    note: String((args && args.note) || '')
  });
});

AgentAPI.defineTool('mcbridge_agent_status', {
  description: '读取游戏内 Agent 的运行状态、模型来源、消息/工具计数与当前 FS/CMD 模式；响应不包含 API Key。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return await bridgeFetch('GET', '/agent/status');
});

AgentAPI.defineTool('mcbridge_sync_credential', {
  description: '把 AOH 当前激活的 LLM 预设推送到 mcbridge 模组，供游戏内 /ai Agent 使用；响应不回传 Key 原文。',
  parameters: {
    type: 'object',
    properties: {
      baseUrl: { type: 'string', description: '可选覆盖 API Base URL；不传则使用当前 AOH 预设。' },
      apiKey: { type: 'string', description: '可选覆盖 API Key；不传则使用当前 AOH 预设。' },
      model: { type: 'string', description: '可选覆盖模型名；不传则使用当前 AOH 预设。' },
      temperature: { type: 'number', description: '可选覆盖采样温度。' }
    }
  }
}, async (args, ctx) => {
  const cfg = (ctx && ctx.cfg) || {};
  const body = {
    baseUrl: String((args && args.baseUrl) || cfg.baseUrl || '').trim(),
    apiKey: String((args && args.apiKey) != null ? args.apiKey : cfg.apiKey || ''),
    model: String((args && args.model) || cfg.model || '').trim(),
    temperature: Number((args && args.temperature != null) ? args.temperature : (cfg.temperature ?? 0.3))
  };
  return await bridgeFetch('POST', '/ai/credential', body);
});

AgentAPI.defineTool('mcbridge_config', {
  description: '读取或保存 Java 桥接模组的本地端点地址、Bearer Token 与请求超时。返回结果不显示 Token 原文。',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: '桥接 HTTP 地址，如 http://127.0.0.1:25580 或 http://192.168.1.10:25580'
      },
      token: {
        type: 'string',
        description: 'Bearer Token；传入空字符串表示清空。不提供此字段时不修改。'
      },
      timeout_ms: {
        type: 'number',
        description: '请求超时毫秒，默认 5000，范围 500~120000'
      }
    }
  }
}, async (args, ctx) => {
  if (args && args.url != null) {
    bridgeCfg.baseUrl = String(args.url).trim().replace(/\/+$/, '') || DEFAULTS.baseUrl;
  }
  if (args && args.token != null) {
    bridgeCfg.token = String(args.token);
  }
  if (args && args.timeout_ms != null) {
    bridgeCfg.timeoutMs = clampTimeout(args.timeout_ms);
  }

  await persistConfig(ctx);

  const current = bridgeConfig();
  return {
    baseUrl: current.baseUrl,
    tokenConfigured: !!current.token,
    timeoutMs: current.timeoutMs,
    configPath: CONFIG_PATH
  };
});

AgentAPI.defineTool('mcbridge_connection', {
  description: '查询 mcbridge 模组桥接连接快照：绑定模式、监听地址、端口、CORS、主 Token 是否已配置、局域网地址、游戏侧状态与调用者身份。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return await bridgeFetch('GET', '/bridge/connection');
});

AgentAPI.defineTool('mcbridge_apply_connection', {
  description: '修改 mcbridge 模组服务端绑定并重启桥接服务；仅回环调用者或主 Token 可操作。局域网模式下非回环设备必须携带有效 Token。',
  parameters: {
    type: 'object',
    properties: {
      bindMode: { type: 'string', description: 'LOOPBACK 仅本机；LAN 绑定 0.0.0.0 供局域网访问。' },
      port: { type: 'number', description: '服务端口，范围 1~65535；缺省保留当前端口。' },
      token: { type: 'string', description: '主 Bearer Token；留空表示不修改。' },
      allowCors: { type: 'boolean', description: '是否允许浏览器跨域调用。' }
    }
  }
}, async (args) => {
  const body = {};
  if (args && args.bindMode != null) {
    body.bindMode = String(args.bindMode).trim();
  }
  if (args && args.port != null) {
    const port = Number(args.port);
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      throw new Error('端口必须在 1 到 65535 之间');
    }
    body.port = port;
  }
  if (args && args.token != null) {
    body.token = String(args.token).trim();
  }
  if (args && args.allowCors != null) {
    body.allowCors = !!args.allowCors;
  }
  return await bridgeFetch('POST', '/bridge/connection', body);
});

AgentAPI.toast('mcbridge 插件已加载：已注册 Java 模组桥接工具');
