// 介面：側欄（物品庫/房間/擺法）、檢視器、距離輸入、各種對話框
import {
  S, on, emit, P, L, lib, isRug, isRound, isWall, isModel, isGlb, onTop, isCloth, isThrow, selItem, checkpoint, changed, undo, redo, histState,
  loadAll, flushSaves, newProject, newLayout, addProject, openProject, removeProject, saveProjectNow, pruneMeasures,
  saveLib, deleteLib, usage, putImage, delImage, getImg, saveSettings, exportData, importData,
} from './state.js?v=0.17.0';
import { uid, cm, toMM, esc, normDeg } from './util.js?v=0.17.0';
import { buildRoom, wallEdges, cornerName, isInterior, nm, doorFrame, doorAngle, doorLeafH, supportOf, itemCorners } from './geom.js?v=0.17.0';
import { Plan2D } from './plan2d.js?v=0.17.0';
import { rectify } from './rectify.js?v=0.17.0';
import { FACE_SETS, faceSet, faceName, faceDims, faceOrient, resolveFace, faceTexIds } from './faces.js?v=0.17.0';
import { DRAPES, clothOf, pinsOf, pointAt, limitPin, throwUnder, onClothReady } from './cloth.js?v=0.17.0';
import { db } from './db.js?v=0.17.0';
import { analyzeGlb, frontImage, readoutAt, driveOf, forgetGlb, lightOf } from './glbmodel.js?v=0.17.0';
import { sunPos, localDate, dayInfo, doyOf, mdOf, hm, bearingName, sunDir2 } from './sun.js?v=0.17.0';

const $ = s => document.querySelector(s);
const isMobile = () => matchMedia('(max-width: 760px)').matches;
const SHAPES = { box: '方塊傢俱', cyl: '圓形傢俱', rug: '地毯（矩形）', rugRound: '地毯（圓／橢圓）', wall: '牆面物件（畫、海報、鏡子）', cloth: '布（垂墜：掛毯、布簾、圍巾）', throw: '布（披蓋：桌巾、床罩）', model: '特製模型（FORSÅ 工作燈）', glb: '3D 模型（.glb，可帶可動零件）' };
// 特製模型的配色（與 forsa.js 一致；這裡只放名稱與色票，避免一開頁面就載入 3D 函式庫）
const MODEL_PALETTES = { mine: ['我的燈（黑・舊）', '#0b0b0c'], black: ['黑色', '#151516'], white: ['白色', '#efeee9'], nickel: ['鍍鎳', '#cfd0cd'], brass: ['黃銅色', '#c6a468'], turquoise: ['土耳其藍', '#2f9e9a'] };
let forsaMod = null;
const loadForsa = async () => (forsaMod ||= await import('./forsa.js?v=0.17.0'));
const selBox = () => { const p = P(); return p && S.sel ? (p.room.boxes || []).find(b => b.id === S.sel) || null : null; };
const hostOpts = (r, w) => `<option value="" ${!w.host ? 'selected' : ''}>牆面</option>` + (r.boxes || []).map((b, j) => `<option value="${b.id}" ${w.host === b.id ? 'selected' : ''}>${esc(nm(b, `量體 ${j + 1}`))} 正面（牆 ${b.wall + 1}）</option>`).join('');
const glassOpts = w => [['clear', '透明'], ['frosted', '霧面（壓花）'], ['mirror', '反光（單向鏡）']]
  .map(([v, t]) => `<option value="${v}" ${(w.glass || 'clear') === v ? 'selected' : ''}>${t}</option>`).join('');
const wallOpts = (walls, cur) => walls.map((x, i) => `<option value="${i}" ${cur === i ? 'selected' : ''}>牆 ${i + 1}（${cornerName(i)}→${cornerName((i + 1) % walls.length)}）</option>`).join('');
// 可折疊卡片：展開狀態記在這台裝置
const openCards = (() => { try { return new Set(JSON.parse(localStorage.getItem('rp-open') || '[]')); } catch { return new Set(); } })();
const saveOpen = () => { try { localStorage.setItem('rp-open', JSON.stringify([...openCards])); } catch { /* 無痕模式 */ } };
const card = (kind, id, title, summary, body) => `<details class="door ccard" data-${kind}="${id}" data-card="${id}" ${openCards.has(id) ? 'open' : ''}>
  <summary><span class="ctitle"><b>${esc(title)}</b><small>${esc(summary)}</small></span><button class="ghost x danger" data-del${kind}="${id}">刪除</button></summary>
  <div class="grid2 cbody">${body}</div></details>`;
const selWindow = () => { const p = P(); return p && S.sel ? (p.room.windows || []).find(w => w.id === S.sel) || null : null; };
const wallsNow = () => wallEdges(buildRoom(P().room).poly);
const wallName = (i, n) => `牆 ${i + 1}（${cornerName(i)}→${cornerName((i + 1) % n)}）`;

let plan, v3d = null, view = '2d';

// ---------- 小元件 ----------
let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2400);
}

function updateHint() {
  const h = $('#hint');
  const fine = matchMedia('(pointer: coarse)').matches ? '' : '（Shift 微調 0.1 cm）';
  let t = '';
  if (view === '3d') t = '';
  else if (plan.ev) {
    if (plan.ev.pick) t = '點一條邊作為基準：天花板、地板、牆角、門框、傢俱頂面或其他畫（點空白處取消）';
    else if (S.sel) t = `拖曳移動${fine}・點物件的「邊」→ 設定精確距離`;
    else t = '牆面視圖：點畫或窗戶來調整・從物品庫放入「牆面物件」・Esc 回平面圖';
  }
  else if (plan.mode === 'measure') t = plan.mpick ? '再點一條「平行」的邊 → 建立量測線' : '點兩條平行的邊建立量測線・點量測數字可刪除';
  else if (plan.pick) t = '點一條邊作為基準：牆、門框、或其他物件的邊（點空白處取消）';
  else if (selItem()) t = `拖曳移動${fine}・拖 ↻ 旋轉・點物件的「邊」→ 設定精確距離`;
  else if (!L()?.items.length) t = '從左側「物品庫」新增物品，再放進這個空間';
  else t = matchMedia('(pointer: coarse)').matches ? '點選物件開始調整・點牆可看牆面（掛畫、窗戶）・雙指縮放' : '點選物件開始調整・點牆可看牆面（掛畫、窗戶）・滾輪或觸控板縮放';
  h.textContent = t;
  h.hidden = !t || sun.on;
}

function modal(title, html, { wide } = {}) {
  const m = $('#modal');
  m.innerHTML = `<div class="mbox ${wide ? 'wide' : ''}"><div class="mhead"><b>${esc(title)}</b><button class="ghost x" data-close>✕</button></div><div class="mbody">${html}</div></div>`;
  m.hidden = false;
  const close = () => { m.hidden = true; m.innerHTML = ''; };
  m.querySelector('[data-close]').onclick = close;
  m.onclick = e => { if (e.target === m) close(); };
  return { el: m.querySelector('.mbody'), close };
}

const num = (v, fallback = 0) => { const n = toMM(v); return Number.isFinite(n) ? n : fallback; };

// 重新渲染面板但保留焦點（打字中不會被打斷）
function rerender(box, fn) {
  const a = document.activeElement;
  const key = a && box.contains(a) ? a.dataset.k : null;
  fn();
  if (key) { const n = box.querySelector(`[data-k="${CSS.escape(key)}"]`); n?.focus(); }
}

// ---------- 檢視器（選到的物件） ----------
function renderWinInspector(box, win) {
  const p = P(), j = p.room.windows.indexOf(win), walls = wallsNow();
  box.hidden = false;
  box.innerHTML = `
    <div class="ihead"><div><b>${esc(nm(win, `窗 ${j + 1}`))}</b><div class="mute small">${wallName(win.wall, walls.length)}・窗戶屬於房間，所有擺法方案共用</div></div>
      <button class="ghost x" data-a="close" title="取消選取">✕</button></div>
    <div class="grid3 form">
      <label>寬（cm）<input data-wk="w" type="number" inputmode="decimal" step="0.1" value="${cm(win.w)}"></label>
      <label>高（cm）<input data-wk="h" type="number" inputmode="decimal" step="0.1" value="${cm(win.h)}"></label>
      <label>窗台高（cm）<input data-wk="sill" type="number" inputmode="decimal" step="0.1" value="${cm(win.sill)}"></label>
    </div>
    <div class="grid2 form" style="margin-top:6px">
      <label>開在<select data-wk="host">${hostOpts(p.room, win)}</select></label>
      <label>玻璃<select data-wk="glass">${glassOpts(win)}</select></label>
    </div>
    <div class="btns"><button data-a="delwin" class="danger">刪除窗戶</button></div>
    <p class="tip">點窗戶的<b>邊</b>，再點天花板、地板、牆角或門框，就能輸入精確距離。</p>`;
  box.onchange = e => {
    const k = e.target.dataset.wk;
    if (k === 'host' || k === 'glass') { checkpoint(); setWinOpt(p.room, win, k, e.target.value); changed(); return; }
    const v = toMM(e.target.value);
    if (!k || !(v >= 0)) return;
    checkpoint(); win[k] = v; changed();
  };
  box.onclick = e => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'close') { S.sel = null; emit('selection'); }
    if (a === 'delwin') { checkpoint(); p.room.windows = p.room.windows.filter(w => w.id !== win.id); S.sel = null; changed(); emit('selection'); }
  };
}

// 窗戶開在量體上時，牆號跟著量體
function setWinOpt(room, win, k, v) {
  if (k === 'glass') { win.glass = v; return; }
  win.host = v || null;
  const b = room.boxes.find(x => x.id === win.host);
  if (b) { win.wall = b.wall; win.off = Math.max(b.off, Math.min(win.off, b.off + b.w - win.w)); }
}

function renderBoxInspector(box, bx) {
  const p = P(), j = p.room.boxes.indexOf(bx), walls = wallsNow();
  box.hidden = false;
  box.innerHTML = `
    <div class="ihead"><div><b>${esc(nm(bx, `量體 ${j + 1}`))}</b><div class="mute small">${wallName(bx.wall, walls.length)}・貼牆凸出的箱體，屬於房間結構</div></div>
      <button class="ghost x" data-a="close" title="取消選取">✕</button></div>
    <div class="grid3 form">
      <label>寬（cm）<input data-bk="w" type="number" inputmode="decimal" step="0.1" value="${cm(bx.w)}"></label>
      <label>凸出（cm）<input data-bk="depth" type="number" inputmode="decimal" step="0.1" value="${cm(bx.depth)}"></label>
      <label>底離地（cm）<input data-bk="bottom" type="number" inputmode="decimal" step="0.1" value="${cm(bx.bottom)}"></label>
    </div>
    <label class="chk"><input type="checkbox" data-bk="toCeil" ${bx.toCeil ? 'checked' : ''}> 頂到天花板</label>
    ${bx.toCeil ? '' : `<div class="form"><label>高（cm）<input data-bk="h" type="number" inputmode="decimal" step="0.1" value="${cm(bx.h)}"></label></div>`}
    <div class="btns"><button data-a="addwin">在正面開窗</button><button data-a="delbox" class="danger">刪除量體</button></div>
    <p class="tip">量體的邊可以當距離基準（例如書架頂端距量體底部）。${bx.toCeil ? '頂到天花板時只能左右移動。' : ''}</p>`;
  box.onchange = e => {
    const k = e.target.dataset.bk;
    if (!k) return;
    checkpoint();
    if (k === 'toCeil') { bx.toCeil = e.target.checked; if (!bx.toCeil && !bx.h) bx.h = Math.max(100, p.room.height - bx.bottom); }
    else { const v = toMM(e.target.value); if (v >= 0) bx[k] = v; }
    changed();
  };
  box.onclick = e => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'close') { S.sel = null; emit('selection'); }
    if (a === 'addwin') {
      checkpoint();
      const top = bx.toCeil ? p.room.height : bx.bottom + bx.h;
      const w = Math.min(600, bx.w - 100), h = Math.min(500, top - bx.bottom - 100);
      const win = { id: uid(), wall: bx.wall, host: bx.id, glass: 'clear', off: bx.off + (bx.w - w) / 2, w, h, sill: bx.bottom + 50 };
      p.room.windows.push(win); S.sel = win.id; changed(); emit('selection');
    }
    if (a === 'delbox') {
      checkpoint();
      p.room.boxes = p.room.boxes.filter(b => b.id !== bx.id);
      p.room.windows.forEach(w => { if (w.host === bx.id) w.host = null; });
      S.sel = null; changed(); emit('selection');
    }
  };
}

// 檯燈：整盞旋轉、七個關節、開關燈；拖滑桿時即時更新 2D／3D，放開才存檔
function renderModelInspector(box, it, li) {
  const sup = supportOf(L(), it, lib);
  const pose = { ...(it.pose || {}) };
  box.hidden = false;
  box.classList.add('wide');
  box.innerHTML = `
    <div class="ihead"><div><b>${esc(li.name)}</b><div class="mute small">特製模型・${esc(MODEL_PALETTES[li.palette || 'mine'][0])}・${sup ? `放在「${esc(sup.name)}」上（高 ${cm(sup.h)} cm）` : '放在地板上'}</div></div>
      <button class="ghost x" data-a="close" title="取消選取">✕</button></div>
    <div class="msliders">
      <label class="slider"><span class="top"><span>整盞燈旋轉（連底座）</span><span data-v="rot">${Math.round(it.rot)}°</span></span><input type="range" data-j="rot" min="0" max="359" step="1" value="${Math.round(it.rot)}"></label>
      ${'<span class="jload mute small">載入關節…</span>'}
    </div>
    <div class="btns">
      <button data-a="light" class="${it.light !== false ? 'on' : ''}">${it.light !== false ? '💡 燈開著' : '燈關著'}</button>
      <button data-a="resetpose">回到預設姿勢</button>
      <button data-a="lock" class="${it.locked ? 'on' : ''}">${it.locked ? '🔒 已鎖定' : '🔓 鎖定'}</button>
      <button data-a="edit">編輯物品</button><button data-a="del" class="danger">移出</button>
    </div>
    <p class="tip">拖到桌子或櫃子上，燈會自動坐到頂面。關節轉到會撞到燈臂或桌面時會停住。在 3D 裡點燈也能選取。</p>`;
  const wrap = box.querySelector('.msliders');
  loadForsa().then(F => {
    if (!wrap.isConnected) return; // 期間又重繪過，交給新的那次
    wrap.querySelector('.jload')?.remove();
    const full = F.fullPose(it.pose);
    wrap.insertAdjacentHTML('beforeend', F.JOINTS.map(([k, label, mn, mx]) =>
      `<label class="slider"><span class="top"><span>${label}</span><span data-v="${k}">${full[k]}°</span></span><input type="range" data-j="${k}" min="${mn}" max="${mx}" step="1" value="${full[k]}"></label>`).join(''));
  });
  let dragging = false;
  const live = () => { plan.draw(); v3d?.updateModel(it); };
  box.oninput = async e => {
    const k = e.target.dataset.j;
    if (!k) return;
    if (it.locked) { toast('已鎖定，先解鎖才能調整'); e.target.value = k === 'rot' ? it.rot : F_full()[k]; return; }
    if (!dragging) { checkpoint(); dragging = true; }
    const target = +e.target.value;
    if (k === 'rot') { it.rot = target; }
    else {
      const F = await loadForsa();
      const ok = F.clampJoint(it.pose, k, target);
      it.pose = { ...(it.pose || {}), [k]: ok };
      if (ok !== target) { e.target.value = ok; toast('到極限了：再轉會撞到燈臂或桌面'); }
    }
    const v = box.querySelector(`[data-v="${k}"]`); if (v) v.textContent = `${k === 'rot' ? it.rot : it.pose[k]}°`;
    live();
  };
  const F_full = () => ({ ...(forsaMod ? forsaMod.fullPose(it.pose) : pose) });
  box.onchange = e => { if (e.target.dataset.j) { dragging = false; changed(); } };
  box.onclick = e => {
    const a = e.target.closest('button')?.dataset.a;
    if (!a) return;
    if (a === 'close') { S.sel = null; emit('selection'); return; }
    if (a === 'edit') { openLibForm(li); return; }
    checkpoint();
    if (a === 'light') it.light = it.light === false;
    if (a === 'resetpose') it.pose = {};
    if (a === 'lock') it.locked = !it.locked;
    if (a === 'del') { L().items = L().items.filter(x => x.id !== it.id); S.sel = null; }
    changed(); emit('selection');
  };
}

// 匯入的 3D 模型：旋轉；可動模型每個輸入一根滑桿、主驅動可播放、零件可單獨看、讀數跟著輸入走
// 網站附的可動模型（models/）：按了才下載，之後和自己匯入的 .glb 完全一樣
const BUILTIN_GLB = [
  { file: 'forsa.glb', name: 'FORSÅ 工作燈（黑）' },
  { file: 'cp-jnf04.glb', name: '寵物餵食機 CP-JNF04' },
  { file: 'sampo-am-pa28l.glb', name: '聲寶冷氣 AM-PA28L 室內機', hang: true },
];
const GLB_UNIT = { deg: '°', rad: ' rad', mm: ' mm', bar: ' bar' };
const fmtIn = (inp, v) => (inp.unit === 'deg' ? `${Math.round(v)}°` : inp.unit === 'rad' ? `${Math.round((v * 180) / Math.PI)}°` : inp.unit ? `${+v.toFixed(2)}${GLB_UNIT[inp.unit] || ' ' + inp.unit}` : `${Math.round(((v - inp.min) / (inp.max - inp.min || 1)) * 100)}%`);
function renderGlbInspector(box, it, li) {
  const hung = isWall(li), walls = wallsNow(), sup = hung ? null : supportOf(L(), it, lib);
  const meta = li.glbMeta, drive = driveOf(meta);
  const val = inp => it.motion?.[inp.id] ?? inp.default ?? inp.min;
  box.hidden = false;
  box.classList.add('wide');
  const sliders = (meta?.inputs || []).map(inp => {
    const step = (inp.max - inp.min) / (inp.unit === 'deg' ? Math.round(inp.max - inp.min) : 200);
    return `<label class="slider"><span class="top"><span>${esc(inp.label)}</span><span data-v="${esc(inp.id)}">${fmtIn(inp, val(inp))}</span></span><input type="range" data-in="${esc(inp.id)}" min="${inp.min}" max="${inp.max}" step="${step}" value="${val(inp)}"></label>`;
  }).join('');
  box.innerHTML = `
    <div class="ihead"><div><b>${esc(li.name)}</b><div class="mute small">3D 模型・${cm(li.w)} × ${cm(li.d)} × ${cm(li.h)} cm・${hung ? '掛在牆上' : sup ? `放在「${esc(sup.name)}」上（高 ${cm(sup.h)} cm）` : '放在地板上'}</div></div>
      <button class="ghost x" data-a="close" title="取消選取">✕</button></div>
    ${hung ? `<div class="form"><label>掛在<select data-k="wall">${walls.map((w, i) => `<option value="${i}" ${it.wall === i ? 'selected' : ''}>${wallName(i, walls.length)}</option>`).join('')}</select></label>
      <label>中心離地（cm）<input data-k="elev" type="number" inputmode="decimal" step="0.1" value="${cm(it.elev)}"></label></div>` : ''}
    <div class="msliders">
      ${hung ? '' : `<label class="slider"><span class="top"><span>整個模型旋轉</span><span data-v="rot">${Math.round(it.rot)}°</span></span><input type="range" data-in="rot" min="0" max="359" step="1" value="${Math.round(it.rot)}"></label>`}
      ${sliders}
    </div>
    ${drive ? `<div class="btns">
      <button data-a="play" class="${it.play ? 'on' : ''}">${it.play ? '⏸ 暫停' : `▶ 播放（${esc(drive.label)}）`}</button>
      <label class="inl">速度<select data-k="speed">${[0.25, 0.5, 1, 2, 4].map(k => `<option value="${k}" ${(it.speed || 1) === k ? 'selected' : ''}>${k}×</option>`).join('')}</select></label>
    </div>` : ''}
    ${meta?.parts?.length ? `<label>單獨看<select data-k="part"><option value="">全部</option>${meta.parts.map(p => `<option value="${esc(p.id)}" ${it.part === p.id ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></label>` : ''}
    ${meta?.readouts?.length ? `<div class="readouts">${meta.readouts.map(r => `<div><span class="mute small">${esc(r.label)}</span> <b data-r="${esc(r.id)}"></b></div>`).join('')}</div>` : ''}
    <div class="btns">
      ${lightOf(meta) ? `<button data-a="light" class="${it.light !== false ? 'on' : ''}">${it.light !== false ? '💡 燈開著' : '燈關著'}</button>` : ''}
      <button data-a="resetmotion">回到預設姿勢</button>
      <button data-a="lock" class="${it.locked ? 'on' : ''}">${it.locked ? '🔒 已鎖定' : '🔓 鎖定'}</button>
      <button data-a="edit">編輯物品</button><button data-a="del" class="danger">移出</button>
    </div>
    <p class="tip">${meta ? (meta.inputs.some(i => i.advance) ? '這個模型會走路：播放時在原地踏步（不會真的走出去）。' : '') + '滑桿和播放只改模型的姿勢；' + (hung ? '位置在牆面視圖裡拖曳，點外框的邊可以設定精確距離。' : '拖到桌上會自動坐到桌面。') + '在 3D 裡點模型也能選取。' : '這個模型沒有可動資料，只能擺放。用 Teardown 匯出的機械模型才有可動零件。'}</p>`;
  const showReadouts = () => {
    for (const r of meta?.readouts || []) {
      const inp = meta.inputs.find(i => i.id === r.input), el = box.querySelector(`[data-r="${r.id}"]`);
      if (inp && el) el.textContent = `${+readoutAt(r, inp, val(inp)).toFixed(r.unit === 'bar' ? 1 : 0)} ${r.unit || ''}`;
    }
  };
  showReadouts();
  let dragging = false;
  const live = () => { plan.draw(); v3d?.updateGlb(it); };
  box.oninput = e => {
    const k = e.target.dataset.in;
    if (!k) return;
    if (it.locked && k === 'rot') { toast('已鎖定，先解鎖才能旋轉'); e.target.value = it.rot; return; }
    if (!dragging) { checkpoint(); dragging = true; }
    const v = +e.target.value;
    if (k === 'rot') it.rot = v;
    else it.motion = { ...(it.motion || {}), [k]: v };
    const inp = meta?.inputs.find(i => i.id === k);
    const lab = box.querySelector(`[data-v="${k}"]`);
    if (lab) lab.textContent = k === 'rot' ? `${Math.round(v)}°` : fmtIn(inp, v);
    showReadouts();
    live();
  };
  box.onchange = e => {
    if (e.target.dataset.in) { dragging = false; changed(); return; }
    const k = e.target.dataset.k;
    if (!k) return;
    if (k === 'wall') {
      const wi = +e.target.value;
      checkpoint();
      it.wall = wi; it.off = Math.max(li.w / 2, Math.min(it.off, walls[wi].len - li.w / 2)); changed();
      plan.openWall(wi, it.id);
      return;
    }
    if (k === 'elev') { const v = toMM(e.target.value); if (v >= 0) { checkpoint(); it.elev = v; changed(); } return; }
    checkpoint();
    if (k === 'speed') it.speed = +e.target.value;
    if (k === 'part') it.part = e.target.value || undefined;
    changed(); live();
  };
  box.onclick = e => {
    const a = e.target.closest('button')?.dataset.a;
    if (!a) return;
    if (a === 'close') { S.sel = null; emit('selection'); return; }
    if (a === 'edit') { openLibForm(li); return; }
    checkpoint();
    if (a === 'play') { it.play = !it.play; if (it.play && view === '2d') toast('切到 3D 就看得到它在動'); }
    if (a === 'light') it.light = it.light === false;
    if (a === 'resetmotion') { it.motion = {}; it.play = false; it.part = undefined; }
    if (a === 'lock') it.locked = !it.locked;
    if (a === 'del') { L().items = L().items.filter(x => x.id !== it.id); S.sel = null; }
    changed(); emit('selection'); live();
  };
}

function renderArtInspector(box, it, li) {
  const walls = wallsNow();
  const doorsHere = P().room.doors.map((d, j) => ({ d, j })).filter(o => o.d.wall === it.wall);
  box.hidden = false;
  box.innerHTML = `
    <div class="ihead"><div><b>${esc(li.name)}</b><div class="mute small">牆面物件・${cm(li.w)} × ${cm(li.h)} cm・厚 ${cm(li.d)}</div></div>
      <button class="ghost x" data-a="close" title="取消選取">✕</button></div>
    <div class="form">
      <label>掛在<select data-k="wall">${walls.map((w, i) => `<option value="${i}" ${it.wall === i ? 'selected' : ''}>${wallName(i, walls.length)}</option>`).join('')}</select></label>
      ${doorsHere.length ? `<label>貼在<select data-k="host"><option value="">牆面</option>${doorsHere.map(({ d, j }) => ['in', 'out'].map(f => `<option value="${d.id}|${f}" ${it.host === d.id && (it.face || 'in') === f ? 'selected' : ''}>${esc(nm(d, `門 ${j + 1}`))}（${f === 'in' ? '室內側' : '門外側'}）</option>`).join('')).join('')}</select></label>` : ''}
      <label>中心離地（cm）<input data-k="elev" type="number" inputmode="decimal" step="0.1" value="${cm(it.elev)}"></label>
      <label>朝外的面<select data-k="showBack"><option value="">正面</option><option value="1" ${it.showBack ? 'selected' : ''}>背面（翻過來掛）</option></select></label>
      ${it.showBack && resolveFace(li, 'back').kind === 'color' ? '<p class="mute small">背面還沒有照片：到物品庫 → 編輯物品 → 各面 → 背面 設定。</p>' : ''}
    </div>
    <div class="btns">
      <button data-a="lock" class="${it.locked ? 'on' : ''}">${it.locked ? '🔒 已鎖定' : '🔓 鎖定'}</button>
      <button data-a="dup">複製</button><button data-a="edit">編輯物品</button><button data-a="del" class="danger">移出</button>
    </div>
    <p class="tip">${it.locked ? '鎖定中：不會被拖動，但仍可當作其他物件的距離基準。' : '點畫的任一條<b>邊</b>，再點天花板、門框、傢俱頂面或其他畫的邊，就能輸入精確距離。'}</p>`;
  box.onchange = e => {
    const k = e.target.dataset.k;
    if (k === 'host') {
      // 換宿主時保持畫在牆上的實際位置不變（off 改成相對門的起點，或改回相對牆角）
      const [id, face] = e.target.value.split('|');
      const doors = P().room.doors, cur = doors.find(d => d.id === it.host), next = doors.find(d => d.id === id);
      const t = (cur ? cur.off : 0) + it.off;
      checkpoint();
      it.host = next ? next.id : null; it.face = next ? face : undefined;
      it.off = t - (next ? next.off : 0);
      changed();
      toast(next ? `已貼在${nm(next, '門')}的${face === 'in' ? '室內側' : '門外側'}，3D 開門時會一起轉` : '已改回掛在牆上');
      return;
    }
    if (k === 'wall') {
      const wi = +e.target.value;
      checkpoint();
      if (it.host) { const d = P().room.doors.find(x => x.id === it.host); if (d) it.off += d.off; it.host = null; }
      it.wall = wi; it.off = Math.min(Number.isFinite(it.off) ? it.off : walls[wi].len / 2, walls[wi].len - li.w / 2); changed();
      plan.openWall(wi, it.id);
    }
    if (k === 'elev') { const v = toMM(e.target.value); if (v >= 0) { checkpoint(); it.elev = v; changed(); } }
    if (k === 'showBack') {
      checkpoint();
      if (e.target.value) it.showBack = true; else delete it.showBack;
      changed(); emit('selection');
      toast(it.showBack ? '已翻面：背面朝房內（只影響這個擺法）' : '已改回正面朝房內');
    }
  };
  box.onclick = e => {
    const a = e.target.closest('button')?.dataset.a;
    if (!a) return;
    if (a === 'close') { S.sel = null; emit('selection'); return; }
    if (a === 'edit') { openLibForm(li); return; }
    checkpoint();
    if (a === 'lock') it.locked = !it.locked;
    if (a === 'dup') { const n = { ...it, id: uid(), off: it.off + li.w + 100, locked: false }; L().items.push(n); S.sel = n.id; }
    if (a === 'del') { L().items = L().items.filter(x => x.id !== it.id); S.sel = null; }
    changed(); emit('selection');
  };
}

// 桌巾：哪一面朝上、底下是哪件傢俱（可以直接選它，或把布對齊它的中心）
// 布底下碰到的傢俱（可以好幾件：兩張併在一起的桌子、床＋床頭櫃）
const underOf = it => throwUnder(it, lib(it.libId), L().items, lib, wallsNow()).map(id => L().items.find(x => x.id === id)).filter(Boolean);
function throwBlock(it, li) {
  const us = underOf(it), names = us.map(o => `「${esc(lib(o.libId).name)}」`);
  return `<div class="form">
      <div class="mute small">${(DRAPES[li.drape] || DRAPES.normal)[0]}・攤平 ${cm(li.w)} × ${cm(li.d)} cm</div>
      <label>朝上的面<select data-k="showBack"><option value="">正面</option><option value="1" ${it.showBack ? 'selected' : ''}>背面（翻過來鋪）</option></select></label>
      ${us.length ? `<div class="mute small">蓋在 ${names.join('、')} 上（布碰到的傢俱都會撐住它，不用另外設定）</div>
        <div class="btns"><button data-a="center">對齊${us.length > 1 ? '它們的整體' : names[0]}中心</button>${us.map((o, i) => `<button data-a="under" data-id="${o.id}">選取${names[i]}</button>`).join('')}</div>`
        : '<div class="mute small">底下沒有傢俱：布會平鋪在地上。把它拖到桌子或床上。</div>'}
    </div>`;
}

// 布：掛在哪面牆、哪一面朝外、釘子（固定點）
function renderClothInspector(box, it, li) {
  const walls = wallsNow(), W = walls[it.wall];
  const pins = pinsOf(it, li);
  const res = W ? clothOf(it, li, W, L().items, lib) : null;
  const circ = i => '①②③④⑤⑥'[i] || i + 1;
  box.hidden = false;
  box.innerHTML = `
    <div class="ihead"><div><b>${esc(li.name)}</b><div class="mute small">布・${cm(li.w)} × ${cm(li.h)} cm・${(DRAPES[li.drape] || DRAPES.normal)[0]}</div></div>
      <button class="ghost x" data-a="close" title="取消選取">✕</button></div>
    <div class="form">
      <label>掛在<select data-k="wall">${walls.map((w, i) => `<option value="${i}" ${it.wall === i ? 'selected' : ''}>${wallName(i, walls.length)}</option>`).join('')}</select></label>
      <label>朝外的面<select data-k="showBack"><option value="">正面</option><option value="1" ${it.showBack ? 'selected' : ''}>背面（翻過來掛）</option></select></label>
      <div class="lbl">釘子（固定點）</div>
      <p class="mute small">在立面圖上直接拖紅色的釘子，布會即時重新垂下。兩個釘子靠得比布寬還近，中間就會垂成 U 形。</p>
      <div class="seg small wrap" data-presets>
        <button type="button" data-pre="flat">兩角・平掛</button><button type="button" data-pre="swag">兩角收近・垂成 U</button>
        <button type="button" data-pre="corner">只釘一角</button><button type="button" data-pre="center">上緣中間一點</button>
      </div>
      ${pins.map((p, i) => `<div class="pinrow" data-pin="${i}">
        <div class="pinhead"><b>${circ(i)} 釘子</b>${pins.length > 1 ? `<button type="button" class="ghost x danger" data-a="rmpin" data-i="${i}">移除</button>` : ''}</div>
        <div class="grid2">
          <label>布上：距左邊（cm）<input data-pk="cu" type="number" inputmode="decimal" step="0.1" value="${cm(p.u * li.w)}"></label>
          <label>布上：距上緣（cm）<input data-pk="cv" type="number" inputmode="decimal" step="0.1" value="${cm(p.v * li.h)}"></label>
          <label>牆上：離地（cm）<input data-pk="elev" type="number" inputmode="decimal" step="0.1" value="${cm(it.elev + p.y)}"></label>
          ${i ? `<label>牆上：在 ① 右邊（cm）<input data-pk="dx" type="number" inputmode="decimal" step="0.1" value="${cm(p.x - pins[0].x)}"></label>` : '<p class="mute small">整塊布的左右位置：在立面圖拖動布，或點布的邊量距離。</p>'}
        </div></div>`).join('')}
      ${pins.length < 6 ? '<button type="button" data-a="addpin">＋ 加一個釘子</button>' : ''}
      ${res?.tight ? '<p class="warn small">釘子之間的距離比布上的距離還遠，布被拉緊了（實際上會扯破或拉不到）。</p>' : ''}
    </div>
    <div class="btns">
      <button data-a="lock" class="${it.locked ? 'on' : ''}">${it.locked ? '🔒 已鎖定' : '🔓 鎖定'}</button>
      <button data-a="dup">複製</button><button data-a="edit">編輯物品</button><button data-a="del" class="danger">移出</button>
    </div>
    <p class="tip">布的外框是實際垂下來的範圍：點外框的<b>邊</b>再點地板或傢俱頂面，就能設定「布的下緣離地多少」。</p>`;
  const setPins = (next, msg) => {
    if (it.locked) { toast('已鎖定，先解鎖才能調整'); renderInspector(); return; }
    checkpoint(); it.pins = next; changed(); emit('selection'); if (msg) toast(msg);
  };
  box.onchange = e => {
    const t = e.target, k = t.dataset.k, pk = t.dataset.pk;
    if (pk) {
      const i = +t.closest('[data-pin]').dataset.pin, v = toMM(t.value);
      if (!Number.isFinite(v)) return;
      const next = pins.map(p => ({ ...p })), p = next[i];
      if (pk === 'cu') p.u = Math.min(Math.max(v / li.w, 0), 1);
      if (pk === 'cv') p.v = Math.min(Math.max(v / li.h, 0), 1);
      if (pk === 'elev') p.y = v - it.elev;
      if (pk === 'dx') p.x = next[0].x + v;
      // 改布上的點或牆上的位置，都不能讓兩個釘子比布上的距離還開
      const lim = limitPin(li, next, i), moved = Math.hypot(lim.x - p.x, lim.y - p.y) > 1;
      next[i] = lim;
      return setPins(next, moved ? '布不夠長，釘子已移到剛好拉直的位置' : '');
    }
    if (k === 'wall') {
      const wi = +t.value;
      checkpoint();
      it.wall = wi; it.off = Math.min(Number.isFinite(it.off) ? it.off : walls[wi].len / 2, walls[wi].len - li.w / 2); changed();
      plan.openWall(wi, it.id);
    }
    if (k === 'showBack') {
      checkpoint();
      if (t.value) it.showBack = true; else delete it.showBack;
      changed(); emit('selection');
    }
  };
  box.onclick = e => {
    const b = e.target.closest('button');
    const pre = b?.dataset.pre, a = b?.dataset.a;
    const top = Math.max(...pins.map(p => p.y)); // 新的擺法釘在原本最高的釘子那個高度
    if (pre) {
      const w = li.w;
      const P2 = { flat: [[0, -w / 2], [1, w / 2]], swag: [[0, -w * 0.3], [1, w * 0.3]], corner: [[0, -w / 2]], center: [[0.5, 0]] }[pre];
      return setPins(P2.map(([u, x]) => ({ u, v: 0, x, y: top })));
    }
    if (!a) return;
    if (a === 'close') { S.sel = null; emit('selection'); return; }
    if (a === 'edit') { openLibForm(li); return; }
    if (a === 'addpin') {
      // 新釘子釘在布「現在」所在的位置，布不會被突然扯動
      const used = new Set(pins.map(p => `${p.u},${p.v}`));
      const [u, v] = [[0.5, 0], [0.25, 0], [0.75, 0], [0, 0], [1, 0], [0.5, 0.5]].find(([u, v]) => !used.has(`${u},${v}`)) || [0.5, 0.5];
      const q = res ? pointAt(res, u, v) : { x: (u - 0.5) * li.w, y: top };
      return setPins([...pins.map(p => ({ ...p })), { u, v, x: Math.round(q.x), y: Math.round(q.y) }], '已加釘子：在立面圖拖它，或在這裡填位置');
    }
    if (a === 'rmpin') return setPins(pins.filter((_, i) => i !== +b.dataset.i));
    checkpoint();
    if (a === 'lock') it.locked = !it.locked;
    if (a === 'dup') { const n = { ...it, id: uid(), off: it.off + li.w + 100, locked: false, pins: pins.map(p => ({ ...p })) }; L().items.push(n); S.sel = n.id; }
    if (a === 'del') { L().items = L().items.filter(x => x.id !== it.id); S.sel = null; }
    changed(); emit('selection');
  };
}

function renderInspector() {
  const box = $('#inspector');
  box.onchange = null; box.oninput = null;
  box.classList.remove('wide');
  const cur = selItem(), curLi = cur && lib(cur.libId);
  if (cur && isModel(curLi)) return renderModelInspector(box, cur, curLi); // 檯燈在 2D、3D 都能調
  if (cur && isGlb(curLi)) return renderGlbInspector(box, cur, curLi); // 匯入的模型也是
  if (view !== '2d') { box.hidden = true; return; }
  const win = selWindow();
  if (win) return renderWinInspector(box, win);
  const bx = selBox();
  if (bx) return renderBoxInspector(box, bx);
  const it = selItem();
  if (!it) { box.hidden = true; return; }
  const li = lib(it.libId);
  if (!li) { box.hidden = true; return; }
  if (isCloth(li)) return renderClothInspector(box, it, li);
  if (isWall(li) && isGlb(li)) return renderGlbInspector(box, it, li);
  if (isWall(li)) return renderArtInspector(box, it, li);
  box.hidden = false;
  box.innerHTML = `
    <div class="ihead"><div><b>${esc(li.name)}</b><div class="mute small">${SHAPES[li.shape]}・${cm(li.w)} × ${cm(li.d)} × ${cm(li.h)} cm</div></div>
      <button class="ghost x" data-a="close" title="取消選取">✕</button></div>
    <div class="row"><label>旋轉</label><input data-k="rot" type="number" inputmode="decimal" step="1" value="${+it.rot.toFixed(1)}"><span>°</span>
      <button data-a="ccw" title="逆時針 90°">⟲</button><button data-a="cw" title="順時針 90°">⟳</button></div>
    ${isThrow(li) ? throwBlock(it, li) : ''}
    <div class="btns">
      <button data-a="lock" class="${it.locked ? 'on' : ''}">${it.locked ? '🔒 已鎖定' : '🔓 鎖定'}</button>
      <button data-a="dup">複製</button>
      <button data-a="edit">編輯物品</button>
      <button data-a="del" class="danger">移出</button>
    </div>
    <p class="tip">${isThrow(li) ? '布攤平後從上方放下，落在底下的傢俱上。拖動或旋轉時先顯示原本的形狀，放手後重新垂下。' : it.locked ? '鎖定中：不會被拖動，但仍可當作其他物件的距離基準。' : '點物件的任一條<b>邊</b>，再點另一條邊（牆、門框、其他物件），就能輸入精確距離。'}</p>`;
  const sb = box.querySelector('[data-k="showBack"]');
  if (sb) sb.onchange = e => { checkpoint(); if (e.target.value) it.showBack = true; else delete it.showBack; changed(); };
  box.querySelector('[data-k="rot"]').onchange = e => {
    const v = parseFloat(e.target.value);
    if (!Number.isFinite(v)) return;
    checkpoint(); it.rot = normDeg(v); changed();
  };
  box.onclick = e => {
    const a = e.target.closest('button')?.dataset.a;
    if (!a) return;
    const cur = selItem();
    if (!cur) return;
    if (a === 'close') { S.sel = null; emit('selection'); return; }
    if (a === 'edit') { openLibForm(lib(cur.libId)); return; }
    if ((a === 'cw' || a === 'ccw') && cur.locked) { toast('已鎖定，先解鎖才能旋轉'); return; }
    checkpoint();
    if (a === 'under' || a === 'center') {
      const us = underOf(cur);
      if (!us.length) return;
      if (a === 'under') { S.sel = e.target.closest('button').dataset.id; emit('selection'); plan.draw(); return; }
      if (cur.locked) { toast('已鎖定，先解鎖才能移動'); return; }
      // 好幾件：取它們合起來的外框中心，方向跟最大的那件
      const big = us.reduce((m, o) => (lib(o.libId).w * lib(o.libId).d > lib(m.libId).w * lib(m.libId).d ? o : m));
      const r = (big.rot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      const pts = us.flatMap(o => itemCorners(o, lib(o.libId))).map(p => ({ u: p.x * c + p.y * s, v: -p.x * s + p.y * c }));
      const cu = (Math.min(...pts.map(p => p.u)) + Math.max(...pts.map(p => p.u))) / 2, cv = (Math.min(...pts.map(p => p.v)) + Math.max(...pts.map(p => p.v))) / 2;
      checkpoint(); cur.x = Math.round(cu * c - cv * s); cur.y = Math.round(cu * s + cv * c); cur.rot = big.rot; changed(); emit('selection');
      toast(us.length > 1 ? `已對齊 ${us.length} 件傢俱的整體中心` : `已對齊「${lib(big.libId).name}」的中心和方向`);
      return;
    }
    if (a === 'cw') cur.rot = normDeg(cur.rot + 90);
    if (a === 'ccw') cur.rot = normDeg(cur.rot - 90);
    if (a === 'lock') cur.locked = !cur.locked;
    if (a === 'dup') {
      const n = { ...cur, id: uid(), x: cur.x + 150, y: cur.y + 150, locked: false };
      L().items.push(n); S.sel = n.id;
    }
    if (a === 'del') {
      const lay = L();
      lay.items = lay.items.filter(x => x.id !== cur.id);
      pruneMeasures(lay); S.sel = null;
    }
    changed(); emit('selection');
  };
}

// ---------- 距離輸入 ----------
function showDistance({ current, rot, from, to, onApply, onCancel, noPin }) {
  const box = $('#distSheet');
  box.hidden = false;
  box.innerHTML = `
    <div class="dt">設定距離</div>
    <div class="mute small">${esc(from)} 的這條邊 ↔ ${esc(to)}</div>
    ${rot ? `<div class="warnline">兩條邊不平行，套用時會把物件旋轉 ${rot > 0 ? '+' : ''}${rot.toFixed(1)}° 讓它們對齊</div>` : ''}
    <div class="drow"><input id="distIn" type="number" inputmode="decimal" step="0.1" min="0" value="${cm(current)}"><span>cm</span></div>
    <label class="chk" ${noPin ? 'hidden' : ''}><input type="checkbox" id="distPin"> 同時釘一條量測線</label>
    <label class="chk"><input type="checkbox" id="distFlip"> 放到基準邊的另一側</label>
    <div class="btns end"><button data-a="cancel">取消</button><button data-a="ok" class="primary">套用</button></div>`;
  const inp = box.querySelector('#distIn');
  setTimeout(() => { inp.focus(); inp.select(); }, 30);
  const apply = () => {
    const d = toMM(inp.value);
    if (!Number.isFinite(d) || d < 0) { toast('請輸入 0 以上的數字'); return; }
    const pin = box.querySelector('#distPin').checked, flip = box.querySelector('#distFlip').checked;
    hideDistance();
    onApply(d, pin, flip);
  };
  inp.onkeydown = e => { if (e.key === 'Enter') apply(); if (e.key === 'Escape') { hideDistance(); onCancel(); } };
  box.onclick = e => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'ok') apply();
    if (a === 'cancel') { hideDistance(); onCancel(); }
  };
}
function hideDistance() { const b = $('#distSheet'); b.hidden = true; b.innerHTML = ''; }

// ---------- 物品庫 ----------
function thumbHTML(li) {
  const fc = resolveFace(li, isWall(li) || isThrow(li) ? 'front' : 'top');
  const img = fc.tex ? getImg(fc.tex) : null;
  const shape = isRound(li) ? 'round' : '';
  return img
    ? `<div class="thumb ${shape}" style="background-image:url(${img.src});background-color:${esc(li.color)}"></div>`
    : `<div class="thumb ${shape}" style="background:${esc(li.color)}"></div>`;
}

// 物品庫標籤篩選（選多個＝同時符合），記在這台裝置
const TAG_PRESETS = ['房東的', '自己的'];
const libFilter = (() => { try { return new Set(JSON.parse(localStorage.getItem('rp-libfilter') || '[]')); } catch { return new Set(); } })();
const saveFilter = () => { try { localStorage.setItem('rp-libfilter', JSON.stringify([...libFilter])); } catch { /* 無痕模式 */ } };
const allTags = () => [...new Set(S.library.flatMap(li => li.tags || []))].sort((a, b) => a.localeCompare(b, 'zh-Hant'));

function renderLib() {
  const box = $('#tab-lib');
  const lay = L();
  const tags = allTags();
  for (const t of [...libFilter]) if (!tags.includes(t)) libFilter.delete(t);
  const all = [...S.library].sort((a, b) => (isRug(b) - isRug(a)) || a.name.localeCompare(b.name, 'zh-Hant'));
  const items = all.filter(li => [...libFilter].every(t => (li.tags || []).includes(t)));
  box.innerHTML = `
    <button class="primary block" data-a="new">＋ 新增物品</button>
    <p class="mute small">物品庫在所有空間共用。改了尺寸或外觀，每個空間都會一起更新。</p>
    ${tags.length ? `<div class="tagbar"><button class="tagf ${libFilter.size ? '' : 'on'}" data-a="tagall">全部 ${all.length}</button>${tags.map(t => `<button class="tagf ${libFilter.has(t) ? 'on' : ''}" data-a="tag" data-tag="${esc(t)}">${esc(t)} ${all.filter(li => (li.tags || []).includes(t)).length}</button>`).join('')}</div>` : ''}
    <div class="libList">${items.map(li => {
      const n = lay ? lay.items.filter(i => i.libId === li.id).length : 0;
      return `<div class="libCard" data-id="${li.id}">
        ${thumbHTML(li)}
        <div class="lc-main"><b>${esc(li.name)}</b>
          <div class="mute small">${isWall(li) && !isGlb(li) ? `${cm(li.w)} × ${cm(li.h)} cm・厚 ${cm(li.d)}` : `${cm(li.w)} × ${cm(li.d)} × ${cm(li.h)} cm`}</div>
          <div class="tags">${isRug(li) ? '<span class="tag">地毯</span>' : ''}${isCloth(li) || isThrow(li) ? '<span class="tag">布</span>' : isWall(li) ? '<span class="tag">牆面</span>' : ''}${(li.tags || []).map(t => `<button class="tag ${libFilter.has(t) ? 'on' : ''}" data-a="tag" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}${n ? `<span class="tag on">此方案 ×${n}</span>` : ''}</div>
        </div>
        <div class="lc-act"><button data-a="place" class="primary">放入</button><button data-a="edit">編輯</button></div>
      </div>`;
    }).join('') || (all.length ? '<div class="empty">沒有同時符合這些標籤的物品。</div>' : '<div class="empty">還沒有物品。<br>先新增你的地毯或傢俱吧。</div>')}</div>`;
}

$('#tab-lib').addEventListener('click', e => {
  const btn = e.target.closest('button'), a = btn?.dataset.a;
  if (!a) return;
  if (a === 'tagall') { libFilter.clear(); saveFilter(); renderLib(); return; }
  if (a === 'tag') { const t = btn.dataset.tag; libFilter.has(t) ? libFilter.delete(t) : libFilter.add(t); saveFilter(); renderLib(); return; }
  if (a === 'new') return openLibForm(null);
  const li = lib(e.target.closest('.libCard')?.dataset.id);
  if (!li) return;
  if (a === 'edit') openLibForm(li);
  if (a === 'place') placeItem(li);
});

function placeItem(li) {
  const lay = L();
  if (isWall(li)) {
    const walls = wallsNow(), wi = plan.ev ? plan.ev.wall : 0, H = P().room.height;
    checkpoint();
    const it = { id: uid(), libId: li.id, wall: wi, off: Math.round(walls[wi].len / 2), elev: Math.min(Math.max(li.h / 2 + 50, 1450), H - li.h / 2 - 50), locked: false };
    if (isGlb(li)) { it.motion = {}; it.play = false; }
    lay.items.push(it);
    changed();
    if (isMobile()) closeSheet();
    if (view !== '2d') setView('2d');
    plan.openWall(wi, it.id);
    toast(`已掛到牆 ${wi + 1}（右側面板可換牆）`);
    return;
  }
  const poly = buildRoom(P().room).poly;
  const xs = poly.map(q => q.x), ys = poly.map(q => q.y);
  let x = Math.round((Math.min(...xs) + Math.max(...xs)) / 20) * 10, y = Math.round((Math.min(...ys) + Math.max(...ys)) / 20) * 10;
  while (lay.items.some(i => Math.abs(i.x - x) < 1 && Math.abs(i.y - y) < 1)) { x += 150; y += 150; }
  // 桌巾：有選取傢俱就直接鋪在它上面
  const under = isThrow(li) ? selItem() : null, ul = under && lib(under.libId);
  const onto = ul && !isWall(ul) && !isRug(ul) && !onTop(ul) && !isThrow(ul) ? under : null;
  if (onto) { x = onto.x; y = onto.y; }
  checkpoint();
  const it = { id: uid(), libId: li.id, x, y, rot: onto ? onto.rot : 0, locked: false };
  if (isModel(li)) { it.pose = {}; it.light = true; }
  if (isGlb(li)) { it.motion = {}; it.play = false; }
  lay.items.push(it);
  S.sel = it.id;
  changed(); emit('selection');
  if (isMobile()) closeSheet();
  if (view !== '2d') setView('2d');
  toast(isThrow(li) ? (onto ? `已鋪在「${ul.name}」上` : `已放入「${li.name}」：拖到桌子或床上，它會自己垂下來（先選傢俱再按放入，會直接鋪上去）`) : `已放入「${li.name}」，拖曳它或點它的邊來定位`);
}

function openLibForm(src) {
  const isNew = !src;
  const f = src ? JSON.parse(JSON.stringify(src)) : { id: uid(), name: '', shape: 'box', w: 1000, d: 500, h: 750, color: '#b89a7a', texMode: 'none', tex: null, tileW: 300, tileH: 300, tags: [], notes: '', created: Date.now() };
  let newBlob = null, newURL = null;
  let glbNew = null; // 剛選的模型檔 { blob, info }（存檔時才寫進資料庫）
  const m = modal(isNew ? '新增物品' : '編輯物品', `
    <div class="form">
      <label>名稱<input data-f="name" value="${esc(f.name)}" placeholder="例如：舊衣裳箱、客廳地毯"></label>
      <label>類型<select data-f="shape">${Object.entries(SHAPES).map(([k, v]) => `<option value="${k}" ${f.shape === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <div data-modelbox hidden class="form">
        <label>配色<select data-f="palette">${Object.entries(MODEL_PALETTES).map(([k, [n]]) => `<option value="${k}" ${(f.palette || 'mine') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <p class="mute small">依你的 FORSÅ 實物建模：底座 Ø15、預設高約 36 cm。放進空間後，在右側面板調關節、開關燈；放在桌子上會自動坐到桌面。</p>
      </div>
      <div data-glbbox hidden class="form">
        <div>內建模型<div class="glbpick" data-builtin>${BUILTIN_GLB.map(b => `<button type="button" data-bg="${b.file}">${b.name}</button>`).join('')}</div></div>
        <label>或自己選模型檔（.glb）<input type="file" data-glbfile accept=".glb,model/gltf-binary"></label>
        <label>縮放（%）<input data-f="glbScale" type="number" inputmode="decimal" step="1" min="1" value="${Math.round((f.glbScale || 1) * 100)}"></label>
        <label>放法<select data-f="hang"><option value="">放在地上或桌上</option><option value="1" ${f.hang ? 'selected' : ''}>掛在牆上（背面貼牆）</option></select></label>
        <p class="mute small" data-glbinfo></p>
        <p class="mute small">.glb 是通用的 3D 模型格式，以公尺為單位；尺寸會自動量出來。用 Teardown 匯出的機械模型會保留可動零件（例如曲軸、起落架），放進空間後在右側面板用滑桿驅動。</p>
      </div>
      <div data-normal class="form">
      <div class="grid3">
        <label><span><span data-lw>寬</span>（cm）</span><input data-f="w" type="number" inputmode="decimal" step="0.1" value="${cm(f.w)}"></label>
        <label><span><span data-ld>深</span>（cm）</span><input data-f="d" type="number" inputmode="decimal" step="0.1" value="${cm(f.d)}"></label>
        <label><span><span data-lh>高</span>（cm）</span><input data-f="h" type="number" inputmode="decimal" step="0.1" value="${cm(f.h)}"></label>
      </div>
      <p class="mute small" data-dimhint></p>
      <label data-clothbox>布料<select data-f="drape">${Object.entries(DRAPES).map(([k, [n]]) => `<option value="${k}" ${(f.drape || 'normal') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <div class="grid3" data-roundbox>
        <label>俯視圓角 R（cm）<input data-f="rr" type="number" inputmode="decimal" step="0.1" min="0" value="${cm(f.rr || 0)}"></label>
        <label data-rebox>邊緣圓角 r（cm）<input data-f="re" type="number" inputmode="decimal" step="0.1" min="0" value="${cm(f.re || 0)}"></label>
        <label data-rebox>邊緣<select data-f="reBoth"><option value="">只有上緣</option><option value="1" ${f.reBoth ? 'selected' : ''}>上下緣都圓</option></select></label>
      </div>
      <p class="mute small" data-roundhint>R＝從上面看的四個角（2D 看得到）；r＝桌緣、床墊那種頂面一圈的圓邊（側面看得到）。兩個一樣大就是圓潤的箱子。填 0＝直角。</p>
      <label>底色<input data-f="color" type="color" value="${esc(f.color)}"></label>
      <div class="lbl">整體外觀</div>
      <div class="seg" data-texseg>
        <button data-t="none">純色</button><button data-t="fit">照片貼頂面</button><button data-t="tile">材質重複鋪貼</button>
      </div>
      <div data-texbox></div>
      <div data-facesec>
        <div class="lbl">各面（選填）</div>
        <p class="mute small">沒設定的面跟「整體外觀」一樣。點一面來設定照片、顏色或材質。</p>
        <div class="facenet" data-net></div>
        <div data-faceed></div>
      </div>
      </div>
      <label>標籤（用逗號分開，可以有很多個）<input data-f="tags" value="${esc((f.tags || []).join(', '))}" placeholder="自己的, 老物件, 收納"></label>
      <div class="tagbar" data-tagsugg></div>
      <label>備註<textarea data-f="notes" rows="3" placeholder="來源、年代、用途，例如：搬家時可裝約 40 本書">${esc(f.notes || '')}</textarea></label>
      ${!isNew ? `<p class="mute small">使用中的空間：${usage(f.id).map(p => esc(p.name)).join('、') || '（無）'}</p>` : ''}
      <div class="btns end">
        ${!isNew ? '<button data-a="delete" class="danger">從物品庫刪除</button><span class="sp"></span>' : ''}
        <button data-a="cancel">取消</button><button data-a="save" class="primary">${isNew ? '建立' : '儲存'}</button>
      </div>
    </div>`);
  const el = m.el;
  const q = s => el.querySelector(s);

  // ---------- 各面 ----------
  f.faces = f.faces || {};
  const origTex = faceTexIds(src || {});
  const pend = new Map(); // 面 → 剛選的照片 { blob, url }（存檔時才寫進資料庫）
  let fsel = null;
  const AREA = { top: 't', front: 'f', right: 'r', back: 'b', left: 'l', bottom: 'u', side: 's' };
  const liNow = () => ({ ...f, shape: q('[data-f="shape"]').value, color: q('[data-f="color"]').value, tex: newURL ? '__main' : f.tex,
    w: num(q('[data-f="w"]').value, f.w), d: num(q('[data-f="d"]').value, f.d), h: num(q('[data-f="h"]').value, f.h) });
  const urlOf = id => (id === '__main' ? newURL : id?.startsWith('new:') ? pend.get(id.slice(4))?.url : id ? getImg(id)?.src : null);
  const renderNet = () => {
    const li = liNow(), set = faceSet(li);
    q('[data-facesec]').hidden = !set;
    if (!set) { fsel = null; q('[data-faceed]').innerHTML = ''; return; }
    if (fsel && !set.some(([k]) => k === fsel)) fsel = null;
    const net = q('[data-net]');
    net.className = `facenet ${li.shape}`;
    net.innerHTML = set.map(([k, name]) => {
      const fc = resolveFace(li, k), mode = f.faces[k]?.mode || 'inherit', u = urlOf(fc.tex);
      const bg = u ? `background:${esc(li.color)} url(${u}) center/${fc.kind === 'tile' ? '36px' : fc.kind === 'extend' ? '2px 100%' : 'cover'}` : `background:${esc(fc.kind === 'color' ? fc.color : li.color)}`;
      const tag = mode === 'same' ? `＝${faceName(li, f.faces[k].src)}${f.faces[k].flip ? '↔' : ''}` : '';
      return `<button type="button" class="fcell ${mode === 'inherit' ? 'inh' : ''} ${fsel === k ? 'on' : ''}" data-fk="${k}" style="grid-area:${AREA[k]}">
        <span class="fimg" style="${bg}${fc.flip ? ';transform:scaleX(-1)' : ''}"></span><span class="flbl">${name}${tag}</span></button>`;
    }).join('');
  };
  const renderFaceEd = () => {
    const box = q('[data-faceed]');
    if (!fsel) { box.innerHTML = ''; return; }
    const li = liNow(), set = faceSet(li), cur = f.faces[fsel] || { mode: 'inherit' }, [fw, fh] = faceDims(li, fsel);
    const wall = li.shape === 'wall', side = ['front', 'back', 'left', 'right'].includes(fsel);
    const modes = [['inherit', '跟整體'], ['color', '純色'], ['photo', '照片'], ['tile', '材質重複'], ['same', '同另一面'], ...(wall && fsel !== 'front' && fsel !== 'back' ? [['extend', '延伸正面照片']] : [])];
    const u = urlOf(cur.tex);
    const pick = `<div class="texrow">${u ? `<img src="${u}" class="texprev">` : '<div class="texprev empty">尚未選照片</div>'}
      <label class="btn">${u ? '換一張照片' : '選擇照片'}<input type="file" accept="image/*" hidden data-ffile></label></div>`;
    const body = {
      inherit: '<p class="mute small">跟整體外觀一樣。</p>',
      color: `<label>這一面的顏色<input type="color" data-fcolor value="${esc(cur.color || li.color)}"></label>`,
      photo: `<p class="mute small">${faceOrient(li, fsel)}。接著拖四個角校正，比例會用這一面的實際尺寸。</p>${pick}`,
      tile: `<p class="mute small">拍一塊木紋或布料，框出一個區域並填它實際多大，這一面會重複鋪滿。</p>
        <div class="grid2"><label>框選區域寬（cm）<input data-ftw type="number" inputmode="decimal" step="0.1" value="${cm(cur.tileW || 300)}"></label>
        <label>框選區域高（cm）<input data-fth type="number" inputmode="decimal" step="0.1" value="${cm(cur.tileH || 300)}"></label></div>${pick}`,
      same: `<label>跟哪一面一樣<select data-fsrc>${set.filter(([k]) => k !== fsel).map(([k, n]) => `<option value="${k}" ${cur.src === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="chk"><input type="checkbox" data-fflip ${cur.flip ? 'checked' : ''}> 左右反轉</label>`,
      extend: '<p class="mute small">把正面照片最外圈的顏色拉到這條邊，像畫布包框。正面要先有照片。</p>',
    }[cur.mode || 'inherit'];
    box.innerHTML = `<div class="faceed">
      <div><b>${faceName(li, fsel)}</b> <span class="mute small">${cm(fw)} × ${cm(fh)} cm</span></div>
      <div class="seg small wrap" data-fmodes>${modes.map(([m, t]) => `<button type="button" data-fm="${m}" class="${(cur.mode || 'inherit') === m ? 'on' : ''}">${t}</button>`).join('')}</div>
      ${body}
      <div class="btns">
        ${li.shape === 'box' && side ? '<button type="button" data-fq="sides">其他側面＝這一面</button>' : ''}
        ${['box', 'cloth', 'throw'].includes(li.shape) && (fsel === 'front' || fsel === 'back') ? '<button type="button" data-fq="backmirror">後面＝前面左右反轉</button>' : ''}
        ${wall ? '<button type="button" data-fq="edges">四邊都延伸正面照片</button>' : ''}
        <button type="button" data-fq="clear" class="danger">清除這面</button>
      </div></div>`;
  };
  const refreshFaces = () => { renderNet(); renderFaceEd(); };
  q('[data-net]').onclick = e => {
    const k = e.target.closest('[data-fk]')?.dataset.fk;
    if (!k) return;
    fsel = fsel === k ? null : k;
    refreshFaces();
  };
  const faceBox = q('[data-faceed]');
  faceBox.onclick = e => {
    const b = e.target.closest('button');
    if (!b || !fsel) return;
    const set = faceSet(liNow()).map(([k]) => k);
    if (b.dataset.fm) {
      const m = b.dataset.fm, cur = { ...(f.faces[fsel] || {}), mode: m };
      if (m === 'same' && (!cur.src || cur.src === fsel)) cur.src = set.find(k => k !== fsel && (k === 'front' || k === 'side')) || set.find(k => k !== fsel);
      f.faces[fsel] = cur;
    }
    const q2 = b.dataset.fq;
    // 「同另一面」要指到真正有內容的那一面，避免互相指來指去
    const root = k => { for (let i = 0; i < 6 && f.faces[k]?.mode === 'same'; i++) k = f.faces[k].src; return k; };
    if (q2 === 'sides') { const r = root(fsel); for (const k of ['front', 'back', 'left', 'right']) if (k !== r) f.faces[k] = { mode: 'same', src: r }; }
    if (q2 === 'backmirror') { const r = root('front'); if (r === 'back') toast('前面目前是跟後面一樣，先把前面設成照片或顏色'); else f.faces.back = { mode: 'same', src: r, flip: true }; }
    if (q2 === 'edges') for (const k of ['top', 'right', 'bottom', 'left']) f.faces[k] = { mode: 'extend' };
    if (q2 === 'clear') { delete f.faces[fsel]; pend.delete(fsel); }
    refreshFaces();
  };
  faceBox.oninput = e => {
    const cur = f.faces[fsel];
    if (!cur) return;
    if (e.target.matches('[data-fcolor]')) { cur.color = e.target.value; renderNet(); }
  };
  faceBox.onchange = async e => {
    const cur = f.faces[fsel], t = e.target;
    if (!cur) return;
    if (t.matches('[data-fsrc]')) cur.src = t.value;
    if (t.matches('[data-fflip]')) cur.flip = t.checked;
    if (t.matches('[data-ftw]')) cur.tileW = num(t.value, 300);
    if (t.matches('[data-fth]')) cur.tileH = num(t.value, 300);
    if (t.matches('[data-ffile]')) {
      const file = t.files[0], li = liNow(), key = fsel;
      if (!file) return;
      const [fw, fh] = faceDims(li, key);
      if (cur.mode === 'tile') { cur.tileW = num(faceBox.querySelector('[data-ftw]')?.value, 300); cur.tileH = num(faceBox.querySelector('[data-fth]')?.value, 300); }
      const aspect = cur.mode === 'tile' ? cur.tileW / Math.max(1, cur.tileH) : fw / Math.max(1, fh);
      const blob = await rectify(file, { aspect, title: cur.mode === 'tile' ? `框選「${faceName(li, key)}」的材質區域` : `校正「${faceName(li, key)}」照片`, orient: faceOrient(li, key) });
      if (!blob) return;
      const old = pend.get(key);
      if (old) URL.revokeObjectURL(old.url);
      pend.set(key, { blob, url: URL.createObjectURL(blob) });
      cur.tex = 'new:' + key;
      refreshFaces();
      return;
    }
    renderNet();
  };
  q('[data-f="color"]').addEventListener('input', renderNet);

  // ---------- 3D 模型（.glb） ----------
  const glbScale = () => { const v = parseFloat(q('[data-f="glbScale"]').value); return Math.max(0.01, (Number.isFinite(v) ? v : 100) / 100); };
  const renderGlbInfo = () => {
    const base = glbNew?.info || f.glbBase, meta = glbNew ? glbNew.info.meta : f.glbMeta;
    const box = q('[data-glbinfo]');
    if (!base) { box.textContent = '還沒選模型檔。'; return; }
    const k = glbScale();
    const ins = meta?.inputs?.length ? `可動：${meta.inputs.map(i => esc(i.label)).join('、')}${meta.parts?.length ? `；${meta.parts.length} 組零件可單獨看` : ''}` : '沒有可動資料（靜態模型）';
    box.innerHTML = `尺寸 ${cm(base.w * k)} × ${cm(base.d * k)} × ${cm(base.h * k)} cm（寬×深×高）・${ins}`;
  };
  let glbJob = 0, glbAuto = ''; // 連按兩個時只採用最後一個；自動帶入的名稱換模型時跟著換
  const useGlb = async (getBlob, name, failText) => {
    const job = ++glbJob, save = q('[data-a="save"]');
    save.disabled = true;
    q('[data-glbinfo]').textContent = '讀取中…';
    try {
      const blob = await getBlob(), info = await analyzeGlb(blob);
      if (job !== glbJob) return;
      glbNew = { blob, info };
      const nameIn = q('[data-f="name"]'), cur = nameIn.value.trim();
      if (!cur || cur === glbAuto) nameIn.value = glbAuto = name || info.meta?.title || blob.name.replace(/\.glb$/i, '');
      renderGlbInfo();
    } catch (err) {
      if (job !== glbJob) return;
      glbNew = null; q('[data-glbfile]').value = '';
      q('[data-glbinfo]').textContent = failText;
      console.warn(err);
    } finally { if (job === glbJob) save.disabled = false; }
  };
  const markBuiltin = file => q('[data-builtin]').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.bg === file));
  q('[data-glbfile]').onchange = e => {
    const file = e.target.files[0];
    if (!file) return;
    markBuiltin(null);
    useGlb(async () => file, '', '讀不出這個檔案，請確認是 .glb（二進位 glTF）。');
  };
  q('[data-builtin]').onclick = e => {
    const b = BUILTIN_GLB.find(x => x.file === e.target.closest('button')?.dataset.bg);
    if (!b) return;
    q('[data-glbfile]').value = '';
    markBuiltin(b.file);
    q('[data-f="hang"]').value = b.hang ? '1' : '';
    useGlb(async () => {
      const r = await fetch(`models/${b.file}?v=${APP_VERSION}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return new Blob([await r.arrayBuffer()], { type: 'model/gltf-binary' });
    }, b.name, '下載不到這個模型，請確認網路後再按一次。');
  };
  q('[data-f="glbScale"]').oninput = renderGlbInfo;
  renderGlbInfo();

  const syncDimLabels = () => {
    const shape = q('[data-f="shape"]').value;
    q('[data-modelbox]').hidden = shape !== 'model';
    q('[data-glbbox]').hidden = shape !== 'glb';
    q('[data-normal]').hidden = shape === 'model' || shape === 'glb';
    if (shape === 'model' && !q('[data-f="name"]').value.trim()) q('[data-f="name"]').value = 'FORSÅ 工作燈';
    const cloth = shape === 'cloth', thr = shape === 'throw', wall = shape === 'wall' || cloth;
    q('[data-clothbox]').hidden = !(cloth || thr);
    q('[data-lh]').textContent = cloth ? '長' : thr ? '厚度' : '高';
    q('[data-roundbox]').hidden = q('[data-roundhint]').hidden = !(shape === 'box' || shape === 'rug');
    el.querySelectorAll('[data-rebox]').forEach(x => { x.hidden = shape !== 'box'; });
    q('[data-lw]').textContent = shape === 'rugRound' || shape === 'cyl' ? '直徑／寬' : '寬';
    q('[data-ld]').textContent = shape === 'rugRound' || shape === 'cyl' ? '直徑／深' : thr ? '長' : wall ? '厚度' : '深';
    q('[data-dimhint]').textContent = thr ? '寬、長＝布攤平時的尺寸（寬＝2D 平面圖上的左右）；厚度＝布的厚度，一般 0.1–0.5 cm。放到桌子、床上，它會自己垂下來。'
      : cloth ? '寬、長＝布攤平時的尺寸（長＝從上緣到下緣）；厚度＝布的厚度，一般 0.1–0.5 cm。放進空間後用釘子固定，它會自己垂下來。'
      : wall ? '寬、高＝正面看過去的尺寸（含框）；厚度＝凸出牆面多少（有框的畫填框的厚度，海報約 0.5 cm）。'
      : isRug({ shape }) ? '地毯厚度一般 0.5–2 cm。寬＝俯視時左右、深＝上下，放進空間後可以旋轉。' : '寬＝俯視時左右、深＝前後。尺寸以你量的最大外框為準。';
    const fitBtn = el.querySelector('[data-texseg] [data-t="fit"]');
    if (fitBtn) fitBtn.textContent = wall ? '照片貼正面' : '照片貼頂面';
  };
  q('[data-f="shape"]').onchange = e => {
    syncDimLabels();
    if (isRug({ shape: e.target.value }) && num(q('[data-f="h"]').value) > 50) q('[data-f="h"]').value = '1.0';
    if (e.target.value === 'wall' && num(q('[data-f="d"]').value) > 150) q('[data-f="d"]').value = '2.0';
    if (e.target.value === 'cloth' && num(q('[data-f="d"]').value) > 20) q('[data-f="d"]').value = '0.3';
    if (e.target.value === 'throw' && num(q('[data-f="h"]').value) > 20) q('[data-f="h"]').value = '0.3';
    if (f.texMode !== 'none') renderTex();
    refreshFaces();
  };
  syncDimLabels();

  const renderTex = () => {
    el.querySelectorAll('[data-texseg] button').forEach(b => b.classList.toggle('on', b.dataset.t === f.texMode));
    const box = q('[data-texbox]');
    if (f.texMode === 'none') { box.innerHTML = '<p class="mute small">只用底色。之後隨時可以加照片。</p>'; return; }
    const img = newURL || (f.tex ? getImg(f.tex)?.src : null);
    box.innerHTML = `
      ${f.texMode === 'fit' && ['cloth', 'throw'].includes(q('[data-f="shape"]').value)
        ? '<p class="mute small">把布攤平（地板或床上），站高一點正對著拍，整塊布都要入鏡。接著拖四個角對準布的四個角，貼圖會依你量的寬、長拉正。</p>'
        : f.texMode === 'fit' && q('[data-f="shape"]').value === 'wall'
        ? '<p class="mute small">正對著畫或海報拍（含框就把框一起拍進來），站遠一點、用長焦鏡頭最好。接著拖四個角對準外框，貼圖會依你量的寬高拉正。</p>'
        : f.texMode === 'fit'
        ? '<p class="mute small">拍物品「頂面」（地毯就是正面）。站遠一點、用 iPhone 的長焦鏡頭拍，透視變形最少。接著拖四個角校正，貼圖會依你量的長寬比例拉正。</p>'
        : `<p class="mute small">拍一塊木紋或布料，框出一個區域並告訴我它實際多大，整個物件會用它重複鋪滿。</p>
           <div class="grid2"><label>框選區域寬（cm）<input data-f="tileW" type="number" inputmode="decimal" step="0.1" value="${cm(f.tileW || 300)}"></label>
           <label>框選區域高（cm）<input data-f="tileH" type="number" inputmode="decimal" step="0.1" value="${cm(f.tileH || 300)}"></label></div>`}
      <div class="texrow">${img ? `<img src="${img}" class="texprev">` : '<div class="texprev empty">尚未選照片</div>'}
        <label class="btn">${img ? '換一張照片' : '選擇照片'}<input type="file" accept="image/*" hidden data-file></label></div>`;
    q('[data-file]').onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      let aspect;
      const wall = ['wall', 'cloth'].includes(q('[data-f="shape"]').value);
      if (f.texMode === 'fit') aspect = num(q('[data-f="w"]').value, f.w) / Math.max(1, num(q(wall ? '[data-f="h"]' : '[data-f="d"]').value, wall ? f.h : f.d));
      else { f.tileW = num(q('[data-f="tileW"]').value, 300); f.tileH = num(q('[data-f="tileH"]').value, 300); aspect = f.tileW / Math.max(1, f.tileH); }
      const blob = await rectify(file, { aspect, title: f.texMode !== 'fit' ? '框選材質區域' : wall ? '校正正面照片' : '校正頂面照片', orient: wall ? '以正面看過去的方向為準' : '以 2D 俯視圖的方向為準' });
      if (!blob) return;
      newBlob = blob;
      if (newURL) URL.revokeObjectURL(newURL);
      newURL = URL.createObjectURL(blob);
      renderTex(); renderNet();
    };
  };
  q('[data-texseg]').onclick = e => {
    const t = e.target.closest('button')?.dataset.t;
    if (!t) return;
    if (f.texMode === 'tile') { f.tileW = num(q('[data-f="tileW"]')?.value, f.tileW); f.tileH = num(q('[data-f="tileH"]')?.value, f.tileH); }
    f.texMode = t; renderTex(); renderNet();
  };
  renderTex();
  refreshFaces();

  el.querySelector('.btns').onclick = async e => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'cancel') { m.close(); return; }
    if (a === 'delete') {
      const used = usage(f.id);
      if (!confirm(used.length ? `「${f.name}」正在 ${used.length} 個空間中使用，刪除後會一併從那些空間移除。確定刪除？` : `確定從物品庫刪除「${f.name}」？`)) return;
      await deleteLib(f.id); m.close(); toast('已刪除'); return;
    }
    if (a !== 'save') return;
    f.name = q('[data-f="name"]').value.trim() || '未命名物品';
    f.shape = q('[data-f="shape"]').value;
    f.w = num(q('[data-f="w"]').value, f.w); f.d = num(q('[data-f="d"]').value, f.d); f.h = num(q('[data-f="h"]').value, f.h);
    if (f.shape === 'model') {
      f.model = 'forsa'; f.palette = q('[data-f="palette"]').value;
      f.w = f.d = 150; f.h = 360; f.color = MODEL_PALETTES[f.palette][1]; f.texMode = 'none';
    }
    if (f.shape === 'glb') {
      if (!glbNew && !f.glb) { toast('請選一個 .glb 模型檔'); return; }
      const k = glbScale();
      if (glbNew) { f.glbBase = { w: glbNew.info.w, d: glbNew.info.d, h: glbNew.info.h, hull: glbNew.info.hull }; f.glbMeta = glbNew.info.meta; }
      const b = f.glbBase;
      f.glbScale = k; f.w = Math.round(b.w * k); f.d = Math.round(b.d * k); f.h = Math.round(b.h * k);
      f.hull = b.hull.map(([x, y]) => [Math.round(x * k), Math.round(y * k)]);
      f.texMode = 'none'; f.faces = {};
      const hang = !!q('[data-f="hang"]').value;
      if (hang) f.hang = true; else delete f.hang;
      // 掛牆的模型要一張正面圖給牆面視圖用；拍不出來就只畫外框
      if (!hang) f.tex = null;
      else if (glbNew || !f.tex || src?.shape !== 'glb') {
        const blob = glbNew ? glbNew.blob : (await db.get('images', f.glb))?.blob;
        try { const im = blob && await frontImage(blob); f.tex = im ? await putImage(im) : null; } catch (err) { console.warn(err); f.tex = null; }
      }
      if (f.tex) f.texMode = 'fit';
      newBlob = null;
      if (glbNew) { if (f.glb) forgetGlb(f.glb); f.glb = await putImage(glbNew.blob); }
      if (src?.shape !== 'glb') f.color = '#8a8f98';
    }
    if (f.shape !== 'glb') delete f.hang;
    if (!(f.w > 0 && f.d > 0 && f.h > 0)) { toast('寬、深、高都要大於 0'); return; }
    if (f.shape !== 'model' && f.shape !== 'glb') f.color = q('[data-f="color"]').value;
    if (f.shape === 'cloth' || f.shape === 'throw') f.drape = q('[data-f="drape"]').value; else delete f.drape;
    f.rr = Math.max(0, num(q('[data-f="rr"]').value, 0)); f.re = Math.max(0, num(q('[data-f="re"]').value, 0)); f.reBoth = !!q('[data-f="reBoth"]').value;
    f.tags = q('[data-f="tags"]').value.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
    f.notes = q('[data-f="notes"]').value;
    if (f.texMode === 'tile') { f.tileW = num(q('[data-f="tileW"]').value, f.tileW); f.tileH = num(q('[data-f="tileH"]').value, f.tileH); }
    if (newBlob) {
      const old = f.tex;
      f.tex = await putImage(newBlob);
      if (old) delImage(old);
    }
    if (f.texMode !== 'none' && !f.tex) f.texMode = 'none';
    for (const [k, { blob }] of pend) if (f.faces[k]?.tex === 'new:' + k) f.faces[k].tex = await putImage(blob);
    for (const k of Object.keys(f.faces)) if (!f.faces[k] || f.faces[k].mode === 'inherit' && !f.faces[k].tex) delete f.faces[k];
    const keep = new Set(faceTexIds(f));
    for (const t of origTex) if (!keep.has(t)) delImage(t); // 換掉的照片
    await saveLib(f);
    m.close();
    if (isNew && confirm(`已建立「${f.name}」。要直接放進目前的空間嗎？`)) placeItem(f);
  };
  // 標籤建議：點一下加入／移除
  const tagIn = q('[data-f="tags"]');
  const curTags = () => tagIn.value.split(/[,，、]/).map(x => x.trim()).filter(Boolean);
  const renderSugg = () => {
    const cur = curTags();
    const sugg = [...new Set([...TAG_PRESETS, ...allTags(), ...cur])];
    q('[data-tagsugg]').innerHTML = sugg.map(t => `<button type="button" class="tagf ${cur.includes(t) ? 'on' : ''}" data-t2="${esc(t)}">${cur.includes(t) ? '✓ ' : '＋ '}${esc(t)}</button>`).join('');
  };
  q('[data-tagsugg]').onclick = e => {
    const t = e.target.closest('[data-t2]')?.dataset.t2;
    if (!t) return;
    const cur = curTags();
    tagIn.value = (cur.includes(t) ? cur.filter(x => x !== t) : [...cur, t]).join(', ');
    renderSugg();
  };
  tagIn.oninput = renderSugg;
  renderSugg();
  if (isNew) setTimeout(() => q('[data-f="name"]').focus(), 50);
}

// ---------- 房間 ----------
function roomChange(fn, refit = true) {
  checkpoint();
  fn(P().room);
  changed();
  if (refit) plan.fit();
}

function renderRoom() {
  const box = $('#tab-room');
  const p = P();
  if (!p) return;
  const r = p.room;
  const { poly, gap } = buildRoom(r);
  const walls = wallEdges(poly);
  const n = walls.length;
  const turnOpts = t => [[90, '右轉 90°'], [-90, '左轉 90°'], [45, '右轉 45°'], [-45, '左轉 45°']]
    .map(([v, l]) => `<option value="${v}" ${t === v ? 'selected' : ''}>${l}</option>`).join('') + `<option value="custom" ${[90, -90, 45, -45].includes(t) ? '' : 'selected'}>自訂…</option>`;
  rerender(box, () => {
    box.innerHTML = `
      <div class="form">
        <label>空間名稱<input data-k="name" value="${esc(p.name)}"></label>
        <div class="lbl">形狀</div>
        <div class="seg" data-k="modeSeg"><button data-mode="rect" class="${r.mode === 'rect' ? 'on' : ''}">矩形</button><button data-mode="walls" class="${r.mode === 'walls' ? 'on' : ''}">逐牆輸入</button></div>
        ${r.mode === 'rect' ? `
          <div class="grid2">
            <label>寬：牆 1／牆 3（cm）<input data-k="rw" type="number" inputmode="decimal" step="0.1" value="${cm(r.w)}"></label>
            <label>深：牆 2／牆 4（cm）<input data-k="rd" type="number" inputmode="decimal" step="0.1" value="${cm(r.d)}"></label>
          </div>
          <p class="mute small">兩組對牆量出來不一樣長？改用「逐牆輸入」，可以把誤差平均分掉。</p>` : `
          <p class="mute small">從角 A 出發，<b>順時針</b>（俯視）沿著牆走一圈，依序填每面牆的長度，以及走到盡頭時怎麼轉。</p>
          <div class="walls">${r.walls.map((w, i) => `
            <div class="wrow"><span class="wname">牆 ${i + 1}<small>${cornerName(i)}→${cornerName((i + 1) % r.walls.length)}</small></span>
              <input data-k="wl${i}" data-i="${i}" class="wlen" type="number" inputmode="decimal" step="0.1" value="${cm(w.len)}">
              <select data-k="wt${i}" data-i="${i}" class="wturn">${turnOpts(w.turn)}</select>
              ${[90, -90, 45, -45].includes(w.turn) ? '' : `<input data-k="wc${i}" data-i="${i}" class="wcustom" type="number" step="0.1" value="${w.turn}" title="右轉為正、左轉為負">`}
              <button class="ghost x" data-delwall="${i}" title="刪除這面牆" ${r.walls.length <= 3 ? 'disabled' : ''}>✕</button></div>`).join('')}
          </div>
          <button data-addwall>＋ 加一面牆</button>
          <div class="closure ${gap > 50 ? 'bad' : ''}">閉合誤差：<b>${cm(gap)} cm</b>${gap > 50 ? '（偏大，檢查一下長度或轉角？）' : ''}</div>
          <div class="seg small" data-k="closureSeg"><button data-cl="distribute" class="${r.closure !== 'last' ? 'on' : ''}">平均分配到各角</button><button data-cl="last" class="${r.closure === 'last' ? 'on' : ''}">由最後一面牆補齊</button></div>`}
        <label>天花板高度（cm）<input data-k="height" type="number" inputmode="decimal" step="0.1" value="${cm(r.height)}"></label>

        <div class="lbl">門</div>
        ${(r.doors || []).map((d, j) => card('door', d.id, nm(d, `門 ${j + 1}`),
          `牆 ${d.wall + 1}・距角 ${cornerName(d.wall)} ${cm(d.off)}・寬 ${cm(d.w)}・${d.swing === 'out' ? '外開' : '內開'}`, `
            <label class="span2">名稱<input data-k="dn${d.id}" data-dk="name" value="${esc(d.name || '')}" placeholder="門 ${j + 1}（例如：房門）"></label>
            <label>在哪面牆<select data-k="dw${d.id}" data-dk="wall">${wallOpts(walls, d.wall)}</select></label>
            <label>距角 ${cornerName(d.wall)}（cm）<input data-k="do${d.id}" data-dk="off" type="number" inputmode="decimal" step="0.1" value="${cm(d.off)}"></label>
            <label>門寬（cm）<input data-k="dd${d.id}" data-dk="w" type="number" inputmode="decimal" step="0.1" value="${cm(d.w)}"></label>
            <label>門高（cm）<input data-k="dh${d.id}" data-dk="h" type="number" inputmode="decimal" step="0.1" value="${cm(d.h)}"></label>
            <label>鉸鏈在<select data-k="dg${d.id}" data-dk="hinge"><option value="start" ${d.hinge !== 'end' ? 'selected' : ''}>靠角 ${cornerName(d.wall)} 那側</option><option value="end" ${d.hinge === 'end' ? 'selected' : ''}>靠角 ${cornerName((d.wall + 1) % n)} 那側</option></select></label>
            <label>開向<select data-k="ds${d.id}" data-dk="swing"><option value="in" ${d.swing !== 'out' ? 'selected' : ''}>往房內開</option><option value="out" ${d.swing === 'out' ? 'selected' : ''}>往房外開</option></select></label>
            <label>門框寬（cm）<input data-k="df${d.id}" data-dk="fw" type="number" inputmode="decimal" step="0.1" value="${cm(doorFrame(d))}"></label>
            <label>門片厚（cm）<input data-k="dt${d.id}" data-dk="ft" type="number" inputmode="decimal" step="0.1" value="${cm(d.ft || 40)}"></label>
            <label>開門角度（°）<input data-k="da${d.id}" data-dk="open" type="number" inputmode="decimal" step="1" min="0" max="180" value="${doorAngle(d)}"></label>
            <p class="mute small span2">門寬、門高是含門框的總尺寸；門片＝${cm(Math.max(50, d.w - 2 * doorFrame(d)))} × ${cm(doorLeafH(d))} cm。開門時只有門片會轉，3D 裡點門可以開關。</p>
            <label>門片顏色<input data-k="dc${d.id}" data-dk="leafColor" type="color" value="${esc(d.leafColor || '#d8d0c4')}"></label>
            <label>門框顏色<input data-k="dr${d.id}" data-dk="frameColor" type="color" value="${esc(d.frameColor || '#8b7b6b')}"></label>
            <div class="texrow span2">${d.tex && getImg(d.tex) ? `<img src="${getImg(d.tex).src}" class="texprev">` : '<div class="texprev empty">門片貼皮</div>'}
              <div class="col"><label class="btn">${d.tex ? '換貼皮照片' : '上傳貼皮照片'}<input type="file" accept="image/*" hidden data-doorskin="${d.id}"></label>
              ${d.tex ? `<button data-doorskindel="${d.id}" class="danger">移除貼皮</button>` : ''}</div></div>
            <label class="span2">門外側的貼皮<select data-k="dx${d.id}" data-dk="skinOut">
              <option value="mirror" ${(d.skinOut || 'mirror') === 'mirror' ? 'selected' : ''}>房內照片水平反轉</option>
              <option value="same" ${d.skinOut === 'same' ? 'selected' : ''}>房內照片不反轉</option>
              <option value="photo" ${d.skinOut === 'photo' ? 'selected' : ''}>另外上傳一張</option></select></label>
            ${d.skinOut === 'photo' ? `<div class="texrow span2">${d.texOut && getImg(d.texOut) ? `<img src="${getImg(d.texOut).src}" class="texprev">` : '<div class="texprev empty">門外側貼皮</div>'}
              <div class="col"><label class="btn">${d.texOut ? '換門外側照片' : '上傳門外側照片'}<input type="file" accept="image/*" hidden data-doorskinout="${d.id}"></label></div></div>` : ''}`)).join('')}
        <button data-adddoor>＋ 新增門</button>

        <div class="lbl">窗戶</div>
        ${(r.windows || []).map((w, j) => card('win', w.id, nm(w, `窗 ${j + 1}`),
          `${w.host ? nm(r.boxes.find(b => b.id === w.host), '量體') + ' 正面' : `牆 ${w.wall + 1}`}・${cm(w.w)}×${cm(w.h)}・窗台 ${cm(w.sill)}${w.glass === 'frosted' ? '・霧面' : w.glass === 'mirror' ? '・反光' : ''}`, `
            <label class="span2">名稱<input data-k="wn${w.id}" data-wk="name" value="${esc(w.name || '')}" placeholder="窗 ${j + 1}（例如：冷氣窗）"></label>
            <label>在哪面牆<select data-k="ww${w.id}" data-wk="wall">${wallOpts(walls, w.wall)}</select></label>
            <label>距角 ${cornerName(w.wall)}（cm）<input data-k="wo${w.id}" data-wk="off" type="number" inputmode="decimal" step="0.1" value="${cm(w.off)}"></label>
            <label>窗寬（cm）<input data-k="wd${w.id}" data-wk="w" type="number" inputmode="decimal" step="0.1" value="${cm(w.w)}"></label>
            <label>窗高（cm）<input data-k="wh${w.id}" data-wk="h" type="number" inputmode="decimal" step="0.1" value="${cm(w.h)}"></label>
            <label>窗台離地（cm）<input data-k="ws${w.id}" data-wk="sill" type="number" inputmode="decimal" step="0.1" value="${cm(w.sill)}"></label>
            <label>開在<select data-k="wt${w.id}" data-wk="host">${hostOpts(r, w)}</select></label>
            <label>玻璃<select data-k="wg${w.id}" data-wk="glass">${glassOpts(w)}</select></label>`)).join('')}
        <button data-addwin>＋ 新增窗戶</button>
        <p class="mute small">也可以在平面圖點一面牆，進入牆面視圖直接拖曳窗戶、用邊設定距離。</p>

        <div class="lbl">牆面量體</div>
        <p class="mute small">貼著牆凸出的箱體，例如舊冷氣窗台、管道間。窗戶可以開在它的正面。</p>
        ${(r.boxes || []).map((b, j) => card('box', b.id, nm(b, `量體 ${j + 1}`),
          `牆 ${b.wall + 1}・寬 ${cm(b.w)}・凸 ${cm(b.depth)}・${b.toCeil ? '頂到天花板' : `高 ${cm(b.h)}`}`, `
            <label class="span2">名稱<input data-k="bn${b.id}" data-bk="name" value="${esc(b.name || '')}" placeholder="量體 ${j + 1}（例如：冷氣窗台）"></label>
            <label>在哪面牆<select data-k="bw${b.id}" data-bk="wall">${wallOpts(walls, b.wall)}</select></label>
            <label>距角 ${cornerName(b.wall)}（cm）<input data-k="bo${b.id}" data-bk="off" type="number" inputmode="decimal" step="0.1" value="${cm(b.off)}"></label>
            <label>寬（cm）<input data-k="bd${b.id}" data-bk="w" type="number" inputmode="decimal" step="0.1" value="${cm(b.w)}"></label>
            <label>凸出深度（cm）<input data-k="bp${b.id}" data-bk="depth" type="number" inputmode="decimal" step="0.1" value="${cm(b.depth)}"></label>
            <label>底部離地（cm）<input data-k="bb${b.id}" data-bk="bottom" type="number" inputmode="decimal" step="0.1" value="${cm(b.bottom)}"></label>
            ${b.toCeil ? '' : `<label>高（cm）<input data-k="bh${b.id}" data-bk="h" type="number" inputmode="decimal" step="0.1" value="${cm(b.h)}"></label>`}
            <label class="chk span2"><input type="checkbox" data-k="bc${b.id}" data-bk="toCeil" ${b.toCeil ? 'checked' : ''}> 頂到天花板</label>`)).join('')}
        <button data-addbox>＋ 新增量體</button>

        <div class="lbl">樑</div>
        <p class="mute small">天花板上凸出來的樑。設定它和哪面牆平行、離那面牆多遠，會自動延伸到對面的牆。</p>
        ${(r.beams || []).map((bm, j) => card('beam', bm.id, nm(bm, `樑 ${j + 1}`),
          `平行牆 ${bm.wall + 1}・距牆 ${cm(bm.dist)}・寬 ${cm(bm.w)}・下垂 ${cm(bm.drop)}`, `
            <label class="span2">名稱<input data-k="mn${bm.id}" data-mk="name" value="${esc(bm.name || '')}" placeholder="樑 ${j + 1}"></label>
            <label>和哪面牆平行<select data-k="mw${bm.id}" data-mk="wall">${wallOpts(walls, bm.wall)}</select></label>
            <label>離那面牆（cm）<input data-k="md${bm.id}" data-mk="dist" type="number" inputmode="decimal" step="0.1" value="${cm(bm.dist)}"></label>
            <label>樑寬（cm）<input data-k="mb${bm.id}" data-mk="w" type="number" inputmode="decimal" step="0.1" value="${cm(bm.w)}"></label>
            <label>從天花板下垂（cm）<input data-k="mh${bm.id}" data-mk="drop" type="number" inputmode="decimal" step="0.1" value="${cm(bm.drop)}"></label>`)).join('')}
        <button data-addbeam>＋ 新增樑</button>

        <div class="lbl">踢腳線</div>
        <label class="chk"><input type="checkbox" data-k="skOn" ${r.skirting?.on ? 'checked' : ''}> 有踢腳線（沿所有牆，門洞處自動斷開）</label>
        ${r.skirting?.on ? `<div class="grid3">
          <label>高（cm）<input data-k="skH" type="number" inputmode="decimal" step="0.1" value="${cm(r.skirting.h)}"></label>
          <label>厚（cm）<input data-k="skT" type="number" inputmode="decimal" step="0.1" value="${cm(r.skirting.t)}"></label>
          <label>顏色<input data-k="skC" type="color" value="${esc(r.skirting.color)}"></label>
        </div>
        <p class="mute small">傢俱拖到牆邊會貼齊踢腳線表面；設定距離時也可以選踢腳線當基準。</p>` : ''}

        <div class="lbl">牆外是什麼（日照用）</div>
        <p class="mute small">只有外牆上的門窗會有陽光照進來。外面是走道、樓梯間或其他房間的牆，請設成「室內」。</p>
        <div class="extlist">${walls.map((x, i) => `<div class="extrow"><span>牆 ${i + 1}（${cornerName(i)}→${cornerName((i + 1) % n)}）</span>
          <div class="seg small"><button data-ext="${i}" data-v="out" class="${isInterior(r, i) ? '' : 'on'}">室外</button><button data-ext="${i}" data-v="in" class="${isInterior(r, i) ? 'on' : ''}">室內</button></div></div>`).join('')}</div>

        <div class="lbl">外觀</div>
        <div class="grid2">
          <label>牆面顏色<input data-k="wallColor" type="color" value="${esc(r.wallColor)}"></label>
          <label>地板顏色<input data-k="floorColor" type="color" value="${esc(r.floorColor)}"></label>
        </div>
        <div class="texrow">
          ${r.floorTex && getImg(r.floorTex) ? `<img src="${getImg(r.floorTex).src}" class="texprev">` : '<div class="texprev empty">地板材質</div>'}
          <div class="col">
            <label class="btn">${r.floorTex ? '換地板照片' : '上傳地板照片'}<input type="file" accept="image/*" hidden data-floorfile></label>
            ${r.floorTex ? '<button data-floordel class="danger">移除</button>' : ''}
          </div>
        </div>
        ${r.floorTex ? `<label>框選區域實際寬（cm）<input data-k="floorTile" type="number" inputmode="decimal" step="0.1" value="${cm(r.floorTile)}"></label>` : ''}
        <div class="lbl">方位與位置（日照用）</div>
        <label>座標（緯度, 經度）<input data-k="latlng" placeholder="例如 22.9971, 120.2170" value="${r.lat != null ? `${r.lat}, ${r.lng}` : ''}"></label>
        <div class="btns"><button data-geo>📍 使用目前位置</button></div>
        <p class="mute small">也可以在 Google 地圖對著你家按右鍵，點第一行的座標就會複製，貼到上面。座標只存在這台裝置。</p>
        <label>時區（UTC＋）<input data-k="tz" type="number" step="0.5" value="${r.tz ?? -new Date().getTimezoneOffset() / 60}"></label>
        <div class="lbl">北方在平面圖的哪個方向</div>
        <div class="seg" data-k="northSeg">${[[0, '上'], [90, '右'], [180, '下'], [270, '左']].map(([v, l]) => `<button data-north="${v}" class="${(r.north || 0) === v ? 'on' : ''}">${l}</button>`).join('')}</div>
        <label>精確角度（°，從平面圖上方順時針量）<input data-k="north" type="number" inputmode="decimal" step="0.1" value="${r.north || 0}"></label>
        ${'DeviceOrientationEvent' in window && matchMedia('(pointer: coarse)').matches ? '<button data-compass>🧭 用手機指南針量</button>' : ''}
        <p class="mute small">指南針量法：站在房間裡<b>面向牆 1</b>（平面圖的上方），手機平放、頂端朝前，按下按鈕。左下角的指北針會跟著更新。室內的指南針常被螢幕、筆電、鐵窗干擾，偏 10–30° 很常見。</p>
        <p class="mute small"><b>最準的量法：</b>在 Google 地圖（正北朝上）找到你家外牆，量出某面牆和南北線的夾角。例如牆 4 的窗戶朝 265°（西偏南 5°），精確角度就填 270 − 265 ＝ 5；如果光斑跟實際位置對不上，通常是這個角度需要修正。</p>
      </div>`;
  });
}

$('#tab-room').addEventListener('change', async e => {
  const t = e.target, k = t.dataset.k, p = P();
  if (!k || !p) return;
  if (k === 'name') { p.name = t.value.trim() || '未命名空間'; await saveProjectNow(p); renderTitle(); return; }
  if (k === 'rw' || k === 'rd') { const v = toMM(t.value); if (v > 0) roomChange(r => { r[k === 'rw' ? 'w' : 'd'] = v; }); return; }
  if (k === 'height') { const v = toMM(t.value); if (v > 0) roomChange(r => { r.height = v; }, false); return; }
  if (k === 'wallColor' || k === 'floorColor') { roomChange(r => { r[k] = t.value; }, false); return; }
  if (k === 'latlng') {
    const m = t.value.match(/(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)/);
    if (!t.value.trim()) { roomChange(r => { r.lat = r.lng = null; }, false); return; }
    if (!m || Math.abs(+m[1]) > 90 || Math.abs(+m[2]) > 180) { toast('格式像這樣：22.9971, 120.2170'); return; }
    roomChange(r => { r.lat = +(+m[1]).toFixed(5); r.lng = +(+m[2]).toFixed(5); if (r.tz == null) r.tz = -new Date().getTimezoneOffset() / 60; }, false);
    return;
  }
  if (k === 'tz') { const v = parseFloat(t.value); if (Number.isFinite(v)) roomChange(r => { r.tz = v; }, false); return; }
  if (k === 'north') { const v = parseFloat(t.value); if (Number.isFinite(v)) roomChange(r => { r.north = normDeg(v); }, false); return; }
  if (k === 'floorTile') { const v = toMM(t.value); if (v > 0) roomChange(r => { r.floorTile = v; }, false); return; }
  if (t.classList.contains('wlen')) { const v = toMM(t.value); if (v > 0) roomChange(r => { r.walls[+t.dataset.i].len = v; }); return; }
  if (t.classList.contains('wturn')) {
    if (t.value === 'custom') { roomChange(r => { r.walls[+t.dataset.i].turn = 100; }); return; }
    roomChange(r => { r.walls[+t.dataset.i].turn = +t.value; }); return;
  }
  if (t.classList.contains('wcustom')) { const v = parseFloat(t.value); if (Number.isFinite(v)) roomChange(r => { r.walls[+t.dataset.i].turn = v; }); return; }
  const wk = t.dataset.wk;
  if (wk) {
    const id = t.closest('[data-win]').dataset.win;
    roomChange(r => {
      const w = r.windows.find(x => x.id === id);
      if (wk === 'name') w.name = t.value.trim();
      else if (wk === 'host' || wk === 'glass') setWinOpt(r, w, wk, t.value);
      else if (wk === 'wall') { w.wall = +t.value; w.host = null; }
      else { const v = toMM(t.value); if (v >= 0) w[wk] = v; }
    }, false);
    return;
  }
  const bk = t.dataset.bk;
  if (bk) {
    const id = t.closest('[data-box]').dataset.box;
    roomChange(r => {
      const b = r.boxes.find(x => x.id === id);
      if (bk === 'name') b.name = t.value.trim();
      else if (bk === 'wall') { b.wall = +t.value; r.windows.forEach(w => { if (w.host === b.id) w.wall = b.wall; }); }
      else if (bk === 'toCeil') { b.toCeil = t.checked; if (!b.toCeil && !b.h) b.h = Math.max(100, r.height - b.bottom); }
      else { const v = toMM(t.value); if (v >= 0) b[bk] = v; }
    }, false);
    return;
  }
  const mk = t.dataset.mk;
  if (mk) {
    const id = t.closest('[data-beam]').dataset.beam;
    roomChange(r => {
      const bm = r.beams.find(x => x.id === id);
      if (mk === 'name') bm.name = t.value.trim();
      else if (mk === 'wall') bm.wall = +t.value;
      else { const v = toMM(t.value); if (v >= 0) bm[mk] = v; }
    }, false);
    return;
  }
  if (k === 'skOn') { roomChange(r => { r.skirting = { ...(r.skirting || { h: 80, t: 12, color: '#f3f0ea' }), on: t.checked }; }, false); return; }
  if (k === 'skH' || k === 'skT') { const v = toMM(t.value); if (v >= 0) roomChange(r => { r.skirting[k === 'skH' ? 'h' : 't'] = v; }, false); return; }
  if (k === 'skC') { roomChange(r => { r.skirting.color = t.value; }, false); return; }
  const dk = t.dataset.dk;
  if (dk) {
    const id = t.closest('[data-door]').dataset.door;
    roomChange(r => {
      const d = r.doors.find(x => x.id === id);
      if (dk === 'name') d.name = t.value.trim();
      else if (dk === 'wall') d.wall = +t.value;
      else if (dk === 'hinge' || dk === 'swing' || dk === 'leafColor' || dk === 'frameColor' || dk === 'skinOut') d[dk] = t.value;
      else if (dk === 'open') { const v = parseFloat(t.value); if (Number.isFinite(v)) d.open = Math.max(0, Math.min(180, v)); }
      else { const v = toMM(t.value); if (v >= 0) d[dk] = v; }
    }, false);
  }
});

$('#tab-room').addEventListener('toggle', e => {
  const id = e.target.dataset?.card;
  if (!id) return;
  if (e.target.open) openCards.add(id); else openCards.delete(id);
  saveOpen();
}, true);
$('#tab-room').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.closest('summary')) e.preventDefault();
  const p = P();
  if (b.dataset.mode && b.dataset.mode !== p.room.mode) {
    roomChange(r => {
      if (b.dataset.mode === 'walls') {
        r.walls = [{ len: r.w, turn: 90 }, { len: r.d, turn: 90 }, { len: r.w, turn: 90 }, { len: r.d, turn: 90 }];
      } else {
        if (r.walls.length !== 4 && !confirm('切回矩形會只保留前兩面牆的長度，門的位置可能需要重設。確定？')) return;
        r.w = r.walls[0].len; r.d = r.walls[1].len;
        r.doors.forEach(d => { d.wall = Math.min(d.wall, 3); });
        r.windows.forEach(w => { w.wall = Math.min(w.wall, 3); });
        r.boxes.forEach(b => { b.wall = Math.min(b.wall, 3); });
        r.beams.forEach(b => { b.wall = Math.min(b.wall, 3); });
        r.interior = r.interior.filter(i => i < 4);
        p.layouts.forEach(l => l.items.forEach(it => { if (it.wall != null) it.wall = Math.min(it.wall, 3); }));
      }
      r.mode = b.dataset.mode;
    });
    return;
  }
  if (b.dataset.cl) { roomChange(r => { r.closure = b.dataset.cl; }); return; }
  if (b.hasAttribute('data-addwall')) { roomChange(r => { r.walls.push({ len: 1000, turn: 90 }); }); return; }
  if (b.dataset.delwall) {
    const i = +b.dataset.delwall;
    roomChange(r => {
      r.walls.splice(i, 1);
      r.doors = r.doors.filter(d => d.wall !== i).map(d => ({ ...d, wall: d.wall > i ? d.wall - 1 : d.wall }));
      r.windows = r.windows.filter(w => w.wall !== i).map(w => ({ ...w, wall: w.wall > i ? w.wall - 1 : w.wall }));
      const gone = new Set(r.boxes.filter(b => b.wall === i).map(b => b.id));
      r.boxes = r.boxes.filter(b => b.wall !== i).map(b => ({ ...b, wall: b.wall > i ? b.wall - 1 : b.wall }));
      r.windows.forEach(w => { if (gone.has(w.host)) w.host = null; });
      r.interior = r.interior.filter(x => x !== i).map(x => (x > i ? x - 1 : x));
      r.beams = r.beams.filter(x => x.wall !== i).map(x => ({ ...x, wall: x.wall > i ? x.wall - 1 : x.wall }));
      // 掛在被刪掉那面牆上的畫一併移除，其他的牆號往前補
      for (const l of p.layouts) {
        l.items = l.items.filter(it => it.wall !== i);
        l.items.forEach(it => { if (it.wall != null && it.wall > i) it.wall--; });
      }
    });
    plan.closeWall();
    return;
  }
  if (b.hasAttribute('data-adddoor')) {
    const id = uid(); openCards.add(id); saveOpen();
    roomChange(r => { r.doors.push({ id, wall: 0, off: 300, w: 800, h: 2100, hinge: 'start', swing: 'in' }); }, false);
    return;
  }
  if (b.hasAttribute('data-addwin')) {
    const id = uid(); openCards.add(id); saveOpen();
    roomChange(r => { r.windows.push({ id, wall: 0, off: 600, w: 1200, h: 1200, sill: 900 }); }, false);
    return;
  }
  if (b.hasAttribute('data-addbox')) {
    const id = uid(); openCards.add(id); saveOpen();
    roomChange(r => { r.boxes.push({ id, wall: 0, off: 0, w: 1000, depth: 500, bottom: 1900, h: 700, toCeil: true }); }, false);
    return;
  }
  if (b.hasAttribute('data-addbeam')) {
    const id = uid(); openCards.add(id); saveOpen();
    roomChange(r => { r.beams.push({ id, wall: 0, dist: 1000, w: 300, drop: 400 }); }, false);
    return;
  }
  if (b.dataset.delbeam) { roomChange(r => { r.beams = r.beams.filter(x => x.id !== b.dataset.delbeam); }, false); return; }
  if (b.dataset.delbox) {
    roomChange(r => { r.boxes = r.boxes.filter(x => x.id !== b.dataset.delbox); r.windows.forEach(w => { if (w.host === b.dataset.delbox) w.host = null; }); }, false);
    return;
  }
  if (b.dataset.ext != null) {
    const i = +b.dataset.ext;
    roomChange(r => { r.interior = r.interior.filter(x => x !== i); if (b.dataset.v === 'in') r.interior.push(i); }, false);
    return;
  }
  if (b.dataset.delwin) { roomChange(r => { r.windows = r.windows.filter(w => w.id !== b.dataset.delwin); }, false); return; }
  if (b.dataset.deldoor) {
    const d = p.room.doors.find(x => x.id === b.dataset.deldoor);
    roomChange(r => {
      r.doors = r.doors.filter(x => x.id !== d.id);
      for (const l of p.layouts) for (const it of l.items) if (it.host === d.id) { it.off += d.off; it.host = null; it.face = undefined; }
    }, false);
    if (d?.tex) delImage(d.tex);
    return;
  }
  if (b.dataset.doorskindel) {
    const d = p.room.doors.find(x => x.id === b.dataset.doorskindel), old = d.tex;
    roomChange(() => { d.tex = null; }, false);
    delImage(old);
    return;
  }
  if (b.dataset.north != null) { roomChange(r => { r.north = +b.dataset.north; }, false); return; }
  if (b.hasAttribute('data-geo')) {
    if (!navigator.geolocation) { toast('這個瀏覽器不支援定位'); return; }
    toast('定位中…（瀏覽器會詢問是否允許）');
    navigator.geolocation.getCurrentPosition(
      pos => roomChange(r => { r.lat = +pos.coords.latitude.toFixed(5); r.lng = +pos.coords.longitude.toFixed(5); r.tz = -new Date().getTimezoneOffset() / 60; }, false),
      err => toast('無法取得位置：' + (err.code === 1 ? '被拒絕了，可以改用貼上座標' : err.message)),
      { enableHighAccuracy: true, timeout: 15000 });
    return;
  }
  if (b.hasAttribute('data-compass')) { readCompass(); return; }
  if (b.hasAttribute('data-floordel')) { const old = p.room.floorTex; roomChange(r => { r.floorTex = null; }, false); delImage(old); }
});

$('#tab-room').addEventListener('change', async e => {
  const did = e.target.dataset.doorskin || e.target.dataset.doorskinout;
  if (!did) return;
  const outside = !!e.target.dataset.doorskinout, key = outside ? 'texOut' : 'tex';
  const file = e.target.files[0], d = P().room.doors.find(x => x.id === did);
  if (!file || !d) return;
  const lw = Math.max(50, d.w - 2 * doorFrame(d)), lh = doorLeafH(d);
  const blob = await rectify(file, { aspect: lw / lh, title: `校正${nm(d, '門')}${outside ? '門外側' : ''}的門片照片`, orient: outside ? '站在門外、正面看過去的方向，只框門片' : '站在房內、正面看過去的方向，只框門片、不含門框' });
  if (!blob) return;
  const id = await putImage(blob), old = d[key];
  roomChange(() => { d[key] = id; }, false);
  if (old) delImage(old);
});
$('#tab-room').addEventListener('change', async e => {
  if (!e.target.hasAttribute('data-floorfile')) return;
  const file = e.target.files[0];
  if (!file) return;
  const blob = await rectify(file, { aspect: 1, title: '框選一塊正方形的地板' });
  if (!blob) return;
  const id = await putImage(blob);
  const old = P().room.floorTex;
  roomChange(r => { r.floorTex = id; }, false);
  if (old) delImage(old);
  toast('框選區域的實際寬度可在下方調整');
});

// ---------- 指南針 ----------
async function readCompass() {
  try {
    if (typeof DeviceOrientationEvent?.requestPermission === 'function' && (await DeviceOrientationEvent.requestPermission()) !== 'granted') { toast('需要允許使用動作與方向感測'); return; }
  } catch { toast('需要允許使用動作與方向感測'); return; }
  const vals = [];
  const onEv = e => {
    const h = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? 360 - e.alpha : null);
    if (h != null) vals.push(h);
  };
  window.addEventListener('deviceorientation', onEv);
  window.addEventListener('deviceorientationabsolute', onEv);
  toast('讀取中，手機請保持平放不動…');
  await new Promise(r => setTimeout(r, 1500));
  window.removeEventListener('deviceorientation', onEv);
  window.removeEventListener('deviceorientationabsolute', onEv);
  if (!vals.length) { toast('讀不到指南針，請改用手動輸入角度'); return; }
  // 角度平均要用向量，避免 359° 和 1° 平均成 180°
  const x = vals.reduce((s, v) => s + Math.cos((v * Math.PI) / 180), 0), y = vals.reduce((s, v) => s + Math.sin((v * Math.PI) / 180), 0);
  const heading = normDeg((Math.atan2(y, x) * 180) / Math.PI);
  roomChange(r => { r.north = +normDeg(360 - heading).toFixed(1); }, false);
  toast(`平面圖上方朝 ${bearingName(heading)}（${heading.toFixed(0)}°），已更新北方`);
}

// ---------- 日照 ----------
const sun = { on: false, doy: doyOf(new Date()), min: Math.round((new Date().getHours() * 60 + new Date().getMinutes()) / 5) * 5, timer: null };
function applySun() {
  const r = P()?.room;
  document.querySelectorAll('[data-sun]').forEach(b => b.classList.toggle('on', sun.on));
  $('#sunBar').hidden = !sun.on;
  if (!sun.on || !r || r.lat == null) { plan.sun = null; v3d?.setSun(null); plan.draw(); updateHint(); return; }
  const year = new Date().getFullYear(), tz = r.tz ?? 8;
  const pos = sunPos(localDate(year, sun.doy, sun.min, tz), r.lat, r.lng);
  const d = sunDir2(pos.bearing, r.north || 0);
  plan.sun = { d, alt: pos.alt };
  v3d?.setSun({ d, alt: pos.alt });
  plan.draw();
  const info = dayInfo(year, sun.doy, r.lat, r.lng, tz);
  $('#sunDay').value = sun.doy; $('#sunTime').value = sun.min;
  $('#sunDayVal').textContent = mdOf(year, sun.doy);
  $('#sunTimeVal').textContent = hm(sun.min);
  const lit = (r.windows || []).length ? '' : '・還沒有窗戶，到「房間」新增後才看得到陽光照進來';
  $('#sunInfo').textContent = pos.alt > 0
    ? `太陽在${bearingName(pos.bearing)}方（${pos.bearing.toFixed(0)}°），仰角 ${pos.alt.toFixed(0)}°・日出 ${hm(info.rise)}、日落 ${hm(info.set)}${lit}`
    : `太陽在地平線下・日出 ${info.rise != null ? hm(info.rise) : '—'}、日落 ${info.set != null ? hm(info.set) : '—'}`;
  $('#hint').hidden = true;
}
function toggleSun() {
  if (!sun.on && P()?.room.lat == null) {
    toast('先在「房間」分頁設定座標與北方');
    isMobile() ? openSheet('room') : setTab('room');
    return;
  }
  sun.on = !sun.on;
  if (!sun.on) stopPlay();
  if (sun.on && night) setNight(false); // 日照模式自己會依時間變暗，兩者擇一
  applySun();
}

// ---------- 夜間 ----------
let night = false;
function setNight(on) {
  night = on;
  document.querySelectorAll('[data-night]').forEach(b => b.classList.toggle('on', night));
  if (night && sun.on) { sun.on = false; stopPlay(); applySun(); }
  v3d?.setNight(night);
  if (night && !L()?.items.some(it => { const li = lib(it.libId); return (isModel(li) || (isGlb(li) && lightOf(li.glbMeta))) && it.light !== false; })) toast('房間裡沒有開著的燈，所以幾乎全暗');
}
document.querySelectorAll('[data-night]').forEach(b => { b.onclick = () => setNight(!night); });
function stopPlay() { clearInterval(sun.timer); sun.timer = null; $('#sunPlay').textContent = '▶'; }
document.querySelectorAll('[data-sun]').forEach(b => { b.onclick = toggleSun; });
$('#sunDay').oninput = e => { sun.doy = +e.target.value; applySun(); };
$('#sunTime').oninput = e => { sun.min = +e.target.value; applySun(); };
$('#sunBar .sunpre').onclick = e => {
  const d = e.target.closest('button')?.dataset.d;
  if (!d) return;
  sun.doy = d === 'today' ? doyOf(new Date()) : +d;
  applySun();
};
$('#sunPlay').onclick = () => {
  if (sun.timer) return stopPlay();
  const r = P().room, info = dayInfo(new Date().getFullYear(), sun.doy, r.lat, r.lng, r.tz ?? 8);
  if (sun.min < (info.rise ?? 0) || sun.min >= (info.set ?? 1440)) sun.min = Math.floor((info.rise ?? 360) / 5) * 5;
  $('#sunPlay').textContent = '❚❚';
  sun.timer = setInterval(() => {
    sun.min += 5;
    if (sun.min >= (info.set ?? 1440)) { stopPlay(); return; }
    applySun();
  }, 60);
};

// ---------- 擺法方案 ----------
function renderLay() {
  const box = $('#tab-lay');
  const p = P();
  if (!p) return;
  const lay = L(p);
  box.innerHTML = `
    <p class="mute small">同一個房間可以存好幾種擺法，切換比較。房間的形狀和門是共用的。</p>
    <div class="layList">${p.layouts.map(l => `
      <div class="layRow ${l.id === lay.id ? 'on' : ''}" data-id="${l.id}">
        <button class="ghost lname" data-a="open">${l.id === lay.id ? '● ' : '○ '}${esc(l.name)}<small>${l.items.length} 件物品</small></button>
        <button class="ghost" data-a="rename">改名</button>
        <button class="ghost danger" data-a="del" ${p.layouts.length <= 1 ? 'disabled' : ''}>刪除</button>
      </div>`).join('')}</div>
    <div class="btns"><button data-a="dup" class="primary">複製目前方案</button><button data-a="blank">新增空白方案</button></div>
    <div class="lbl">量測線</div>
    <p class="mute small">目前方案有 ${lay.measures.length} 條量測線。在 2D 上方切到「量測線」模式可以新增或刪除。</p>
    ${lay.measures.length ? '<button data-a="clearMeasures" class="danger">清除全部量測線</button>' : ''}`;
}

$('#tab-lay').addEventListener('click', e => {
  const a = e.target.closest('button')?.dataset.a;
  if (!a) return;
  const p = P();
  const id = e.target.closest('.layRow')?.dataset.id;
  const l = p.layouts.find(x => x.id === id);
  if (a === 'open' && l) { checkpoint(); p.activeLayout = l.id; S.sel = null; changed(); emit('selection'); return; }
  if (a === 'rename' && l) { const n = prompt('方案名稱', l.name); if (n?.trim()) { checkpoint(); l.name = n.trim(); changed(); } return; }
  if (a === 'del' && l) { if (!confirm(`刪除「${l.name}」？`)) return; checkpoint(); p.layouts = p.layouts.filter(x => x.id !== l.id); if (p.activeLayout === l.id) p.activeLayout = p.layouts[0].id; S.sel = null; changed(); emit('selection'); return; }
  if (a === 'dup' || a === 'blank') {
    checkpoint();
    const cur = L(p);
    const nl = newLayout(`方案 ${String.fromCharCode(65 + p.layouts.length)}`);
    if (a === 'dup') {
      const idMap = new Map();
      nl.items = cur.items.map(it => { const nid = uid(); idMap.set(it.id, nid); return { ...it, id: nid }; });
      const fix = r => (r.k === 'item' ? { ...r, id: idMap.get(r.id) } : { ...r });
      nl.measures = cur.measures.map(m => ({ id: uid(), a: fix(m.a), b: fix(m.b) }));
    }
    p.layouts.push(nl); p.activeLayout = nl.id; S.sel = null;
    changed(); emit('selection');
    toast(`已建立「${nl.name}」`);
    return;
  }
  if (a === 'clearMeasures') { checkpoint(); L(p).measures = []; changed(); }
});

// ---------- 專案（空間）清單 ----------
function openProjects() {
  const fmt = t => new Date(t).toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const m = modal('我的空間', `
    <div class="projList">${[...S.projects].sort((a, b) => b.updated - a.updated).map(p => `
      <div class="projRow ${p.id === S.projectId ? 'on' : ''}" data-id="${p.id}">
        <button class="ghost pname" data-a="open"><b>${esc(p.name)}</b><small>${p.room.mode === 'rect' ? `${cm(p.room.w)} × ${cm(p.room.d)} cm` : `${p.room.walls.length} 面牆`}・${p.layouts.length} 個方案・${fmt(p.updated)}</small></button>
        <button class="ghost" data-a="rename">改名</button><button class="ghost" data-a="copy">複製</button><button class="ghost danger" data-a="del">刪除</button>
      </div>`).join('')}</div>
    <div class="btns"><button data-a="new" class="primary">＋ 新空間</button></div>
    <p class="mute small">每個空間是一個獨立的專案（例如：現在的房間、下一個租屋處）。物品庫是共用的，所以同一批傢俱可以拿去不同空間試擺。</p>`);
  m.el.onclick = async e => {
    const a = e.target.closest('button')?.dataset.a;
    if (!a) return;
    const p = S.projects.find(x => x.id === e.target.closest('.projRow')?.dataset.id);
    if (a === 'new') {
      const name = prompt('新空間的名稱', '新空間');
      if (!name) return;
      m.close();
      await addProject(newProject(name.trim()));
      openSheet('room');
      toast('先在「房間」分頁填尺寸');
      return;
    }
    if (!p) return;
    if (a === 'open') { m.close(); openProject(p.id); return; }
    if (a === 'rename') { const n = prompt('空間名稱', p.name); if (n?.trim()) { p.name = n.trim(); await saveProjectNow(p); m.close(); openProjects(); } return; }
    if (a === 'copy') {
      const c = JSON.parse(JSON.stringify(p));
      c.id = uid(); c.name = p.name + '（副本）'; c.created = c.updated = Date.now();
      m.close(); await addProject(c); return;
    }
    if (a === 'del') { if (!confirm(`刪除「${p.name}」？這個動作無法復原（物品庫不受影響）。`)) return; await removeProject(p.id); m.close(); openProjects(); }
  };
}

// ---------- 選單：備份、設定、說明 ----------
function openMenu() {
  const canShare = !!navigator.canShare;
  const m = modal('選單', `
    <div class="lbl">備份與搬移</div>
    <p class="mute small">資料只存在<b>這台裝置的這個瀏覽器</b>。要在手機和電腦之間搬資料，請匯出備份檔，再到另一台裝置匯入（AirDrop 最快）。</p>
    <div class="btns"><button data-a="export" class="primary">下載備份檔</button>${canShare ? '<button data-a="share">分享／AirDrop</button>' : ''}
      <label class="btn">匯入備份檔<input type="file" accept=".json,application/json" hidden data-import></label></div>
    <div class="lbl">設定</div>
    <label class="inline">你的身高（cm）<input data-k="stature" type="number" inputmode="decimal" step="0.1" value="${cm(S.settings.stature)}"></label>
    <p class="mute small">3D 走動時的眼睛高度會用「身高 − 11 cm」估算，走動時也可以隨時調整。</p>
    <div class="lbl">操作說明</div>
    <ul class="help">
      <li><b>擺放</b>：只在 2D 擺。拖曳移動（預設以 1 cm 為單位，按住 Shift 微調 0.1 cm），靠近牆或其他物件的邊會自動貼齊。</li>
      <li><b>精確距離</b>：選取物件 → 點它的一條邊 → 點另一條邊（牆、門框、其他物件）→ 輸入距離。不平行的話會自動轉正。</li>
      <li><b>鎖定</b>：鎖住的物件不會被拖動，但可以當距離基準。</li>
      <li><b>牆面（掛畫、窗戶）</b>：在平面圖點一面牆（或牆名標籤），切到牆面視圖。可以拖曳畫和窗戶，也能用「點邊 → 點基準邊」對齊天花板、門框、傢俱頂面或其他畫。</li>
      <li><b>牆面量體與外牆</b>：在「房間」可以新增貼牆凸出的量體（例如冷氣窗台），窗戶可以開在它的正面，玻璃可選透明或霧面。也可以標記哪些牆是室內牆：室內牆上的門窗不會有陽光照進來。</li>
      <li><b>門</b>：門寬、門高是含門框的總尺寸，另外設定門框寬，開門時只有門片會轉。3D 裡點門就能開關。門片可以設定顏色或上傳貼皮照片；海報、畫的右側面板選「貼在：門」，就會跟著門片一起轉。</li>
      <li><b>房間結構</b>：門、窗、量體、樑都可以自訂名稱，點標題可以折疊或展開。踢腳線打開後，傢俱會貼齊踢腳線表面。</li>
      <li><b>標籤篩選</b>：物品庫上方點標籤就能篩選（選多個＝同時符合），例如「房東的」「自己的」。</li>
      <li><b>指北針</b>：點左下角的指北針可切換「房間擺正」和「正北朝上」，像 Google 地圖一樣。</li>
      <li><b>日照</b>：先在「房間」分頁設定座標和北方，再按「☀️ 日照」。拖日期和時間（或按 ▶ 播放一天），2D 會畫出陽光落在地板上的範圍（虛線＝被傢俱擋住的部分），3D 會模擬陽光從窗戶照進來。目前還沒計入周邊建物遮擋。日落後 3D 會跟著變暗。</li>
      <li><b>夜間</b>：3D 右上「🌙 夜間」會把室外變全暗，只剩開著的燈（目前是 FORSÅ 工作燈）。窗戶玻璃選「反光（單向鏡）」時，室外越暗越像鏡子，白天則同時看得到外面和房間的倒影。</li>
      <li><b>量測線</b>：切到「量測線」模式，點兩條平行的邊，就會一直顯示它們之間的距離。</li>
      <li><b>快捷鍵</b>：⌘Z 復原、⇧⌘Z 重做、方向鍵移動 1 cm（Shift 0.1 cm）、R 旋轉 90°、L 鎖定、Delete 移出、Esc 取消。</li>
      <li><b>3D 走動</b>：WASD／方向鍵移動、拖曳轉頭、Shift 快走、R／F 升降視線；手機用左下搖桿。</li>
    </ul>
    <p class="mute small">v0.17.0・資料不會上傳到任何伺服器。</p>`);
  const el = m.el;
  el.querySelector('[data-k="stature"]').onchange = async e => {
    const v = toMM(e.target.value);
    if (v > 500) { S.settings.stature = v; await saveSettings(); toast('已更新身高'); }
  };
  el.querySelector('[data-import]').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const n = await importData(JSON.parse(await file.text()));
      m.close();
      toast(`已匯入：${n.proj} 個空間、${n.lib} 件物品、${n.img} 張照片`);
    } catch (err) { alert('匯入失敗：' + err.message); }
  };
  el.onclick = async e => {
    const a = e.target.closest('button')?.dataset.a;
    if (a !== 'export' && a !== 'share') return;
    const data = await exportData();
    const d = new Date();
    const name = `房間擺設備份-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    if (a === 'share') {
      const file = new File([blob], name, { type: 'application/json' });
      if (navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch { /* 使用者取消 */ } return; }
    }
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
}

// ---------- 側欄 / 手機底部抽屜 ----------
function setTab(t) {
  document.querySelectorAll('#side .tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  ['lib', 'room', 'lay'].forEach(x => { $('#tab-' + x).hidden = x !== t; });
  document.querySelectorAll('#mobileNav button[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === t && $('#side').classList.contains('open')));
}
function openSheet(t) { setTab(t); $('#side').classList.add('open'); setTab(t); }
function closeSheet() { $('#side').classList.remove('open'); setTab(document.querySelector('#side .tabs button.on')?.dataset.tab || 'lib'); }

$('#side .tabs').onclick = e => { const t = e.target.closest('button')?.dataset.tab; if (t) setTab(t); };
$('#sheetClose').onclick = closeSheet;
$('#mobileNav').onclick = e => {
  const t = e.target.closest('button')?.dataset.tab;
  if (!t) return;
  const open = $('#side').classList.contains('open');
  const cur = document.querySelector('#side .tabs button.on')?.dataset.tab;
  if (open && cur === t) closeSheet(); else openSheet(t);
};

// ---------- 2D / 3D ----------
async function setView(v) {
  view = v;
  document.querySelectorAll('#viewSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  $('#c2d').hidden = v !== '2d';
  $('#tools2d').hidden = v !== '2d';
  $('#v3d').hidden = v !== '3d';
  $('#tools3d').hidden = v !== '3d';
  plan.active = v === '2d';
  if (v === '2d') { plan.resize(); v3d?.show(false); $('#joy').hidden = true; $('#walkHelp').hidden = true; }
  else {
    plan.cancelPick();
    if (!v3d) {
      $('#v3d').innerHTML = '<div class="loading">載入 3D…</div>';
      try {
        const { View3D } = await import('./view3d.js?v=0.17.0');
        $('#v3d').innerHTML = '';
        v3d = new View3D($('#v3d'), {
          onEye: cmv => { $('#eye').value = cmv; $('#eyeVal').textContent = cmv + ' cm'; },
          onPickItem: id => { S.sel = id; emit('selection'); },
        });
        v3d.bindJoystick($('#joy'));
        if (sun.on) applySun();
        if (night) v3d.setNight(true);
      } catch (err) {
        $('#v3d').innerHTML = `<div class="loading">3D 載入失敗（需要網路）：${esc(err.message)}</div>`;
        return;
      }
    }
    if (view === '3d') { v3d.show(true); syncWalkUI(); }
  }
  renderInspector();
  updateHint();
}

function syncWalkUI() {
  const walk = v3d?.mode === 'walk';
  document.querySelectorAll('#camSeg button').forEach(b => b.classList.toggle('on', b.dataset.m === (walk ? 'walk' : 'orbit')));
  $('#eyeBox').hidden = !walk;
  $('#btnPLock').hidden = !walk || matchMedia('(pointer: coarse)').matches;
  $('#joy').hidden = !walk || !matchMedia('(pointer: coarse)').matches;
  $('#walkHelp').hidden = !walk;
  $('#walkHelp').textContent = matchMedia('(pointer: coarse)').matches
    ? '左下搖桿移動・在畫面上滑動轉頭・點門可開關'
    : 'WASD／方向鍵移動・拖曳轉頭・Shift 快走・R／F 升降視線・點門可開關';
  if (walk) { const e = Math.round(v3d.eye * 100); $('#eye').value = e; $('#eyeVal').textContent = e + ' cm'; }
}

$('#viewSeg').onclick = e => { const v = e.target.closest('button')?.dataset.v; if (v && v !== view) setView(v); };
$('#camSeg').onclick = e => {
  const m = e.target.closest('button')?.dataset.m;
  if (!m || !v3d) return;
  if (m === 'walk') v3d.eye = (S.settings.stature - 110) / 1000;
  v3d.setMode(m);
  syncWalkUI();
};
$('#eye').oninput = e => { v3d?.setEye(+e.target.value); $('#eyeVal').textContent = e.target.value + ' cm'; };
$('#btnPLock').onclick = () => { v3d?.lockPointer(); toast('移動滑鼠轉頭，按 Esc 離開'); };

$('#modeSeg').onclick = e => {
  const m = e.target.closest('button')?.dataset.m;
  if (!m) return;
  document.querySelectorAll('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  plan.setMode(m);
};
$('#backPlan').onclick = () => plan.closeWall();
function onViewChange() {
  const ev = plan.ev;
  $('#backPlan').hidden = !ev;
  $('#elevTitle').hidden = !ev;
  $('#modeSeg').hidden = !!ev;
  document.querySelectorAll('#modeSeg button').forEach(b => b.classList.toggle('on', b.dataset.m === plan.mode));
  if (ev) { const walls = wallsNow(); $('#elevTitle').textContent = `${wallName(ev.wall, walls.length)} 牆面`; }
  renderInspector();
  updateHint();
}
$('#zoomIn').onclick = () => plan.zoomAt(plan.w / 2, plan.h / 2, 1.25);
$('#zoomOut').onclick = () => plan.zoomAt(plan.w / 2, plan.h / 2, 0.8);
$('#zoomFit').onclick = () => plan.fit();

$('#btnUndo').onclick = () => undo();
$('#btnRedo').onclick = () => redo();
$('#btnProj').onclick = openProjects;
$('#btnMenu').onclick = openMenu;

function renderTitle() { $('#projName').textContent = P()?.name || ''; document.title = `${P()?.name || ''}・房間擺設`; }

// ---------- 鍵盤 ----------
window.addEventListener('keydown', e => {
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '') || !$('#modal').hidden || document.querySelector('.rectify')) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (view !== '2d') return;
  if (e.key === 'Escape') {
    if (plan.ev) {
      if (plan.ev.pick) plan.cancelPick();
      else if (S.sel) { S.sel = null; emit('selection'); }
      else plan.closeWall();
      return;
    }
    if (plan.pick) plan.cancelPick();
    else if (plan.mode === 'measure') { plan.mpick = null; $('#modeSeg [data-m="select"]').click(); }
    else if (S.sel) { S.sel = null; emit('selection'); }
    return;
  }
  const arrows = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  if (plan.ev) {
    if (arrows[e.key] && S.sel) { e.preventDefault(); const st = e.shiftKey ? 1 : 10; plan.ev.nudge(arrows[e.key][0] * st, -arrows[e.key][1] * st); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel) { e.preventDefault(); $('#inspector [data-a="del"], #inspector [data-a="delwin"]')?.click(); }
    if ((e.key === 'l' || e.key === 'L')) $('#inspector [data-a="lock"]')?.click();
    return;
  }
  const it = selItem();
  if (!it) return;
  if (arrows[e.key]) {
    e.preventDefault();
    if (it.locked) { toast('已鎖定'); return; }
    const st = e.shiftKey ? 1 : 10;
    const wd = plan.toWDelta(arrows[e.key][0] * st * plan.scale, arrows[e.key][1] * st * plan.scale); // 方向鍵跟著畫面方向
    checkpoint(); it.x += wd.x; it.y += wd.y; changed();
    return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); $('#inspector [data-a="del"]')?.click(); return; }
  if (e.key === 'r' || e.key === 'R') { $('#inspector [data-a="cw"]')?.click(); return; }
  if (e.key === 'l' || e.key === 'L') { $('#inspector [data-a="lock"]')?.click(); }
});

// ---------- 事件串接 ----------
const ui = { toast, updateHint, showDistance, hideDistance, onViewChange, refreshInspector: () => {
  const it = selItem(); const inp = $('#inspector [data-k="rot"]');
  if (it && inp && document.activeElement !== inp) inp.value = +it.rot.toFixed(1);
} };

onClothReady(() => emit('cloth'));
on(what => {
  if (what === 'switch') { plan.closeWall(); plan.needFit = true; plan.fit(); plan.pick = null; plan.mpick = null; hideDistance(); renderTitle(); }
  if (['project', 'library', 'images', 'switch', 'selection'].includes(what)) plan.draw();
  if (what === 'project' && plan.ev && !plan.ev.data()) plan.closeWall();
  if (what === 'project' && plan.ev) $('#elevTitle').textContent = `${wallName(plan.ev.wall, wallsNow().length)} 牆面`;
  if (what === 'project' || what === 'switch') {
    renderRoom();
    renderLay(); renderLib(); renderInspector();
  }
  if (what === 'library' || what === 'images') { renderLib(); renderInspector(); if (what === 'images') renderRoom(); }
  if (what === 'selection') renderInspector();
  // 背景的布料模擬算好了：重畫；選到的是布就更新面板（例如「蓋在哪些傢俱上」）
  if (what === 'cloth') { plan.draw(); const sl = selItem() && lib(selItem().libId); if ((isThrow(sl) || isCloth(sl)) && !document.activeElement?.closest?.('#inspector input')) renderInspector(); }
  if (v3d && what === 'cloth') v3d.markDirty();
  if (what === 'projects') renderTitle();
  if (what === 'history') { const h = histState(); $('#btnUndo').disabled = !h.u; $('#btnRedo').disabled = !h.r; }
  if (v3d && ['project', 'library', 'images', 'switch', 'settings'].includes(what)) v3d.markDirty();
  if ((what === 'project' || what === 'switch') && sun.on) applySun();
  if (what === 'project' || what === 'switch') plan.syncNorth();
  updateHint();
});


// ---------- 啟動 ----------
// ---------- 版本檢查 ----------
const APP_VERSION = '0.17.0';
let lastCheck = 0;
async function checkUpdate() {
  if (Date.now() - lastCheck < 60000 || location.protocol === 'file:') return;
  lastCheck = Date.now();
  try {
    const j = await (await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' })).json();
    if (!j.v || j.v === APP_VERSION) return;
    const key = 'rp-reloaded-' + j.v;
    if (sessionStorage.getItem(key)) return; // 避免重整迴圈
    sessionStorage.setItem(key, '1');
    await flushSaves();
    location.replace(`${location.pathname}?r=${Date.now()}`); // 換網址＝不用快取的 index.html
  } catch { /* 離線就算了 */ }
}
if (location.search.includes('r=')) history.replaceState(null, '', location.pathname);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });

(async function start() {
  checkUpdate();
  await loadAll();
  plan = new Plan2D($('#c2d'), ui);
  window.__rp = { plan, get v3d() { return v3d; } }; // 除錯用
  renderTitle(); renderLib(); renderRoom(); renderLay(); renderInspector();
  setTab('lib');
  emit('history');
  updateHint();
  if (!S.library.length && P().room.w === 3000 && P().room.mode === 'rect' && !L().items.length) {
    setTimeout(() => { isMobile() ? openSheet('room') : setTab('room'); toast('歡迎！先在「房間」填入你量的尺寸'); }, 300);
  }
})();
