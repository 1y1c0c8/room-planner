// 匯入的 3D 模型（.glb）：讀檔、量尺寸、算 2D 俯視輪廓，以及可動模型的驅動
// 可動模型＝Teardown 匯出的格式：每個「輸入」（曲軸角度、收放、爆炸圖…）是一段動畫，動畫的時間軸就是輸入值
// （規格：github.com/1y1c0c8/teardown 的 docs/EXPORT.md）。一般 .glb 沒有這些資料，就當靜態模型。
import * as THREE from 'three';
import { db } from './db.js?v=0.16.0';

let loaderP = null;
const loader = () => (loaderP ||= import('three/addons/loaders/GLTFLoader.js').then(m => new m.GLTFLoader()));

// 檔案 → { scene, animations, meta }
export async function parseGlb(buf) {
  const g = await (await loader()).parseAsync(buf, '');
  let meta = null;
  g.scene.traverse(o => { if (o.userData?.teardown_motion) meta = o.userData.teardown_motion; });
  return { scene: g.scene, animations: g.animations, meta };
}

// 新增物品時用：尺寸（mm，已乘縮放）、俯視輪廓、可動資訊
export async function analyzeGlb(blob, scale = 1) {
  const { scene, meta } = await parseGlb(await blob.arrayBuffer());
  const box = new THREE.Box3().setFromObject(scene);
  const sz = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const k = 1000 * scale; // 公尺 → mm
  // 俯視輪廓：所有頂點投影到地面取凸包（以外框中心為原點，mm）
  const pts = [];
  const v = new THREE.Vector3();
  scene.updateMatrixWorld(true);
  scene.traverse(o => {
    if (!o.isMesh) return;
    const p = o.geometry.attributes.position, step = Math.max(1, Math.floor(p.count / 4000));
    for (let i = 0; i < p.count; i += step) {
      v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
      pts.push([(v.x - c.x) * k, (v.z - c.z) * k]);
    }
  });
  return {
    w: Math.max(1, Math.round(sz.x * k)), d: Math.max(1, Math.round(sz.z * k)), h: Math.max(1, Math.round(sz.y * k)),
    hull: hull(pts).map(([x, y]) => [Math.round(x), Math.round(y)]),
    meta: meta ? slimMeta(meta) : null,
  };
}
// 正面圖（去背 PNG）：掛在牆上的模型在牆面視圖、物品庫縮圖用；畫面剛好是模型外框
export async function frontImage(blob) {
  const { scene } = await parseGlb(await blob.arrayBuffer());
  const box = new THREE.Box3().setFromObject(scene), sz = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const k = 900 / Math.max(sz.x, sz.y), r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  try {
    r.setSize(Math.max(1, Math.round(sz.x * k)), Math.max(1, Math.round(sz.y * k)), false);
    const s = new THREE.Scene(), sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(-1, 2, 3);
    s.add(scene, new THREE.HemisphereLight(0xffffff, 0x9a958c, 2.2), sun);
    const cam = new THREE.OrthographicCamera(-sz.x / 2, sz.x / 2, sz.y / 2, -sz.y / 2, 0, sz.z * 1.2 + 0.02);
    cam.position.set(c.x, c.y, box.max.z + sz.z * 0.1 + 0.01);
    r.render(s, cam);
    return await new Promise(ok => r.domElement.toBlob(ok, 'image/png'));
  } finally { r.dispose(); r.forceContextLoss(); }
}
// 物品庫裡只留介面需要的部分（數值表照存，面板要顯示讀數）
const slimMeta = m => ({ title: m.title, about: m.about, inputs: m.inputs, parts: m.parts || [], readouts: m.readouts || [] });

// 單調鏈凸包
function hull(P) {
  if (P.length < 3) return P;
  P = [...P].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of P) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  const h = lo.slice(0, -1).concat(up.slice(0, -1));
  // 點太多就抽稀（2D 只是畫個輪廓）
  if (h.length <= 64) return h;
  const s = h.length / 64;
  return Array.from({ length: 64 }, (_, i) => h[Math.floor(i * s)]);
}

// ---------- 3D 場景用：每個檔案只解析一次，每件物品各自 clone 一份 ----------
const cache = new Map(); // 圖庫 id → Promise<{ scene, animations, meta }>
export function loadGlb(id) {
  if (!cache.has(id)) cache.set(id, db.get('images', id).then(r => (r ? r.blob.arrayBuffer().then(parseGlb) : null)));
  return cache.get(id);
}
export const forgetGlb = id => cache.delete(id);

// 會發光的模型：.glb 不帶光源，燈泡的位置寫在這裡，用模型標題對應（已經放進物品庫的舊檔也適用）
// at／aim＝光源位置與照射目標，用 node 自己的座標（這盞燈是公分）；glow＝開燈時自己發亮的零件與亮度；近距離不擋光的零件列在 clear
const LIGHTS = {
  'IKEA FORSÅ 工作燈（重做版）': { node: 'shade', at: [0, -0.6, 0], aim: [0, -20, 0], glow: { bulb: 2.6, mesh_108: 2.6, shade_inside: 0.8, mesh_107: 0.8 }, clear: ['bulb', 'mesh_108', 'mesh_107'] },
};
export const lightOf = meta => LIGHTS[meta?.title] || null;

// 一件物品的實體：外層＝房間座標（mm→m、旋轉、坐在支撐面上）；內層把模型的外框中心、底部移到原點
export function instanceGlb(src, li) {
  const root = src.scene.clone(true);
  // 材質各自一份，隔離零件時才能單獨調透明度
  root.traverse(o => { if (o.isMesh) { o.material = Array.isArray(o.material) ? o.material.map(m => m.clone()) : o.material.clone(); o.castShadow = o.receiveShadow = true; } });
  const inner = new THREE.Group();
  inner.add(root);
  const box = new THREE.Box3().setFromObject(root);
  const c = box.getCenter(new THREE.Vector3());
  root.position.set(-c.x, -box.min.y, -c.z);
  const k = li.glbScale || 1;
  inner.scale.setScalar(k);
  const outer = new THREE.Group();
  outer.add(inner);

  const meta = src.meta;
  const mixer = new THREE.AnimationMixer(root);
  const acts = {};
  for (const inp of meta?.inputs || []) {
    let clip = src.animations.find(a => a.name === inp.clip);
    if (!clip) continue;
    // 疊加的輸入：差值要從「預設值」算起，因為模型檔本身就是預設姿勢（fps 給 1，參考影格就等於秒數）
    if (inp.blend === 'additive') { clip = clip.clone(); THREE.AnimationUtils.makeClipAdditive(clip, toTime(inp, inp.default ?? inp.min), clip, 1); }
    const a = mixer.clipAction(clip);
    if (inp.blend === 'additive') a.blendMode = THREE.AdditiveAnimationBlendMode;
    a.play();
    a.paused = true;
    acts[inp.id] = { a, inp };
  }
  const nodesOf = new Map((meta?.parts || []).map(p => [p.id, p.nodes]));
  const meshes = [];
  root.traverse(o => o.isMesh && meshes.push(o));
  // 光源（與特製檯燈同一組參數；強度 0 時不影響畫面）
  const def = lightOf(meta), shadeNode = def && root.getObjectByName(def.node);
  let spot = null;
  const glowing = [];
  if (shadeNode) {
    spot = new THREE.SpotLight(0xffdcae, 0, 0, 1.22, 0.12, 2);
    spot.castShadow = true;
    spot.shadow.mapSize.set(1024, 1024);
    spot.shadow.camera.near = 0.004; spot.shadow.camera.far = 8;
    spot.shadow.bias = -0.0004;
    spot.position.set(...def.at);
    spot.target.position.set(...def.aim);
    shadeNode.add(spot, spot.target);
    for (const n of def.clear) { const o = root.getObjectByName(n); if (o) o.castShadow = false; }
    for (const [n, k] of Object.entries(def.glow)) { const o = root.getObjectByName(n); if (o) glowing.push([o.material, k]); }
  }
  const inst = {
    outer, meta, phase: 0,
    lamp: spot && { spot },
    setLight(on) {
      if (!spot) return;
      spot.intensity = on ? 1.4 : 0;
      for (const [m, k] of glowing) m.emissiveIntensity = on ? k : 0;
    },
    // 設定所有輸入（沒給的用預設值）
    set(values = {}) {
      for (const [id, { a, inp }] of Object.entries(acts)) {
        const v = values[id] ?? inp.default ?? inp.min;
        a.time = toTime(inp, v);
      }
      mixer.update(0);
    },
    // 隔離零件：其餘變半透明
    isolate(partId) {
      const keep = new Set();
      for (const n of nodesOf.get(partId) || []) root.getObjectByName(n)?.traverse(o => keep.add(o));
      for (const m of meshes) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mt of mats) {
          mt.userData.o0 ??= { t: mt.transparent, o: mt.opacity, d: mt.depthWrite };
          const ghost = partId && !keep.has(m);
          mt.transparent = ghost || mt.userData.o0.t;
          mt.opacity = ghost ? 0.12 * mt.userData.o0.o : mt.userData.o0.o;
          mt.depthWrite = ghost ? false : mt.userData.o0.d;
          mt.needsUpdate = true;
        }
      }
    },
    dispose() { mixer.stopAllAction(); spot?.dispose(); root.traverse(o => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose()); }); },
  };
  return inst;
}

// 輸入值 → 動畫時間（循環的輸入繞回範圍內；停在最後一格之前）
export function toTime(inp, v) {
  let u = (v - inp.min) / (inp.max - inp.min || 1);
  u = inp.periodic ? u - Math.floor(u) : Math.min(1, Math.max(0, u));
  return u * inp.seconds * 0.99999;
}
// 讀數：取最接近目前輸入值的取樣
export function readoutAt(r, inp, v) {
  let u = (v - inp.min) / (inp.max - inp.min || 1);
  u = inp.periodic ? u - Math.floor(u) : Math.min(1, Math.max(0, u));
  return r.values[Math.round(u * (r.values.length - 1))];
}
// 自動播放的輸入：第一個 replace（主驅動）
export const driveOf = meta => meta?.inputs.find(i => i.blend !== 'additive') || null;
