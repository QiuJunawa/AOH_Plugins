/* ===== PTD 模式 · 先规划，后执行 =====
 *
 * 在原版流程上只加三件事：
 *   1. 在第一条系统提示词后插入一条 PTD 约定（先规划，后执行）；
 *   2. 规划阶段自动使用「规划模型」，规划产出后自动切到「执行模型」；
 *   3. 关闭 PTD 后，当前对话继续按 PTD 跑完；直到下一条消息发出前，
 *      通知模型「此前的 PTD 约定作废，请按正常流程运行」，之后恢复正常。
 *
 * 模型均来自「设置 → 模型」里保存的 AI 预设；插件不修改当前激活预设，
 * 只通过宿主 beforeRequest 的 request.profile 做单次请求覆盖。
 */

const C = AgentAPI.cfg;

const PTD_PROMPT = [
  '【PTD 模式约定：先规划，后执行】',
  '1. 收到任务后，先在回复开头给出简短计划：目标、步骤，以及每步准备使用的工具或文件。',
  '2. 给出计划后立即按计划调用工具执行，不要停在计划阶段等待用户确认。',
  '3. 执行过程中如果发现计划偏离，先简要更新计划，再继续执行。',
  '4. 最终回答开头注明实际完成了哪些步骤；没有完成的要如实说明。'
].join('\n');

const REVOKE_PROMPT = [
  '【PTD 模式已关闭】',
  '此前关于「先规划、后执行」以及规划模型与执行模型分工的约定作废，请按正常流程运行，不再遵循 PTD 的分阶段要求。'
].join('\n');

const LS_KEY = 'aoh_ptd_sessions_v1';

/* sessionId -> 'ptd' | 'revoke' */
let sessionModes = {};

function loadModes() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    const j = raw ? JSON.parse(raw) : {};
    if (j && typeof j === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(j)) {
        if (v === 'ptd' || v === 'revoke') out[k] = v;
      }
      sessionModes = out;
    }
  } catch (e) { sessionModes = {}; }
}

function saveModes() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(sessionModes)); } catch (e) {}
}

function getMode(sid) { return sid && sessionModes[sid] ? sessionModes[sid] : 'normal'; }

function setMode(sid, mode) {
  if (!sid) return;
  if (!mode || mode === 'normal') delete sessionModes[sid];
  else sessionModes[sid] = mode;
  saveModes();
}

function isEnabled() { return !!C.get('ptdEnabled'); }

function profiles() {
  const list = C.get('profiles');
  return Array.isArray(list) ? list : [];
}

/* 返回可用预设名；没配置或预设已不存在时回退 null（即沿用当前激活预设）。 */
function resolveProfile(value) {
  const v = value == null ? '' : String(value).trim();
  if (!v) return null;
  const list = profiles();
  const hit = list.find((p) => p && p.name === v) || list[Number(v)];
  return hit && hit.name ? hit.name : null;
}

function profileLabel(value) {
  const list = profiles();
  const hit = list.find((p) => p && p.name === value) || list[Number(value)];
  if (!hit) return value ? value + '（预设不存在）' : '跟随当前预设';
  return (hit.name || hit.model || value) + (hit.model ? ' · ' + hit.model : '');
}

function hasAssistantSinceLastUser(conv) {
  if (!Array.isArray(conv)) return false;
  for (let i = conv.length - 1; i >= 0; i--) {
    const m = conv[i];
    if (!m) continue;
    if (m.role === 'user') return false;
    if (m.role === 'assistant') return true;
  }
  return false;
}

function sessionIdOfCtx(ctx) {
  return ctx && (ctx.sessionId || (ctx.session && ctx.session.id) || (ctx.run && ctx.run.session && ctx.run.session.id)) || '';
}

/* ---------- 1. 消息发出前：标记本轮用 PTD，或为关闭后的下一条消息挂起“作废”通知 ---------- */
const offBeforeSend = AgentAPI.registerHook('beforeSend', (ctx) => {
  const sid = sessionIdOfCtx(ctx);
  if (!sid) return;
  if (isEnabled()) {
    setMode(sid, 'ptd');
  } else {
    const mode = getMode(sid);
    if (mode === 'ptd' || mode === 'revoke') setMode(sid, 'revoke');
  }
  updatePaneStatus();
});

/* ---------- 2. 每次请求前：注入顶部 system + 按阶段选择模型 ---------- */
const offBeforeRequest = AgentAPI.registerHook('beforeRequest', (ctx) => {
  const run = ctx && ctx.run;
  const sid = run && run.session && run.session.id;
  if (!sid) return;

  const mode = getMode(sid);

  // 关闭后的过渡：整个这一轮都提醒“约定作废”，之后会话回正常。
  if (mode === 'revoke' || (run._ptdRevoked && !isEnabled())) {
    run._ptdRevoked = true;
    if (mode === 'revoke') setMode(sid, 'normal');
    updatePaneStatus();
    return { topSystem: [REVOKE_PROMPT] };
  }

  if (mode !== 'ptd') return;

  // 规划阶段：本轮最后一条 user 之后还没有 assistant 回复；执行阶段：已经产出规划。
  const planning = !hasAssistantSinceLastUser(ctx.conv);
  const profileName = planning ? resolveProfile(C.get('ptdPlannerProfile')) : resolveProfile(C.get('ptdExecutorProfile'));
  run._ptdPhase = planning ? 'plan' : 'execute';
  run._ptdModel = profileName || (C.get('model') || '');
  updatePaneStatus();

  const out = { topSystem: [PTD_PROMPT] };
  if (profileName) out.profile = profileName;
  return out;
});

/* ---------- 设置页：新增「PTD 模式」分组 ---------- */
let injectTimer = null;
let injectTries = 0;

function activatePane() {
  const nav = document.querySelector('.settings-nav');
  const pane = document.querySelector('.pane[data-pane="ptd"]');
  if (!nav || !pane) return;
  nav.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x.dataset.tab === 'ptd'));
  document.querySelectorAll('.settings-pane, .pane').forEach((p) => p.classList.toggle('active', p === pane));
  const panes = document.querySelector('.settings-panes');
  if (panes) panes.scrollTop = 0;
}

function fillProfileSelect(sel, value) {
  if (!sel) return;
  const list = profiles();
  sel.innerHTML = '';
  const opt0 = document.createElement('option');
  opt0.value = '';
  opt0.textContent = '跟随当前预设';
  sel.appendChild(opt0);
  list.forEach((p) => {
    if (!p) return;
    const opt = document.createElement('option');
    opt.value = p.name || '';
    opt.textContent = (p.name || '未命名') + (p.model ? ' · ' + p.model : '');
    sel.appendChild(opt);
  });
  if (value && !list.some((p) => p && p.name === value)) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = value + '（预设不存在）';
    sel.appendChild(opt);
  }
  sel.value = value || '';
}

function updatePaneStatus() {
  const el = document.getElementById('ptdStatus');
  if (!el) return;
  const active = Object.entries(sessionModes);
  const ptdCount = active.filter(([, v]) => v === 'ptd').length;
  const revokeCount = active.filter(([, v]) => v === 'revoke').length;
  const curSid = AH.chat && AH.chat.currentId;
  const curMode = getMode(curSid);
  const run = AH.chat && AH.chat.runs && AH.chat.runs.get && AH.chat.runs.get(curSid);
  let line = '当前对话状态：' + (curMode === 'ptd' ? ('PTD 模式' + (run && run._ptdPhase === 'execute' ? '（执行阶段）' : '（规划阶段）') + (run && run._ptdModel ? ' · ' + run._ptdModel : '')) : curMode === 'revoke' ? '下一条消息将通知约定作废' : '正常流程');
  line += '；仍在 PTD 中的对话：' + ptdCount + '；待发“作废”通知：' + revokeCount;
  el.textContent = line;
}

function refreshPane() {
  const enabled = document.getElementById('ptdEnabled');
  if (!enabled) return;
  enabled.checked = isEnabled();
  fillProfileSelect(document.getElementById('ptdPlannerProfile'), C.get('ptdPlannerProfile') || '');
  fillProfileSelect(document.getElementById('ptdExecutorProfile'), C.get('ptdExecutorProfile') || '');
  updatePaneStatus();
}

function ensureInjected() {
  try {
    const nav = document.querySelector('.settings-nav');
    const panes = document.querySelector('.settings-panes');
    if (!nav || !panes) return false;

    if (!nav.querySelector('[data-tab="ptd"]')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.tab = 'ptd';
      btn.textContent = 'PTD 模式';
      btn.addEventListener('click', () => { refreshPane(); activatePane(); });
      nav.appendChild(btn);
    }

    if (!document.querySelector('.pane[data-pane="ptd"]')) {
      const p = document.createElement('div');
      p.className = 'pane';
      p.dataset.pane = 'ptd';
      p.innerHTML =
        '<div class="field">'
        + '<label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">'
        + '<input type="checkbox" id="ptdEnabled" style="width:auto;accent-color:var(--accent)"> 开启 PTD 模式（先规划，后执行）</label>'
        + '<div style="font-size:11.5px;color:var(--text-3);line-height:1.7;margin-top:6px">'
        + '开启后，在第一条系统提示词后追加一条 PTD 约定，要求模型先给出计划再执行；规划阶段用「规划模型」，规划产出后自动切到「执行模型」。'
        + '关闭后，当前正在跑的对话会继续按 PTD 跑完；直到这个对话的下一条消息发出前，才会通知模型「此前的约定作废，请按正常流程运行」。</div>'
        + '</div>'
        + '<div class="field"><label>规划模型</label><select id="ptdPlannerProfile"></select></div>'
        + '<div class="field"><label>执行模型</label><select id="ptdExecutorProfile"></select></div>'
        + '<div class="field" style="font-size:11.5px;color:var(--text-3);line-height:1.7">'
        + '下拉选项来自「设置 → 模型」里保存的 AI 预设。选择「跟随当前预设」时，该阶段使用当前激活预设。'
        + '插件不会修改当前激活预设，只对单次请求做模型覆盖，所以多个对话可以同时使用不同配置。</div>'
        + '<div class="field" id="ptdStatus" style="font-size:11.5px;color:var(--text-2);line-height:1.7"></div>';
      panes.appendChild(p);

      const save = () => {
        const enabledNow = !!document.getElementById('ptdEnabled').checked;
        const was = isEnabled();
        C.patch({
          ptdEnabled: enabledNow,
          ptdPlannerProfile: document.getElementById('ptdPlannerProfile').value || '',
          ptdExecutorProfile: document.getElementById('ptdExecutorProfile').value || ''
        });
        if (was && !enabledNow) {
          AgentAPI.toast('PTD 模式已关闭：当前对话继续跑完，下一条消息发出前会通知模型约定作废', 'ok', 3600);
        } else if (!was && enabledNow) {
          AgentAPI.toast('PTD 模式已开启：下一条消息开始先规划后执行', 'ok', 2600);
        } else if (enabledNow) {
          AgentAPI.toast('PTD 设置已保存', 'ok', 1800);
        }
        updatePaneStatus();
      };
      p.querySelector('#ptdEnabled').addEventListener('change', save);
      p.querySelector('#ptdPlannerProfile').addEventListener('change', save);
      p.querySelector('#ptdExecutorProfile').addEventListener('change', save);
    }

    refreshPane();
    return true;
  } catch (e) {
    console.warn('[ptd] 设置页注入失败', e);
    return false;
  }
}

function scheduleInject() {
  if (ensureInjected()) return;
  if (injectTries++ >= 20) return;
  injectTimer = setTimeout(scheduleInject, 500);
}

/* ---------- 状态工具 ---------- */
AgentAPI.defineTool('ptd_status', {
  description: 'PTD 模式：查看当前 PTD 开关、规划模型/执行模型配置，以及各对话处于 PTD / 待作废 / 正常流程的状态。无参数。',
  parameters: { type: 'object', properties: {} }
}, () => {
  const lines = [];
  lines.push('PTD 模式：' + (isEnabled() ? '已开启' : '已关闭'));
  lines.push('规划模型：' + profileLabel(C.get('ptdPlannerProfile') || ''));
  lines.push('执行模型：' + profileLabel(C.get('ptdExecutorProfile') || ''));
  if (isEnabled()) {
    if (C.get('ptdPlannerProfile') && !resolveProfile(C.get('ptdPlannerProfile'))) lines.push('⚠ 规划模型对应的预设已不存在，将回退到当前激活预设');
    if (C.get('ptdExecutorProfile') && !resolveProfile(C.get('ptdExecutorProfile'))) lines.push('⚠ 执行模型对应的预设已不存在，将回退到当前激活预设');
  }
  const curSid = AH.chat && AH.chat.currentId;
  const curMode = getMode(curSid);
  const run = AH.chat && AH.chat.runs && AH.chat.runs.get && AH.chat.runs.get(curSid);
  lines.push('当前对话：' + (curMode === 'ptd'
    ? ('PTD 模式（' + (run && run._ptdPhase === 'execute' ? '执行阶段' : '规划阶段') + (run && run._ptdModel ? '，当前模型 ' + run._ptdModel : '') + '）')
    : curMode === 'revoke' ? '下一条消息将通知“约定作废”并恢复正常流程' : '正常流程'));
  const others = Object.entries(sessionModes).filter(([sid]) => sid !== curSid);
  if (others.length) {
    lines.push('其他对话：' + others.map(([sid, m]) => sid + '=' + (m === 'ptd' ? 'PTD' : '待作废')).join('，'));
  }
  return lines.join('\n');
});

/* ---------- 启动与卸载 ---------- */
loadModes();
scheduleInject();
onUnload(() => {
  if (injectTimer) { clearTimeout(injectTimer); injectTimer = null; }
  offBeforeSend();
  offBeforeRequest();
  const navBtn = document.querySelector('.settings-nav [data-tab="ptd"]');
  if (navBtn) navBtn.remove();
  const pane = document.querySelector('.pane[data-pane="ptd"]');
  if (pane) pane.remove();
});