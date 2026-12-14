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
  chat: null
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
  bridge: pickRuntime('bridge', 'bridge'),
  vision: runtime.vision != null ? !!runtime.vision : fallbackParams.get('vision') === '1',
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
    if (parsed.chat && typeof parsed.chat === 'object') bridgeCfg.chat = parsed.chat;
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

function activeProfile() {
  const cfgData = (AgentAPI.cfg && AgentAPI.cfg.data) || {};
  return {
    baseUrl: String(cfgData.baseUrl || '').trim(),
    apiKey: String(cfgData.apiKey || '').trim(),
    model: String(cfgData.model || '').trim(),
    temperature: Number(cfgData.temperature != null ? cfgData.temperature : 0.3)
  };
}

loadStoredConfig();
if (environment.bridge) bridgeCfg.baseUrl = normalizeBaseUrl(environment.bridge);

function authHeaders(c) {
  const headers = { Accept: 'application/json' };
  if (c.token) {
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

function asToolResult(value) {
  if (value == null) return '（无返回）';
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.message;
  try {
    return JSON.stringify(value, null, 2);
  } catch (e) {
    return String(value);
  }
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
    if (unavailableAsResult && resp.status === 501) {
      try {
        return await resp.json();
      } catch (e) {
        return { available: false, status: 501 };
      }
    }
    throw new Error(await readError(resp));
  }

  if (path === '/screenshot' || path.startsWith('/frame')) {
    const blob = await resp.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('截图读取失败'));
      reader.readAsDataURL(blob);
    });
    return {
      available: true,
      contentType: resp.headers.get('content-type') || 'image/jpeg',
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
      return asToolResult(response.result);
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
  return asToolResult(await bridgeFetch('GET', '/health'));
});

AgentAPI.defineTool('mcbridge_info', {
  description: '读取 Java 桥接端信息：客户端/服务端、可用状态、监听模式、端口和工具清单。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return asToolResult(await bridgeFetch('GET', '/info'));
});

AgentAPI.defineTool('mcbridge_state', {
  description: '读取游戏状态快照：玩家位置、生命、饥饿、维度、背包、准星目标等；客户端与服务端返回字段不同。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return asToolResult(await bridgeFetch('GET', '/state'));
});

AgentAPI.defineTool('mcbridge_overlay_state', {
  description: '读取不经过聊天网络通道的客户端界面元素：Actionbar、标题/字幕、Toast 通知和本地聊天条目；这些内容单独返回，不混入聊天历史。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return asToolResult(await bridgeFetch('GET', '/ui/state'));
});

AgentAPI.defineTool('mcbridge_players', {
  description: '读取当前在线或客户端可见玩家列表。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return asToolResult(await bridgeFetch('GET', '/players'));
});

AgentAPI.defineTool('mcbridge_screenshot', {
  description: '获取客户端 PNG 截图。只有宿主/模型支持视觉输入时截图才能被 AI 直接查看；服务端无帧缓冲时模组返回不可用。Base64 会尽量写入 VFS，避免大图塞进模型上下文。',
  parameters: { type: 'object', properties: {} }
}, async (args, ctx) => {
  const shot = await bridgeFetch('GET', '/screenshot', undefined, true);
  if (shot.ok === false || !shot.available) {
    return asToolResult({ available: false, reason: shot.error || 'Screenshot is not available on this side.' });
  }

  const dataUrl = String(shot.dataUrl || '');
  const base64 = dataUrl.split(',')[1] || '';
  const vfs = ctx && ctx.VFS;
  const visionSupported = environment.vision;
  const visionNote = visionSupported
    ? 'Base64 PNG 已写入 VFS，需解码为 .png；当前宿主已声明视觉输入支持。'
    : '当前宿主/模型未声明视觉输入支持，模型不能直接查看截图；需在支持图片输入的宿主中打开 VFS 图片。';

  if (base64 && vfs && typeof vfs.writeFile === 'function') {
    const stamp = new Date().toISOString().replace(/[^0-9]/g, '');
    const path = '/mcbridge/screenshot-' + stamp + '.b64';
    await vfs.writeFile(path, base64);
    return asToolResult({
      saved: path,
      size: shot.size,
      contentType: shot.contentType,
      visionSupported,
      note: visionNote
    });
  }

  return asToolResult({
    size: shot.size,
    contentType: shot.contentType,
    visionSupported,
    dataUrl: dataUrl.slice(0, 4096),
    truncated: dataUrl.length > 4096,
    note: visionNote
  });
});

AgentAPI.defineTool('mcbridge_remote_config', {
  description: '读取或保存远端画面预览与输入注入配置：远程输入总开关、轮询间隔、缩放、JPEG 质量。',
  parameters: {
    type: 'object',
    properties: {
      remoteInputEnabled: { type: 'boolean', description: '是否允许远端按键/文本注入。' },
      framePollIntervalMs: { type: 'integer', description: '面板画面轮询间隔毫秒，100~5000。' },
      frameScale: { type: 'number', description: '画面缩放，0.25~1.0。' },
      frameJpegQuality: { type: 'number', description: 'JPEG 质量，0.3~0.95。' }
    }
  }
}, async (args) => {
  const has = args && Object.keys(args).some((k) => args[k] != null);
  if (has) {
    return asToolResult(await bridgeFetch('POST', '/remote/config', args));
  }
  return asToolResult(await bridgeFetch('GET', '/remote/config'));
});

AgentAPI.defineTool('mcbridge_remote_key', {
  description: '向游戏客户端注入按键。动作键：forward/back/left/right/jump/sneak/sprint/attack/use/inventory/drop/chat/command/pick_item/swap_offhand/player_list/toggle_perspective/fullscreen；编辑键：escape/tab/enter/backspace/space/left_shift/right_shift/left_ctrl/right_ctrl/left_alt/right_alt/left/right/up/down/caps_lock；单字符字母数字直接传字符。state: down/up/tap。',
  parameters: {
    type: 'object',
    properties: {
      key: { type: 'string', description: '按键名或单字符。' },
      state: { type: 'string', description: 'down / up / tap，默认 tap。' },
      modifiers: { type: 'integer', description: '修饰键位掩码，默认 0。' }
    },
    required: ['key']
  }
}, async (args) => {
  return asToolResult(await bridgeFetch('POST', '/input/key', {
    key: String((args && args.key) || ''),
    state: String((args && args.state) || 'tap'),
    modifiers: Number((args && args.modifiers) || 0)
  }));
});

AgentAPI.defineTool('mcbridge_remote_type', {
  description: '向当前聚焦的游戏输入框逐字符注入文本；无聚焦界面时不可用。',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '要输入的文本。' }
    },
    required: ['text']
  }
}, async (args) => {
  return asToolResult(await bridgeFetch('POST', '/input/type', { text: String((args && args.text) || '') }));
});

AgentAPI.defineTool('mcbridge_remote_mouse', {
  description: '向游戏客户端注入鼠标按键。button: 0 左键攻击 / 1 右键使用 / 2 中键拾取；state: down/up/tap。',
  parameters: {
    type: 'object',
    properties: {
      button: { type: 'integer', description: '鼠标按键：0 左，1 右，2 中。' },
      state: { type: 'string', description: 'down / up / tap，默认 tap。' },
      modifiers: { type: 'integer', description: '修饰键位掩码，默认 0。' }
    },
    required: ['button']
  }
}, async (args) => {
  return asToolResult(await bridgeFetch('POST', '/input/mouse', {
    button: Number((args && args.button) ?? 0),
    state: String((args && args.state) || 'tap'),
    modifiers: Number((args && args.modifiers) || 0)
  }));
});

AgentAPI.defineTool('mcbridge_remote_look', {
  description: '按视角增量转动玩家视角，dx/dy 为相对增量；用于摇杆或拖动画面转视角。',
  parameters: {
    type: 'object',
    properties: {
      dx: { type: 'number', description: '水平视角增量，正方向向右。' },
      dy: { type: 'number', description: '垂直视角增量，正方向向下。' }
    },
    required: ['dx', 'dy']
  }
}, async (args) => {
  return asToolResult(await bridgeFetch('POST', '/input/look', {
    dx: Number((args && args.dx) ?? 0),
    dy: Number((args && args.dy) ?? 0)
  }));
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
  return asToolResult(await bridgeFetch('POST', '/action', { action: action, args: normalizeArgs(args) }));
});

AgentAPI.defineTool('mcbridge_agent_status', {
  description: '读取游戏内 Agent 的运行状态、模型来源、消息/工具计数与当前 FS/CMD 模式；响应不包含 API Key。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return asToolResult(await bridgeFetch('GET', '/agent/status'));
});

AgentAPI.defineTool('mcbridge_sync_credential', {
  description: '把 AOH 当前激活的 LLM 预设推送到 mcbridge 模组，供内置 Agent 运行时使用；响应不回传 Key 原文。',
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
  return asToolResult(await bridgeFetch('POST', '/ai/credential', body));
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
  return asToolResult({
    baseUrl: current.baseUrl,
    tokenConfigured: !!current.token,
    timeoutMs: current.timeoutMs,
    configPath: CONFIG_PATH
  });
});

AgentAPI.defineTool('mcbridge_connection', {
  description: '查询 mcbridge 模组桥接连接快照：绑定模式、监听地址、端口、CORS、主 Token 是否已配置、局域网地址、游戏侧状态与调用者身份。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return asToolResult(await bridgeFetch('GET', '/bridge/connection'));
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
  return asToolResult(await bridgeFetch('POST', '/bridge/connection', body));
});

AgentAPI.defineTool('mcbridge_chat_messages', {
  description: '读取模组捕获的聊天历史。AI 判断是否回应其他玩家消息前，先用这个工具拉取最近消息。',
  parameters: {
    type: 'object',
    properties: {
      since: { type: 'integer', description: '只返回 ID 大于该值的消息；默认 0。' },
      limit: { type: 'integer', description: '最大返回条数，默认 50，范围 1~200。' }
    }
  }
}, async (args) => {
  const since = Number(args && args.since != null ? args.since : 0);
  const limit = Number(args && args.limit != null ? args.limit : 50);
  const query = '?since=' + encodeURIComponent(Math.max(0, since || 0))
    + '&limit=' + encodeURIComponent(Math.min(200, Math.max(1, limit || 50)));
  return asToolResult(await bridgeFetch('GET', '/chat/messages' + query));
});

AgentAPI.defineTool('mcbridge_chat_pending', {
  description: '读取缓冲模式下尚未打包发送的待处理聊天消息、条数、阈值和最旧时间；逐条模式下 pending 应为 0。',
  parameters: { type: 'object', properties: {} }
}, async () => {
  return asToolResult(await bridgeFetch('GET', '/chat/pending'));
});

AgentAPI.defineTool('mcbridge_chat_flush', {
  description: '把当前待打包聊天消息立即 flush 成一个批量组并写入聊天历史；可用于面板手动打包或脚本触发。',
  parameters: {
    type: 'object',
    properties: {
      reason: { type: 'string', description: '打包原因，如 panel、shortcut、script；默认 panel。' }
    }
  }
}, async (args) => {
  const body = {};
  if (args && args.reason != null) body.reason = String(args.reason).trim();
  return asToolResult(await bridgeFetch('POST', '/chat/flush', body));
});

AgentAPI.defineTool('mcbridge_chat_config', {
  description: '读取或保存模组聊天行为：监听其他玩家、忽略自身消息、系统消息、AI 回复前缀、回复格式、玩家过滤名单、历史条数以及入站消息逐条/缓冲打包模式。',
  parameters: {
    type: 'object',
    properties: {
      chatEnabled: { type: 'boolean', description: '是否启用聊天捕获。' },
      watchOtherPlayers: { type: 'boolean', description: '是否读取其他玩家消息。' },
      ignoreSelf: { type: 'boolean', description: '是否忽略本地玩家自身消息。' },
      includeSystemMessages: { type: 'boolean', description: '是否包含系统消息。' },
      replyPrefix: { type: 'string', description: 'AI 回复前缀，如 [AI]。' },
      replyStyle: { type: 'string', description: 'PREFIX 或 PREFIX_AND_TARGET。' },
      filterMode: { type: 'string', description: 'ALL、WHITELIST 或 BLACKLIST。' },
      filteredPlayers: { type: 'array', items: { type: 'string' }, description: '过滤玩家名单。' },
      maxHistory: { type: 'integer', description: '最大保留消息条数，范围 10~2000。' },
      chatBatchMode: { type: 'string', description: 'SINGLE 逐条发送；BUFFERED 先缓冲到阈值或手动打包。' },
      chatBatchThreshold: { type: 'integer', description: '缓冲模式下自动打包的消息条数，范围 1~20。' },
      chatBatchIncludeSystem: { type: 'boolean', description: '系统消息是否也进入缓冲；默认 false，系统消息绕过缓冲。' },
      chatBatchPendingLimit: { type: 'integer', description: '待打包缓冲上限，范围 10~500。' }
    }
  }
}, async (args) => {
  if (!args || Object.keys(args).length === 0) {
    return asToolResult(await bridgeFetch('GET', '/chat/config'));
  }
  return asToolResult(await bridgeFetch('POST', '/chat/config', args));
});

AgentAPI.defineTool('mcbridge_chat_reply', {
  description: '通过桥接发送一条带前缀的 AI 回复。模组会按客户端/服务端侧选择 chat 或 say 动作；回复内容必须明确、简短，不要冒充玩家身份。',
  parameters: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'AI 回复正文，必填。' },
      target: { type: 'string', description: '可选：回复目标玩家名；仅 PREFIX_AND_TARGET 格式显示。' },
      prefix: { type: 'string', description: '可选：覆盖默认回复前缀。' },
      style: { type: 'string', description: '可选：PREFIX 或 PREFIX_AND_TARGET。' }
    },
    required: ['message']
  }
}, async (args) => {
  const body = {
    message: String((args && args.message) || '').trim()
  };
  if (args && args.target != null) body.target = String(args.target).trim();
  if (args && args.prefix != null) body.prefix = String(args.prefix).trim();
  if (args && args.style != null) body.style = String(args.style).trim();
  return asToolResult(await bridgeFetch('POST', '/chat/reply', body));
});

/* ============================================================
   插件内置连接面板：远端 AOH 没有模组内置 bridgePage 时，由插件自己注入标签页。
   ============================================================ */
const PANEL_ID = 'mcbridge-panel';
const PANEL_PAGE = 'mcbridgePanelPage';
const PANEL_STYLE = 'mcbridgePanelStyle';
let panelEls = {};
let panelBuilt = false;
let panelObserver = null;

function panelEl(id) {
  return panelEls[id] || document.getElementById(id);
}

function panelToast(message, type) {
  if (AgentAPI.toast) AgentAPI.toast(message, type || 'ok');
  else console.log('[mcbridge]', message);
}

function panelError(error) {
  const message = error && error.message ? error.message : String(error);
  if (typeof AH !== 'undefined' && AH.ui && AH.ui.error) AH.ui.error(message);
  else panelToast(message, 'err');
}

function panelMetaRow(label, value) {
  const row = document.createElement('div');
  row.className = 'pb-meta-row';
  const k = document.createElement('dt');
  k.textContent = label;
  const v = document.createElement('dd');
  v.textContent = value == null ? '—' : String(value);
  row.append(k, v);
  return row;
}

function renderConnection(snapshot) {
  bridgeCfg.connection = snapshot || null;
  const pill = panelEl('pbBridgeStatusPill');
  const text = panelEl('pbBridgeStatusText');
  const meta = panelEl('pbBridgeStatusMeta');
  const lanList = panelEl('pbBridgeLanList');
  if (!pill || !text || !meta || !lanList) return;

  if (!snapshot) {
    pill.textContent = '不可达';
    pill.className = 'pb-pill danger';
    text.textContent = '无法连接到桥接服务，请检查地址、端口与 Token。';
    meta.innerHTML = '';
    lanList.innerHTML = '<div class="pb-empty">暂无局域网地址</div>';
    return;
  }

  const online = !!snapshot.enabled && !!snapshot.available;
  pill.textContent = online ? '已连接' : '未就绪';
  pill.className = 'pb-pill ' + (online ? 'ok' : 'warn');
  text.textContent = online
    ? `桥接在线：${snapshot.side || 'unknown'}，模组版本 ${snapshot.version || 'unknown'}。`
    : '桥接服务已响应，但当前游戏侧不可用。';

  meta.innerHTML = '';
  meta.append(
    panelMetaRow('绑定模式', snapshot.bindMode),
    panelMetaRow('服务端口', snapshot.port),
    panelMetaRow('监听地址', snapshot.host),
    panelMetaRow('CORS', snapshot.allowCors ? '允许' : '禁止'),
    panelMetaRow('主 Token', snapshot.tokenConfigured ? '已配置' : '未配置'),
    panelMetaRow('调用者', snapshot.caller ? `${snapshot.caller.id || '—'}（${snapshot.caller.source || '—'}）` : '—')
  );

  const addresses = Array.isArray(snapshot.lanAddresses) ? snapshot.lanAddresses : [];
  lanList.innerHTML = '';
  if (snapshot.bindMode === 'LAN' && addresses.length) {
    for (const address of addresses) {
      const row = document.createElement('div');
      row.className = 'pb-address-row';
      const link = document.createElement('code');
      link.textContent = `http://${address}:${snapshot.port}`;
      const copy = document.createElement('button');
      copy.className = 'pb-chip';
      copy.type = 'button';
      copy.textContent = '复制';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(link.textContent);
          panelToast('已复制局域网地址', 'ok');
        } catch (e) {
          panelError(e);
        }
      });
      row.append(link, copy);
      lanList.appendChild(row);
    }
  } else if (snapshot.bindMode === 'LAN') {
    lanList.innerHTML = '<div class="pb-empty">未枚举到非回环网卡地址，请检查主机网络。</div>';
  } else {
    lanList.innerHTML = '<div class="pb-empty">当前为 LOOPBACK，局域网设备不可访问。切换为 LAN 后这里会显示可访问地址。</div>';
  }

  panelEl('pbBridgeBindSelect').value = snapshot.bindMode || 'LOOPBACK';
  panelEl('pbBridgeServerPort').value = snapshot.port || 25580;
  panelEl('pbBridgeAllowCors').checked = !!snapshot.allowCors;
}

function fillPluginForm() {
  const baseUrl = panelEl('pbBridgeBaseUrl');
  const timeout = panelEl('pbBridgeTimeout');
  const token = panelEl('pbBridgeToken');
  if (baseUrl) baseUrl.value = bridgeCfg.baseUrl;
  if (timeout) timeout.value = bridgeCfg.timeoutMs;
  if (token) token.value = bridgeCfg.token;
}

function defaultChatConfig() {
  return {
    chatEnabled: true,
    watchOtherPlayers: true,
    ignoreSelf: true,
    includeSystemMessages: false,
    captureActionbar: true,
    captureTitles: true,
    captureToasts: false,
    captureLocalChat: true,
    replyPrefix: '[AI]',
    replyStyle: 'PREFIX',
    filterMode: 'ALL',
    filteredPlayers: [],
    maxHistory: 200,
    chatBatchMode: 'SINGLE',
    chatBatchThreshold: 3,
    chatBatchIncludeSystem: false,
    chatBatchPendingLimit: 100,
    latestId: 0,
    count: 0,
    pendingCount: 0
  };
}

function fillChatConfig(cfg) {
  const current = Object.assign(defaultChatConfig(), bridgeCfg.chat || {}, cfg || {});
  bridgeCfg.chat = current;
  const setChecked = (id, value) => { const el = panelEl(id); if (el) el.checked = !!value; };
  const setValue = (id, value) => { const el = panelEl(id); if (el) el.value = value == null ? '' : String(value); };

  setChecked('pbBridgeChatEnabled', current.chatEnabled);
  setChecked('pbBridgeWatchOther', current.watchOtherPlayers);
  setChecked('pbBridgeIgnoreSelf', current.ignoreSelf);
  setChecked('pbBridgeIncludeSystem', current.includeSystemMessages);
  setChecked('pbBridgeCaptureActionbar', current.captureActionbar);
  setChecked('pbBridgeCaptureTitles', current.captureTitles);
  setChecked('pbBridgeCaptureToasts', current.captureToasts);
  setChecked('pbBridgeCaptureLocalChat', current.captureLocalChat);
  setValue('pbBridgeReplyPrefix', current.replyPrefix);
  setValue('pbBridgeReplyStyle', current.replyStyle);
  setValue('pbBridgeFilterMode', current.filterMode);
  setValue('pbBridgeFilteredPlayers', Array.isArray(current.filteredPlayers) ? current.filteredPlayers.join(', ') : '');
  setValue('pbBridgeMaxHistory', current.maxHistory);
  setValue('pbBridgeBatchMode', current.chatBatchMode || 'SINGLE');
  setValue('pbBridgeBatchThreshold', current.chatBatchThreshold || 3);
  setChecked('pbBridgeBatchIncludeSystem', current.chatBatchIncludeSystem);
  setValue('pbBridgeBatchPendingLimit', current.chatBatchPendingLimit || 100);
}

function renderPending(data) {
  const list = panelEl('pbBridgePendingList');
  const meta = panelEl('pbBridgePendingMeta');
  if (!list || !meta) return;
  const messages = Array.isArray(data && data.messages) ? data.messages : [];
  const count = Number(data && data.pendingCount != null ? data.pendingCount : messages.length);
  const threshold = Number(data && data.threshold != null ? data.threshold : 0);
  meta.textContent = count
    ? `待打包 ${count} 条 / 阈值 ${threshold}`
    : '当前没有待打包消息';
  list.innerHTML = '';
  if (!messages.length) {
    list.innerHTML = '<div class="pb-chat-empty">缓冲模式下暂未发送的消息会显示在这里；逐条模式下应始终为空。</div>';
    return;
  }
  for (const item of messages.slice(-30).reverse()) {
    const row = document.createElement('div');
    row.className = 'pb-chat-row' + (item.system ? ' system' : '');
    const metaRow = document.createElement('div');
    metaRow.className = 'pb-chat-meta';
    const kindBadge = item.kind && item.kind !== 'chat' ? `<span class="pb-chip mini">${item.kind}</span> ` : '';
    const badge = item.system ? '<span class="pb-chip mini">系统</span> ' : '';
    const time = item.time ? new Date(item.time).toLocaleString() : '';
    metaRow.textContent = `${kindBadge}${badge}${item.sender || '未知'} · ${time}`;
    const body = document.createElement('div');
    body.className = 'pb-chat-message';
    body.textContent = item.message || '';
    row.append(metaRow, body);
    list.appendChild(row);
  }
}

function renderChatMessages(data) {
  const list = panelEl('pbBridgeChatList');
  const meta = panelEl('pbBridgeChatMeta');
  if (!list || !meta) return;
  const messages = Array.isArray(data && data.messages) ? data.messages : [];
  meta.textContent = messages.length
    ? `最近 ${messages.length} 条，最新 ID ${data.latestId || 0}`
    : '暂无聊天记录';
  list.innerHTML = '';
  if (!messages.length) {
    list.innerHTML = '<div class="pb-chat-empty">模组尚未捕获聊天消息。进入世界后发送消息，或刷新本面板。</div>';
    return;
  }
  for (const item of messages.slice(-30).reverse()) {
    const row = document.createElement('div');
    row.className = 'pb-chat-row' + (item.system ? ' system' : '');
    const metaRow = document.createElement('div');
    metaRow.className = 'pb-chat-meta';
    const kindBadge = item.kind && item.kind !== 'chat' ? `<span class="pb-chip mini">${item.kind}</span> ` : '';
    const badge = item.system ? '<span class="pb-chip mini">系统</span> ' : '';
    const time = item.time ? new Date(item.time).toLocaleString() : '';
    metaRow.textContent = `${kindBadge}${badge}#${item.id || 0} · ${item.sender || '未知'} · ${time}`;
    const body = document.createElement('div');
    body.className = 'pb-chat-message';
    body.textContent = item.message || '';
    row.append(metaRow, body);
    list.appendChild(row);
  }
}

async function refreshChatPanel() {
  try {
    const config = await bridgeFetch('GET', '/chat/config');
    fillChatConfig(config);
    const messages = await bridgeFetch('GET', '/chat/messages?since=0&limit=50');
    renderChatMessages(messages);
    const pending = await bridgeFetch('GET', '/chat/pending');
    renderPending(pending);
  } catch (e) {
    panelError(e);
  }
}

async function saveChatConfig() {
  const filteredText = panelEl('pbBridgeFilteredPlayers');
  const maxHistory = Number(panelEl('pbBridgeMaxHistory') ? panelEl('pbBridgeMaxHistory').value : 200);
  const batchThreshold = Number(panelEl('pbBridgeBatchThreshold') ? panelEl('pbBridgeBatchThreshold').value : 3);
  const pendingLimit = Number(panelEl('pbBridgeBatchPendingLimit') ? panelEl('pbBridgeBatchPendingLimit').value : 100);
  if (!Number.isFinite(maxHistory) || maxHistory < 10 || maxHistory > 2000) {
    panelError('历史条数必须在 10 到 2000 之间');
    return;
  }
  if (!Number.isFinite(batchThreshold) || batchThreshold < 1 || batchThreshold > 20) {
    panelError('自动打包条数必须在 1 到 20 之间');
    return;
  }
  if (!Number.isFinite(pendingLimit) || pendingLimit < 10 || pendingLimit > 500) {
    panelError('待打包缓冲上限必须在 10 到 500 之间');
    return;
  }
  const body = {
    chatEnabled: panelEl('pbBridgeChatEnabled') ? panelEl('pbBridgeChatEnabled').checked : true,
    watchOtherPlayers: panelEl('pbBridgeWatchOther') ? panelEl('pbBridgeWatchOther').checked : true,
    ignoreSelf: panelEl('pbBridgeIgnoreSelf') ? panelEl('pbBridgeIgnoreSelf').checked : true,
    includeSystemMessages: panelEl('pbBridgeIncludeSystem') ? panelEl('pbBridgeIncludeSystem').checked : false,
    captureActionbar: panelEl('pbBridgeCaptureActionbar') ? panelEl('pbBridgeCaptureActionbar').checked : true,
    captureTitles: panelEl('pbBridgeCaptureTitles') ? panelEl('pbBridgeCaptureTitles').checked : true,
    captureToasts: panelEl('pbBridgeCaptureToasts') ? panelEl('pbBridgeCaptureToasts').checked : false,
    captureLocalChat: panelEl('pbBridgeCaptureLocalChat') ? panelEl('pbBridgeCaptureLocalChat').checked : true,
    replyPrefix: panelEl('pbBridgeReplyPrefix') ? panelEl('pbBridgeReplyPrefix').value.trim() : '[AI]',
    replyStyle: panelEl('pbBridgeReplyStyle') ? panelEl('pbBridgeReplyStyle').value : 'PREFIX',
    filterMode: panelEl('pbBridgeFilterMode') ? panelEl('pbBridgeFilterMode').value : 'ALL',
    filteredPlayers: filteredText ? filteredText.value.split(',').map(s => s.trim()).filter(Boolean) : [],
    maxHistory,
    chatBatchMode: panelEl('pbBridgeBatchMode') ? panelEl('pbBridgeBatchMode').value : 'SINGLE',
    chatBatchThreshold: batchThreshold,
    chatBatchIncludeSystem: panelEl('pbBridgeBatchIncludeSystem') ? panelEl('pbBridgeBatchIncludeSystem').checked : false,
    chatBatchPendingLimit: pendingLimit
  };
  try {
    const saved = await bridgeFetch('POST', '/chat/config', body);
    bridgeCfg.chat = Object.assign(defaultChatConfig(), saved);
    await refreshChatPanel();
    panelToast('聊天行为已保存', 'ok');
  } catch (e) {
    panelError(e);
  }
}

async function sendChatReply() {
  const messageInput = panelEl('pbBridgeReplyMessage');
  const targetInput = panelEl('pbBridgeReplyTarget');
  const prefixInput = panelEl('pbBridgeReplyPrefixOverride');
  const styleSelect = panelEl('pbBridgeReplyStyle');
  const message = messageInput ? messageInput.value.trim() : '';
  if (!message) {
    panelError('回复正文不能为空');
    return;
  }
  const body = { message };
  if (targetInput && targetInput.value.trim()) body.target = targetInput.value.trim();
  if (prefixInput && prefixInput.value.trim()) body.prefix = prefixInput.value.trim();
  if (styleSelect && styleSelect.value) body.style = styleSelect.value;
  try {
    await bridgeFetch('POST', '/chat/reply', body);
    if (messageInput) messageInput.value = '';
    await refreshChatPanel();
    panelToast('AI 回复已发送', 'ok');
  } catch (e) {
    panelError(e);
  }
}

async function clearChatMessages() {
  try {
    await bridgeFetch('POST', '/chat/clear', {});
    await refreshChatPanel();
    panelToast('聊天历史已清空', 'ok');
  } catch (e) {
    panelError(e);
  }
}

async function flushPendingMessages(reason) {
  try {
    const result = await bridgeFetch('POST', '/chat/flush', { reason: reason || 'panel' });
    await refreshChatPanel();
    panelToast(result.messageCount
      ? `已打包 ${result.messageCount} 条消息（${result.batchId || '批量'}）`
      : '当前没有待打包消息', 'ok');
  } catch (e) {
    panelError(e);
  }
}

const remoteState = {
  timer: null,
  held: new Set(),
  mouseHeld: new Set(),
  moveKeys: new Set(),
  lookLast: null,
  config: null
};

const wsState = {
  socket: null,
  connected: false,
  reconnectTimer: null,
  delay: 500,
  manualStop: false
};

const REMOTE_PATHS = {
  input_key: '/input/key',
  input_type: '/input/type',
  input_mouse: '/input/mouse',
  input_look: '/input/look'
};

function wsEndpoint() {
  const c = bridgeConfig();
  let ws = c.baseUrl.replace(/^http/i, 'ws');
  const sep = ws.includes('?') ? '&' : '?';
  if (c.token) ws += sep + 'token=' + encodeURIComponent(c.token);
  return ws + '/ws';
}

function connectWs() {
  if (wsState.socket && (wsState.socket.readyState === WebSocket.OPEN || wsState.socket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  wsState.manualStop = false;
  let socket;
  try {
    socket = new WebSocket(wsEndpoint());
  } catch (e) {
    scheduleReconnect();
    return;
  }
  wsState.socket = socket;
  socket.onopen = () => {
    wsState.connected = true;
    wsState.delay = 500;
    const pill = panelEl('pbBridgeFramePill');
    if (pill) {
      pill.textContent = '实时连接';
      pill.className = 'pb-pill ok';
    }
  };
  socket.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch (e) {
      return;
    }
    if (msg.type === 'frame') {
      const img = panelEl('pbBridgeFrameImg');
      const meta = panelEl('pbBridgeFrameMeta');
      const dataUrl = 'data:' + (msg.mime || 'image/jpeg') + ';base64,' + (msg.data || '');
      if (img) {
        img.src = dataUrl;
        img.hidden = false;
      }
      if (meta) meta.textContent = `实时帧 #${msg.seq} · ${new Date().toLocaleTimeString()}`;
    } else if (msg.type === 'error') {
      const meta = panelEl('pbBridgeFrameMeta');
      if (meta) meta.textContent = '远端错误：' + (msg.message || '未知');
    }
  };
  socket.onclose = () => {
    wsState.connected = false;
    wsState.socket = null;
    if (!wsState.manualStop) scheduleReconnect();
  };
  socket.onerror = () => {
    try { socket.close(); } catch (e) { /* already closed */ }
  };
}

function scheduleReconnect() {
  if (wsState.reconnectTimer) clearTimeout(wsState.reconnectTimer);
  wsState.reconnectTimer = setTimeout(() => {
    wsState.delay = Math.min(5000, wsState.delay * 2);
    connectWs();
  }, wsState.delay);
}

function disconnectWs() {
  wsState.manualStop = true;
  if (wsState.reconnectTimer) {
    clearTimeout(wsState.reconnectTimer);
    wsState.reconnectTimer = null;
  }
  const socket = wsState.socket;
  wsState.socket = null;
  wsState.connected = false;
  if (socket) {
    try { socket.close(); } catch (e) { /* already closed */ }
  }
}

async function sendRemoteAction(action, args) {
  if (wsState.connected && wsState.socket) {
    wsState.socket.send(JSON.stringify({ action: action, args: args || {} }));
    return { ok: true, transport: 'ws', action: action };
  }
  return bridgeFetch('POST', REMOTE_PATHS[action], args || {});
}

const REMOTE_KEY_ROWS = [
  [{ k: 'escape', l: 'Esc' }, { k: 'tab', l: 'Tab' }, { k: 'enter', l: 'Enter', w: 1.5 }, { k: 'backspace', l: '⌫', w: 1.5 }, { k: 'space', l: '空格', w: 2 }, { k: 'left_shift', l: 'Shift' }, { k: 'left_ctrl', l: 'Ctrl' }, { k: 'left_alt', l: 'Alt' }],
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='].map((c) => ({ k: c, l: c })),
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'].map((c) => ({ k: c, l: c })),
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'].map((c) => ({ k: c, l: c })),
  ['z', 'x', 'c', 'v', 'b', 'n', 'm'].map((c) => ({ k: c, l: c }))
];

const REMOTE_ARROW_KEYS = [
  { k: 'up', l: '↑' }, { k: 'left', l: '←' }, { k: 'down', l: '↓' }, { k: 'right', l: '→' }
];

const REMOTE_ACTION_KEYS = [
  { k: 'forward', l: '前进' }, { k: 'back', l: '后退' }, { k: 'left', l: '左移' }, { k: 'right', l: '右移' },
  { k: 'jump', l: '跳跃' }, { k: 'sneak', l: '潜行' }, { k: 'sprint', l: '疾跑' }, { k: 'attack', l: '攻击' },
  { k: 'use', l: '使用' }, { k: 'inventory', l: '背包' }, { k: 'drop', l: '丢弃' }, { k: 'chat', l: '聊天' }
];

function fillRemoteConfig(cfg) {
  if (!cfg) return;
  const set = (id, v) => { const el = panelEl(id); if (el) el.checked = !!v; };
  const val = (id, v) => { const el = panelEl(id); if (el) el.value = v == null ? '' : String(v); };
  set('pbBridgeRemoteEnabled', cfg.remoteInputEnabled);
  val('pbBridgeFrameInterval', cfg.framePollIntervalMs != null ? cfg.framePollIntervalMs : 500);
  val('pbBridgeFrameScale', cfg.frameScale != null ? cfg.frameScale : 0.5);
  val('pbBridgeFrameQuality', cfg.frameJpegQuality != null ? cfg.frameJpegQuality : 0.7);
  const pill = panelEl('pbBridgeInputPill');
  if (pill) {
    pill.textContent = cfg.remoteInputEnabled ? '已启用' : '未启用';
    pill.className = 'pb-pill ' + (cfg.remoteInputEnabled ? 'ok' : 'warn');
  }
}

async function loadRemoteConfig() {
  try {
    remoteState.config = await bridgeFetch('GET', '/remote/config');
    fillRemoteConfig(remoteState.config);
  } catch (e) {
    // 远端不可用时保留面板默认值，不阻断聊天面板刷新。
  }
}

async function saveRemoteConfig() {
  const body = {
    remoteInputEnabled: panelEl('pbBridgeRemoteEnabled') ? panelEl('pbBridgeRemoteEnabled').checked : false,
    framePollIntervalMs: Number(panelEl('pbBridgeFrameInterval') ? panelEl('pbBridgeFrameInterval').value : 500),
    frameScale: Number(panelEl('pbBridgeFrameScale') ? panelEl('pbBridgeFrameScale').value : 0.5),
    frameJpegQuality: Number(panelEl('pbBridgeFrameQuality') ? panelEl('pbBridgeFrameQuality').value : 0.7)
  };
  try {
    remoteState.config = await bridgeFetch('POST', '/remote/config', body);
    fillRemoteConfig(remoteState.config);
    panelToast('远端输入与画面设置已保存', 'ok');
  } catch (e) {
    panelError(e);
  }
}

function stopFramePoll() {
  if (remoteState.timer) {
    clearInterval(remoteState.timer);
    remoteState.timer = null;
  }
  const pill = panelEl('pbBridgeFramePill');
  if (pill) {
    pill.textContent = '已停止';
    pill.className = 'pb-pill warn';
  }
}

async function pollFrame() {
  if (wsState.connected) {
    return;
  }
  const img = panelEl('pbBridgeFrameImg');
  const meta = panelEl('pbBridgeFrameMeta');
  try {
    const scale = Number(panelEl('pbBridgeFrameScale') ? panelEl('pbBridgeFrameScale').value : 0.5);
    const quality = Number(panelEl('pbBridgeFrameQuality') ? panelEl('pbBridgeFrameQuality').value : 0.7);
    const query = '?scale=' + encodeURIComponent(scale) + '&quality=' + encodeURIComponent(quality) + '&format=jpeg';
    const frame = await bridgeFetch('GET', '/frame' + query, undefined, true);
    if (frame && frame.available && img) {
      img.src = frame.dataUrl;
      img.hidden = false;
      if (meta) {
        meta.textContent = `大小 ${(frame.size / 1024).toFixed(1)} KB · ${new Date().toLocaleTimeString()}`;
      }
    } else if (meta) {
      meta.textContent = (frame && frame.error) || '当前侧不可用画面预览。';
    }
  } catch (e) {
    if (meta) meta.textContent = '画面拉取失败：' + (e.message || e);
  }
}

function startFramePoll() {
  stopFramePoll();
  connectWs();
  pollFrame();
  const interval = Math.max(100, Math.min(5000, Number(panelEl('pbBridgeFrameInterval') ? panelEl('pbBridgeFrameInterval').value : 500)));
  remoteState.timer = setInterval(pollFrame, interval);
  const pill = panelEl('pbBridgeFramePill');
  if (pill) {
    pill.textContent = wsState.connected ? '实时连接' : '预览中';
    pill.className = 'pb-pill ok';
  }
}

async function pressRemoteKey(key) {
  remoteState.held.add(key);
  try {
    await sendRemoteAction('input_key', { key: key, state: 'down' });
  } catch (e) {
    remoteState.held.delete(key);
    panelError(e);
  }
}

function releaseRemoteKey(key) {
  if (!remoteState.held.has(key)) return;
  remoteState.held.delete(key);
  remoteState.moveKeys.delete(key);
  sendRemoteAction('input_key', { key: key, state: 'up' }).catch(panelError);
}

async function pressRemoteMouse(button) {
  remoteState.mouseHeld.add(button);
  try {
    await sendRemoteAction('input_mouse', { button: button, state: 'down' });
  } catch (e) {
    remoteState.mouseHeld.delete(button);
    panelError(e);
  }
}

function releaseRemoteMouse(button) {
  if (!remoteState.mouseHeld.has(button)) return;
  remoteState.mouseHeld.delete(button);
  sendRemoteAction('input_mouse', { button: button, state: 'up' }).catch(panelError);
}

function bindRemoteMouseButton(btn, button) {
  const release = () => releaseRemoteMouse(button);
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (btn.setPointerCapture) btn.setPointerCapture(e.pointerId);
    pressRemoteMouse(button);
  });
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
  btn.addEventListener('lostpointercapture', release);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

const MOVE_STICK_DEADZONE = 0.2;
const LOOK_STICK_SPEED = 0.35;

function moveStickUpdate(x, y) {
  const dirs = [];
  if (y < -MOVE_STICK_DEADZONE) dirs.push('forward');
  if (y > MOVE_STICK_DEADZONE) dirs.push('back');
  if (x < -MOVE_STICK_DEADZONE) dirs.push('left');
  if (x > MOVE_STICK_DEADZONE) dirs.push('right');
  for (const key of Array.from(remoteState.moveKeys)) {
    if (!dirs.includes(key)) releaseRemoteKey(key);
  }
  for (const key of dirs) {
    if (!remoteState.held.has(key)) pressRemoteKey(key);
  }
}

function lookStickUpdate(x, y) {
  const last = remoteState.lookLast || { x: 0, y: 0 };
  const dx = (x - last.x) * LOOK_STICK_SPEED;
  const dy = (y - last.y) * LOOK_STICK_SPEED;
  remoteState.lookLast = { x: x, y: y };
  if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
    sendRemoteAction('input_look', { dx: dx, dy: dy }).catch(panelError);
  }
}

function bindJoystick(container, onMove, onRelease) {
  if (!container) return;
  const knob = container.querySelector('.pb-stick-knob');
  const radius = container.clientWidth / 2;
  let activePointer = null;

  const apply = (clientX, clientY) => {
    const rect = container.getBoundingClientRect();
    let dx = (clientX - rect.left - radius) / radius;
    let dy = (clientY - rect.top - radius) / radius;
    const len = Math.hypot(dx, dy);
    if (len > 1) { dx /= len; dy /= len; }
    if (knob) {
      knob.style.transform = `translate(${dx * (radius - 24)}px, ${dy * (radius - 24)}px)`;
    }
    onMove(dx, dy);
  };

  const reset = () => {
    activePointer = null;
    remoteState.lookLast = null;
    if (knob) knob.style.transform = 'translate(0, 0)';
    onRelease();
  };

  container.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    activePointer = e.pointerId;
    if (container.setPointerCapture) container.setPointerCapture(e.pointerId);
    apply(e.clientX, e.clientY);
  });
  container.addEventListener('pointermove', (e) => {
    if (activePointer !== e.pointerId) return;
    apply(e.clientX, e.clientY);
  });
  container.addEventListener('pointerup', reset);
  container.addEventListener('pointercancel', reset);
  container.addEventListener('lostpointercapture', reset);
  container.addEventListener('contextmenu', (e) => e.preventDefault());
}

function bindRemoteKeyButton(btn, def) {
  const release = () => releaseRemoteKey(def.k);
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (btn.setPointerCapture) btn.setPointerCapture(e.pointerId);
    pressRemoteKey(def.k);
  });
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
  btn.addEventListener('lostpointercapture', release);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

function buildKeyboard() {
  const root = panelEl('pbBridgeKeyboard');
  if (!root) return;
  root.innerHTML = '';
  const grid = document.createElement('div');
  grid.className = 'pb-key-grid';
  for (const row of REMOTE_KEY_ROWS) {
    const rowEl = document.createElement('div');
    rowEl.className = 'pb-key-row';
    for (const def of row) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pb-key' + (def.w ? ' wide' : '');
      btn.textContent = def.l;
      bindRemoteKeyButton(btn, def);
      rowEl.appendChild(btn);
    }
    grid.appendChild(rowEl);
  }
  const arrows = document.createElement('div');
  arrows.className = 'pb-key-actions';
  for (const def of REMOTE_ARROW_KEYS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pb-key';
    btn.textContent = def.l;
    bindRemoteKeyButton(btn, def);
    arrows.appendChild(btn);
  }
  const actions = document.createElement('div');
  actions.className = 'pb-key-actions';
  for (const def of REMOTE_ACTION_KEYS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pb-key action';
    btn.textContent = def.l;
    bindRemoteKeyButton(btn, def);
    actions.appendChild(btn);
  }
  root.append(grid, arrows, actions);
}

async function sendRemoteText() {
  const input = panelEl('pbBridgeRemoteText');
  const text = input ? input.value : '';
  if (!text) return;
  try {
    await sendRemoteAction('input_type', { text: text });
    if (input) input.value = '';
    panelToast('文本已发送', 'ok');
  } catch (e) {
    panelError(e);
  }
}

async function refreshPanel() {
  await loadStoredConfig();
  fillPluginForm();
  try {
    const snapshot = await bridgeFetch('GET', '/bridge/connection');
    renderConnection(snapshot);
    panelToast('Bridge 状态已刷新', 'ok');
  } catch (e) {
    renderConnection(null);
    panelError(e);
  }
  await refreshChatPanel();
  await loadRemoteConfig();
}

async function testConnection() {
  try {
    const health = await bridgeFetch('GET', '/health');
    await refreshPanel();
    panelToast('连接成功：' + (health.status || 'up'), 'ok');
  } catch (e) {
    panelError(e);
  }
}

async function savePluginConfig() {
  const baseUrl = panelEl('pbBridgeBaseUrl');
  const timeout = panelEl('pbBridgeTimeout');
  const token = panelEl('pbBridgeToken');
  if (baseUrl) bridgeCfg.baseUrl = normalizeBaseUrl(baseUrl.value);
  if (timeout) bridgeCfg.timeoutMs = clampTimeout(timeout.value);
  if (token) bridgeCfg.token = token.value.trim();
  await persistConfig();
  await refreshPanel();
  panelToast('插件连接配置已保存', 'ok');
}

async function resetLocal() {
  bridgeCfg.baseUrl = DEFAULTS.baseUrl;
  bridgeCfg.token = '';
  bridgeCfg.timeoutMs = DEFAULTS.timeoutMs;
  await persistConfig();
  fillPluginForm();
  panelToast('已重置为本机回环地址', 'ok');
}

async function applyServerBinding() {
  const bindSelect = panelEl('pbBridgeBindSelect');
  const portInput = panelEl('pbBridgeServerPort');
  const masterToken = panelEl('pbBridgeMasterToken');
  const cors = panelEl('pbBridgeAllowCors');
  const bindMode = bindSelect ? bindSelect.value : 'LOOPBACK';
  const port = Number(portInput ? portInput.value : 25580);
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    panelError('端口必须在 1 到 65535 之间');
    return;
  }
  const body = {
    bindMode,
    port,
    allowCors: cors ? cors.checked : true
  };
  if (masterToken && masterToken.value.trim()) body.token = masterToken.value.trim();

  try {
    const snapshot = await bridgeFetch('POST', '/bridge/connection', body);
    renderConnection(snapshot);
    panelToast('桥接服务已按新绑定重启', 'ok');
  } catch (e) {
    panelError(e);
  }
}

function onPanelShortcut(event) {
  const page = panelEl(PANEL_PAGE);
  if (!page || page.hidden) return;
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    flushPendingMessages('shortcut');
  }
}

function cleanupPanel() {
  stopFramePoll();
  disconnectWs();
  for (const key of Array.from(remoteState.held)) {
    releaseRemoteKey(key);
  }
  for (const button of Array.from(remoteState.mouseHeld)) {
    releaseRemoteMouse(button);
  }
  remoteState.lookLast = null;
  document.removeEventListener('keydown', onPanelShortcut);
  if (panelObserver) {
    panelObserver.disconnect();
    panelObserver = null;
  }
  const style = document.getElementById(PANEL_STYLE);
  if (style) style.remove();
  const page = document.getElementById(PANEL_PAGE);
  if (page) page.remove();
  const btn = document.querySelector(`.rail-btn[data-page="${PANEL_ID}"]`);
  if (btn) btn.remove();
  panelEls = {};
  panelBuilt = false;
}

function buildPanel() {
  cleanupPanel();

  const style = document.createElement('style');
  style.id = PANEL_STYLE;
  style.textContent = [
    `#${PANEL_PAGE} { position: fixed; inset: 0 0 0 56px; z-index: 20; background: var(--bg, #f5f5f5); display: flex; flex-direction: column; }`,
    `#${PANEL_PAGE}[hidden] { display: none; }`,
    `#${PANEL_PAGE} .pb-body { flex: 1; min-height: 0; overflow: auto; padding: 16px 26px 30px; display: flex; flex-direction: column; gap: 12px; }`,
    `#${PANEL_PAGE} .pb-grid { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 12px; }`,
    `#${PANEL_PAGE} .pb-card { border: 1px solid var(--line-soft, #e5e5e5); border-radius: 12px; background: var(--panel-2, #fff); padding: 14px 16px; }`,
    `#${PANEL_PAGE} .pb-card h3 { margin: 0 0 4px; font-size: 13.5px; display: flex; align-items: center; gap: 8px; }`,
    `#${PANEL_PAGE} .pb-card p { margin: 0 0 10px; font-size: 12px; color: var(--text-3, #777); line-height: 1.65; }`,
    `#${PANEL_PAGE} .pb-field { margin-bottom: 14px; }`,
    `#${PANEL_PAGE} .pb-field label { display: block; font-size: 12.5px; color: var(--text-2, #333); margin-bottom: 7px; }`,
    `#${PANEL_PAGE} .pb-two-col { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }`,
    `#${PANEL_PAGE} input, #${PANEL_PAGE} select { width: 100%; background: var(--input, #f7f7f7); border: 1px solid var(--line, #ddd); border-radius: 8px; padding: 8px 10px; outline: none; min-width: 0; }`,
    `#${PANEL_PAGE} .pb-end { display: flex; justify-content: flex-end; gap: 6px; margin-top: 6px; }`,
    `#${PANEL_PAGE} .pb-chip { border: 1px solid var(--line-soft, #e5e5e5); border-radius: 8px; padding: 6px 10px; font-size: 12px; background: var(--panel-3, #f0f0f0); color: var(--text-2, #333); }`,
    `#${PANEL_PAGE} .pb-chip.primary { background: var(--accent, #2f6fed); border-color: var(--accent, #2f6fed); color: #fff; }`,
    `#${PANEL_PAGE} .pb-chip.danger { color: var(--danger, #c62828); border-color: var(--danger-soft, #f3c2c2); }`,
    `#${PANEL_PAGE} .pb-pill { display: inline-flex; align-items: center; border: 1px solid var(--line-soft, #e5e5e5); border-radius: 99px; padding: 2px 9px; font-size: 11px; color: var(--text-3, #777); background: var(--panel-2, #fff); }`,
    `#${PANEL_PAGE} .pb-pill.ok { color: var(--ok, #1f8a4c); border-color: var(--ok-soft, #c8ecd6); background: var(--ok-soft, #e8f6ee); }`,
    `#${PANEL_PAGE} .pb-pill.warn { color: var(--warn, #b26a00); border-color: var(--warn-soft, #f5ddb5); background: var(--warn-soft, #fff4e2); }`,
    `#${PANEL_PAGE} .pb-pill.danger { color: var(--danger, #c62828); border-color: var(--danger-soft, #f3c2c2); background: var(--danger-soft, #fbeaea); }`,
    `#${PANEL_PAGE} .pb-meta { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px 14px; margin: 10px 0 0; }`,
    `#${PANEL_PAGE} .pb-meta-row { display: flex; gap: 8px; min-width: 0; font-size: 12px; }`,
    `#${PANEL_PAGE} .pb-meta-row dt { flex: none; width: 64px; color: var(--text-3, #777); }`,
    `#${PANEL_PAGE} .pb-meta-row dd { flex: 1; min-width: 0; color: var(--text-2, #333); overflow-wrap: anywhere; }`,
    `#${PANEL_PAGE} .pb-address-list { display: flex; flex-direction: column; gap: 7px; margin-top: 10px; }`,
    `#${PANEL_PAGE} .pb-address-row { display: flex; align-items: center; gap: 10px; border: 1px solid var(--line-soft, #e5e5e5); border-radius: 8px; background: var(--bg-soft, #fafafa); padding: 8px 10px; }`,
    `#${PANEL_PAGE} .pb-address-row code { flex: 1; min-width: 0; font: 12px ui-monospace, monospace; color: var(--text-2, #333); overflow-wrap: anywhere; }`,
    `#${PANEL_PAGE} .pb-empty { border: 1px dashed var(--line-soft, #e5e5e5); border-radius: 8px; padding: 12px; font-size: 12px; color: var(--text-3, #777); background: var(--bg-soft, #fafafa); }`,
    `#${PANEL_PAGE} .pb-switch { display: flex; align-items: center; min-height: 34px; }`,
    `#${PANEL_PAGE} .pb-switch label { display: flex; align-items: center; gap: 8px; margin: 0; }`,
    `#${PANEL_PAGE} .pb-chat-list { display: flex; flex-direction: column; gap: 8px; max-height: 260px; overflow: auto; margin-top: 8px; }`,
    `#${PANEL_PAGE} .pb-chat-row { border: 1px solid var(--line-soft, #e5e5e5); border-radius: 10px; background: var(--bg-soft, #fafafa); padding: 8px 10px; }`,
    `#${PANEL_PAGE} .pb-chat-row.system { border-style: dashed; opacity: 0.85; }`,
    `#${PANEL_PAGE} .pb-chat-meta { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-3, #777); margin-bottom: 4px; }`,
    `#${PANEL_PAGE} .pb-chat-message { font-size: 12.5px; color: var(--text-2, #333); line-height: 1.6; overflow-wrap: anywhere; }`,
    `#${PANEL_PAGE} .pb-chat-empty { border: 1px dashed var(--line-soft, #e5e5e5); border-radius: 8px; padding: 12px; font-size: 12px; color: var(--text-3, #777); }`,
    `#${PANEL_PAGE} .pb-chip.mini { padding: 1px 7px; font-size: 10px; }`,
    `#${PANEL_PAGE} .pb-frame-wrap { display: flex; flex-direction: column; gap: 8px; }`,
    `#${PANEL_PAGE} .pb-frame-img { width: 100%; border-radius: 10px; background: #111; aspect-ratio: 16 / 9; object-fit: contain; }`,
    `#${PANEL_PAGE} .pb-frame-meta { display: flex; flex-wrap: wrap; gap: 8px 14px; font-size: 12px; color: var(--text-3, #777); }`,
    `#${PANEL_PAGE} .pb-frame-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }`,
    `#${PANEL_PAGE} .pb-frame-controls input, #${PANEL_PAGE} .pb-frame-controls select { width: auto; min-width: 72px; }`,
    `#${PANEL_PAGE} .pb-key-grid { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }`,
    `#${PANEL_PAGE} .pb-key-row { display: flex; gap: 6px; }`,
    `#${PANEL_PAGE} .pb-key { flex: 1; min-width: 0; border: 1px solid var(--line, #ddd); background: var(--panel-3, #f0f0f0); border-radius: 8px; padding: 10px 6px; font-size: 13px; color: var(--text-2, #333); touch-action: none; user-select: none; }`,
    `#${PANEL_PAGE} .pb-key.wide { flex: 2; }`,
    `#${PANEL_PAGE} .pb-key.action { background: var(--accent, #2f6fed); color: #fff; border-color: var(--accent, #2f6fed); }`,
    `#${PANEL_PAGE} .pb-key:active { filter: brightness(0.9); }`,
    `#${PANEL_PAGE} .pb-key-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }`,
    `#${PANEL_PAGE} .pb-key-actions .pb-key { flex: 0 1 auto; padding: 8px 12px; }`,
    `#${PANEL_PAGE} .pb-joystick-row { display: flex; justify-content: space-between; gap: 12px; margin: 12px 0 4px; }`,
    `#${PANEL_PAGE} .pb-joystick { position: relative; width: 112px; height: 112px; border: 1px solid var(--line, #ddd); border-radius: 50%; background: var(--panel-3, #f0f0f0); touch-action: none; user-select: none; display: flex; align-items: center; justify-content: center; }`,
    `#${PANEL_PAGE} .pb-stick-knob { position: absolute; width: 46px; height: 46px; border-radius: 50%; background: var(--accent, #2f6fed); opacity: 0.9; pointer-events: none; }`,
    `#${PANEL_PAGE} .pb-joystick span { position: absolute; bottom: 10px; font-size: 11px; color: var(--text-3, #777); pointer-events: none; }`,
    `#${PANEL_PAGE} .pb-mouse-row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; }`,
    `#${PANEL_PAGE} .pb-mouse-row .pb-key { flex: 0 1 auto; padding: 8px 12px; }`,
    `@media (max-width: 900px) { #${PANEL_PAGE} .pb-grid, #${PANEL_PAGE} .pb-two-col { grid-template-columns: 1fr; } #${PANEL_PAGE} .pb-meta { grid-template-columns: 1fr; } }`
  ].join('\n');
  document.head.appendChild(style);

  const page = document.createElement('section');
  page.id = PANEL_PAGE;
  page.className = 'page';
  page.hidden = true;
  page.innerHTML = [
    '<header class="page-head"><div><h2>Bridge 连接</h2><p>查看 MC 模组桥接状态，配置本机/局域网地址、Token 与服务端绑定。</p></div>',
    '<button class="pb-chip" id="pbBridgeRefresh" type="button">刷新</button></header>',
    '<div class="pb-body">',
    '<div class="pb-grid">',
    '<div class="pb-card"><h3>连接状态 <span class="pb-pill" id="pbBridgeStatusPill">未检测</span></h3>',
    '<p id="pbBridgeStatusText">点击刷新或测试连接，检查模组 HTTP 桥接是否可达。</p>',
    '<dl class="pb-meta" id="pbBridgeStatusMeta"></dl></div>',
    '<div class="pb-card"><h3>局域网地址</h3><p>绑定为 LAN 时，其他设备可用下面的地址访问；绑定为 LOOPBACK 时仅本机可访问。</p>',
    '<div class="pb-address-list" id="pbBridgeLanList"></div></div>',
    '</div>',
    '<div class="pb-card"><h3>画面同步 <span class="pb-pill" id="pbBridgeFramePill">未开始</span></h3>',
    '<div class="pb-frame-wrap">',
    '<img class="pb-frame-img" id="pbBridgeFrameImg" alt="游戏画面预览" hidden>',
    '<div class="pb-frame-meta" id="pbBridgeFrameMeta">尚未拉取画面。</div>',
    '<div class="pb-frame-controls">',
    '<button class="pb-chip primary" id="pbBridgeFrameStart" type="button">开始预览</button>',
    '<button class="pb-chip" id="pbBridgeFrameStop" type="button">停止</button>',
    '<label>间隔(ms)<input id="pbBridgeFrameInterval" type="number" min="100" max="5000" step="100" value="500"></label>',
    '<label>缩放<select id="pbBridgeFrameScale"><option value="0.25">0.25</option><option value="0.5" selected>0.5</option><option value="0.75">0.75</option><option value="1">1.0</option></select></label>',
    '<label>质量<input id="pbBridgeFrameQuality" type="number" min="0.3" max="0.95" step="0.05" value="0.7"></label>',
    '</div></div></div>',
    '<div class="pb-card"><h3>远程输入 <span class="pb-pill" id="pbBridgeInputPill">未启用</span></h3>',
    '<p>手机端虚拟键盘注入到游戏客户端；动作键仍受模组游戏动作开关约束。</p>',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeRemoteEnabled"><span>启用远端输入注入</span></label></div>',
    '<div class="pb-field" style="margin-top:10px"><label>文本输入（发送到当前聚焦输入框）</label><div class="pb-two-col"><input id="pbBridgeRemoteText" placeholder="聊天框/命令框文本" spellcheck="false"><button class="pb-chip primary" id="pbBridgeRemoteType" type="button">发送文本</button></div></div>',
    '<div class="pb-joystick-row"><div class="pb-joystick" id="pbBridgeMoveStick"><div class="pb-stick-knob"></div><span>移动</span></div><div class="pb-joystick" id="pbBridgeLookStick"><div class="pb-stick-knob"></div><span>视角</span></div></div>',
    '<div class="pb-mouse-row"><button class="pb-key action" id="pbBridgeMouseLeft" type="button">左键 攻击</button><button class="pb-key action" id="pbBridgeMouseRight" type="button">右键 使用</button><button class="pb-key" id="pbBridgeMouseMiddle" type="button">中键 拾取</button></div>',
    '<div id="pbBridgeKeyboard"></div></div>',
    '<div class="pb-card"><h3>插件连接配置</h3><div class="pb-two-col">',
    '<div class="pb-field"><label>桥接地址</label><input id="pbBridgeBaseUrl" placeholder="http://127.0.0.1:25580" spellcheck="false"></div>',
    '<div class="pb-field"><label>请求超时（毫秒）</label><input id="pbBridgeTimeout" type="number" min="500" max="120000" step="500" value="5000"></div>',
    '</div><div class="pb-field"><label>Bearer Token</label><input id="pbBridgeToken" type="password" placeholder="留空表示不修改；局域网访问必须配置主 Token 或插件 Token" autocomplete="off" spellcheck="false">',
    '<p>Token 只保存在当前页面 VFS 配置中，不会回显到日志或聊天。</p></div>',
    '<div class="pb-end"><button class="pb-chip" id="pbBridgeResetLocal" type="button">重置为本机</button><button class="pb-chip" id="pbBridgeTest" type="button">测试连接</button><button class="pb-chip primary" id="pbBridgeSave" type="button">保存配置</button></div></div>',
    '<div class="pb-card"><h3>模组服务端绑定</h3><p>切换到 LAN 后，非回环设备必须携带有效 Token；应用后会重启桥接服务。</p><div class="pb-two-col">',
    '<div class="pb-field"><label>绑定模式</label><select id="pbBridgeBindSelect"><option value="LOOPBACK">LOOPBACK（仅本机）</option><option value="LAN">LAN（局域网可访问）</option></select></div>',
    '<div class="pb-field"><label>服务端口</label><input id="pbBridgeServerPort" type="number" min="1" max="65535" step="1" value="25580"></div>',
    '</div><div class="pb-two-col">',
    '<div class="pb-field"><label>主 Token（可选）</label><input id="pbBridgeMasterToken" type="password" placeholder="留空表示不修改主 Token" autocomplete="off" spellcheck="false"></div>',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeAllowCors" checked><span>允许浏览器跨域调用（CORS）</span></label></div>',
    '</div><div class="pb-end"><button class="pb-chip primary" id="pbBridgeApply" type="button">应用并重启桥接</button></div></div>',
    '<div class="pb-card"><h3>聊天行为</h3><p>控制模组捕获哪些玩家/系统消息，以及 AI 回复的前缀格式。</p><div class="pb-two-col">',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeChatEnabled" checked><span>启用聊天捕获</span></label></div>',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeWatchOther" checked><span>监听其他玩家</span></label></div>',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeIgnoreSelf" checked><span>忽略本地自身消息</span></label></div>',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeIncludeSystem"><span>包含系统消息</span></label></div>',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeCaptureActionbar"><span>捕获 Actionbar 提示</span></label></div>',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeCaptureTitles"><span>捕获标题/字幕</span></label></div>',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeCaptureToasts"><span>捕获 Toast 通知</span></label></div>',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeCaptureLocalChat"><span>捕获客户端本地聊天</span></label></div>',
    '<div class="pb-field"><label>AI 回复前缀</label><input id="pbBridgeReplyPrefix" placeholder="[AI]"></div>',
    '<div class="pb-field"><label>回复格式</label><select id="pbBridgeReplyStyle"><option value="PREFIX">[前缀] 消息</option><option value="PREFIX_AND_TARGET">[前缀] 目标: 消息</option></select></div>',
    '<div class="pb-field"><label>玩家过滤</label><select id="pbBridgeFilterMode"><option value="ALL">全部</option><option value="WHITELIST">白名单</option><option value="BLACKLIST">黑名单</option></select></div>',
    '<div class="pb-field"><label>过滤名单（逗号分隔）</label><input id="pbBridgeFilteredPlayers" placeholder="Steve, Alex"></div>',
    '<div class="pb-field"><label>最大历史条数</label><input id="pbBridgeMaxHistory" type="number" min="10" max="2000" step="10" value="200"></div>',
    '<div class="pb-field"><label>打包模式</label><select id="pbBridgeBatchMode"><option value="SINGLE">SINGLE 逐条发送</option><option value="BUFFERED">BUFFERED 缓冲打包</option></select></div>',
    '<div class="pb-field"><label>自动打包阈值（条）</label><input id="pbBridgeBatchThreshold" type="number" min="1" max="20" step="1" value="3"></div>',
    '<div class="pb-switch"><label><input type="checkbox" id="pbBridgeBatchIncludeSystem"><span>系统消息也进入缓冲</span></label></div>',
    '<div class="pb-field"><label>待打包缓冲上限（条）</label><input id="pbBridgeBatchPendingLimit" type="number" min="10" max="500" step="10" value="100"></div>',
    '</div><div class="pb-end"><button class="pb-chip primary" id="pbBridgeChatSave" type="button">保存聊天行为</button></div></div>',
    '<div class="pb-card"><h3>待打包消息</h3><p id="pbBridgePendingMeta">尚未查询</p><div class="pb-chat-list" id="pbBridgePendingList"></div>',
    '<div class="pb-end" style="margin-top:8px"><button class="pb-chip primary" id="pbBridgeFlushPending" type="button">立即打包（Ctrl+Enter）</button></div></div>',
    '<div class="pb-card"><h3>聊天历史与 AI 回复</h3><p id="pbBridgeChatMeta">尚未查询</p><div class="pb-chat-list" id="pbBridgeChatList"></div>',
    '<div class="pb-field" style="margin-top:12px"><label>回复正文</label><input id="pbBridgeReplyMessage" placeholder="输入要发送给游戏内玩家的 AI 回复" spellcheck="false"></div><div class="pb-two-col">',
    '<div class="pb-field"><label>目标玩家（可选）</label><input id="pbBridgeReplyTarget" placeholder="留空则不显示目标名"></div>',
    '<div class="pb-field"><label>覆盖前缀（可选）</label><input id="pbBridgeReplyPrefixOverride" placeholder="留空使用配置前缀"></div>',
    '</div><div class="pb-end"><button class="pb-chip" id="pbBridgeChatRefresh" type="button">刷新历史</button><button class="pb-chip danger" id="pbBridgeChatClear" type="button">清空历史</button><button class="pb-chip primary" id="pbBridgeReplySend" type="button">发送 AI 回复</button></div></div>',
    '</div>'
  ].join('\n');
  document.body.appendChild(page);

  const railTop = document.querySelector('nav.rail .rail-top') || document.querySelector('nav.rail');
  const navBtn = document.createElement('button');
  navBtn.type = 'button';
  navBtn.className = 'rail-btn';
  navBtn.dataset.page = PANEL_ID;
  navBtn.title = 'Bridge 连接';
  navBtn.setAttribute('aria-label', 'Bridge 连接');
  navBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
  if (railTop) railTop.appendChild(navBtn);

  panelEls = {
    pbBridgeRefresh: page.querySelector('#pbBridgeRefresh'),
    pbBridgeStatusPill: page.querySelector('#pbBridgeStatusPill'),
    pbBridgeStatusText: page.querySelector('#pbBridgeStatusText'),
    pbBridgeStatusMeta: page.querySelector('#pbBridgeStatusMeta'),
    pbBridgeLanList: page.querySelector('#pbBridgeLanList'),
    pbBridgeBaseUrl: page.querySelector('#pbBridgeBaseUrl'),
    pbBridgeTimeout: page.querySelector('#pbBridgeTimeout'),
    pbBridgeToken: page.querySelector('#pbBridgeToken'),
    pbBridgeResetLocal: page.querySelector('#pbBridgeResetLocal'),
    pbBridgeTest: page.querySelector('#pbBridgeTest'),
    pbBridgeSave: page.querySelector('#pbBridgeSave'),
    pbBridgeBindSelect: page.querySelector('#pbBridgeBindSelect'),
    pbBridgeServerPort: page.querySelector('#pbBridgeServerPort'),
    pbBridgeMasterToken: page.querySelector('#pbBridgeMasterToken'),
    pbBridgeAllowCors: page.querySelector('#pbBridgeAllowCors'),
    pbBridgeApply: page.querySelector('#pbBridgeApply'),
    pbBridgeChatEnabled: page.querySelector('#pbBridgeChatEnabled'),
    pbBridgeWatchOther: page.querySelector('#pbBridgeWatchOther'),
    pbBridgeIgnoreSelf: page.querySelector('#pbBridgeIgnoreSelf'),
    pbBridgeIncludeSystem: page.querySelector('#pbBridgeIncludeSystem'),
    pbBridgeCaptureActionbar: page.querySelector('#pbBridgeCaptureActionbar'),
    pbBridgeCaptureTitles: page.querySelector('#pbBridgeCaptureTitles'),
    pbBridgeCaptureToasts: page.querySelector('#pbBridgeCaptureToasts'),
    pbBridgeCaptureLocalChat: page.querySelector('#pbBridgeCaptureLocalChat'),
    pbBridgeReplyPrefix: page.querySelector('#pbBridgeReplyPrefix'),
    pbBridgeReplyStyle: page.querySelector('#pbBridgeReplyStyle'),
    pbBridgeFilterMode: page.querySelector('#pbBridgeFilterMode'),
    pbBridgeFilteredPlayers: page.querySelector('#pbBridgeFilteredPlayers'),
    pbBridgeMaxHistory: page.querySelector('#pbBridgeMaxHistory'),
    pbBridgeBatchMode: page.querySelector('#pbBridgeBatchMode'),
    pbBridgeBatchThreshold: page.querySelector('#pbBridgeBatchThreshold'),
    pbBridgeBatchIncludeSystem: page.querySelector('#pbBridgeBatchIncludeSystem'),
    pbBridgeBatchPendingLimit: page.querySelector('#pbBridgeBatchPendingLimit'),
    pbBridgeChatSave: page.querySelector('#pbBridgeChatSave'),
    pbBridgePendingMeta: page.querySelector('#pbBridgePendingMeta'),
    pbBridgePendingList: page.querySelector('#pbBridgePendingList'),
    pbBridgeFlushPending: page.querySelector('#pbBridgeFlushPending'),
    pbBridgeChatMeta: page.querySelector('#pbBridgeChatMeta'),
    pbBridgeChatList: page.querySelector('#pbBridgeChatList'),
    pbBridgeReplyMessage: page.querySelector('#pbBridgeReplyMessage'),
    pbBridgeReplyTarget: page.querySelector('#pbBridgeReplyTarget'),
    pbBridgeReplyPrefixOverride: page.querySelector('#pbBridgeReplyPrefixOverride'),
    pbBridgeChatRefresh: page.querySelector('#pbBridgeChatRefresh'),
    pbBridgeChatClear: page.querySelector('#pbBridgeChatClear'),
    pbBridgeReplySend: page.querySelector('#pbBridgeReplySend'),
    pbBridgeFramePill: page.querySelector('#pbBridgeFramePill'),
    pbBridgeFrameImg: page.querySelector('#pbBridgeFrameImg'),
    pbBridgeFrameMeta: page.querySelector('#pbBridgeFrameMeta'),
    pbBridgeFrameStart: page.querySelector('#pbBridgeFrameStart'),
    pbBridgeFrameStop: page.querySelector('#pbBridgeFrameStop'),
    pbBridgeFrameInterval: page.querySelector('#pbBridgeFrameInterval'),
    pbBridgeFrameScale: page.querySelector('#pbBridgeFrameScale'),
    pbBridgeFrameQuality: page.querySelector('#pbBridgeFrameQuality'),
    pbBridgeInputPill: page.querySelector('#pbBridgeInputPill'),
    pbBridgeRemoteEnabled: page.querySelector('#pbBridgeRemoteEnabled'),
    pbBridgeRemoteText: page.querySelector('#pbBridgeRemoteText'),
    pbBridgeRemoteType: page.querySelector('#pbBridgeRemoteType'),
    pbBridgeMoveStick: page.querySelector('#pbBridgeMoveStick'),
    pbBridgeLookStick: page.querySelector('#pbBridgeLookStick'),
    pbBridgeMouseLeft: page.querySelector('#pbBridgeMouseLeft'),
    pbBridgeMouseRight: page.querySelector('#pbBridgeMouseRight'),
    pbBridgeMouseMiddle: page.querySelector('#pbBridgeMouseMiddle'),
    pbBridgeKeyboard: page.querySelector('#pbBridgeKeyboard')
  };

  panelEls.pbBridgeRefresh.addEventListener('click', refreshPanel);
  panelEls.pbBridgeTest.addEventListener('click', testConnection);
  panelEls.pbBridgeSave.addEventListener('click', savePluginConfig);
  panelEls.pbBridgeResetLocal.addEventListener('click', resetLocal);
  panelEls.pbBridgeApply.addEventListener('click', applyServerBinding);
  panelEls.pbBridgeChatSave.addEventListener('click', saveChatConfig);
  panelEls.pbBridgeChatRefresh.addEventListener('click', refreshChatPanel);
  panelEls.pbBridgeChatClear.addEventListener('click', clearChatMessages);
  panelEls.pbBridgeReplySend.addEventListener('click', sendChatReply);
  panelEls.pbBridgeFlushPending.addEventListener('click', () => flushPendingMessages('panel'));

  panelEls.pbBridgeFrameStart.addEventListener('click', startFramePoll);
  panelEls.pbBridgeFrameStop.addEventListener('click', () => { disconnectWs(); stopFramePoll(); });
  panelEls.pbBridgeFrameInterval.addEventListener('change', applyFramePrefs);
  panelEls.pbBridgeFrameScale.addEventListener('change', applyFramePrefs);
  panelEls.pbBridgeFrameQuality.addEventListener('change', applyFramePrefs);
  panelEls.pbBridgeRemoteEnabled.addEventListener('change', saveRemoteConfig);
  panelEls.pbBridgeRemoteType.addEventListener('click', sendRemoteText);
  panelEls.pbBridgeRemoteText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendRemoteText();
    }
  });
  bindJoystick(panelEls.pbBridgeMoveStick, moveStickUpdate, () => {
    for (const key of Array.from(remoteState.moveKeys)) releaseRemoteKey(key);
  });
  bindJoystick(panelEls.pbBridgeLookStick, lookStickUpdate, () => {});
  bindRemoteMouseButton(panelEls.pbBridgeMouseLeft, 0);
  bindRemoteMouseButton(panelEls.pbBridgeMouseRight, 1);
  bindRemoteMouseButton(panelEls.pbBridgeMouseMiddle, 2);
  buildKeyboard();

  document.addEventListener('keydown', onPanelShortcut);

  navBtn.addEventListener('click', openPanel);

  const appEl = document.querySelector('.app');
  if (appEl) {
    panelObserver = new MutationObserver(() => {
      if (appEl.style.display !== 'none') hidePanel();
    });
    panelObserver.observe(appEl, { attributes: true, attributeFilter: ['style'] });
  }
  panelBuilt = true;
}

function hidePanel() {
  const page = panelEl(PANEL_PAGE);
  const navBtn = document.querySelector(`.rail-btn[data-page="${PANEL_ID}"]`);
  if (page) page.hidden = true;
  if (navBtn) navBtn.classList.remove('active');
}

function openPanel() {
  const builtin = document.querySelector('.rail-btn[data-page="bridge"]');
  if (builtin) {
    builtin.click();
    return '已打开模组内置 Bridge 连接页';
  }
  if (!panelBuilt) buildPanel();
  if (typeof AH !== 'undefined' && AH.app && AH.app.setPage) AH.app.setPage(PANEL_ID);
  ['pluginsPage', 'tasksPage', 'vfsPage', 'bridgePage'].forEach((pid) => {
    const el = document.getElementById(pid);
    if (el) el.hidden = true;
  });
  document.querySelectorAll('.rail-btn[data-page]').forEach((b) => {
    b.classList.toggle('active', b.dataset.page === PANEL_ID);
  });
  const page = panelEl(PANEL_PAGE);
  if (page) page.hidden = false;
  refreshPanel();
  return '已打开 Bridge 插件面板';
}

document.addEventListener('click', (event) => {
  const btn = event.target.closest && event.target.closest('.rail-btn[data-page]');
  if (btn && btn.dataset.page !== PANEL_ID) hidePanel();
}, true);

if (!document.getElementById('bridgePage')) {
  buildPanel();
}

if (typeof onUnload === 'function') {
  onUnload(cleanupPanel);
}

AgentAPI.defineTool('mcbridge_open_panel', {
  description: '打开 mcbridge 插件的 Bridge 连接面板，查看桥接状态并配置本机/局域网连接。',
  parameters: { type: 'object', properties: {} }
}, async () => openPanel());

AgentAPI.toast('mcbridge 插件已加载：已注册 Java 模组桥接工具');
