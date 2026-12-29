// 3D 檢視：環繞（看整體）與走動（第一人稱）。只負責「看」，擺放在 2D 做。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { S, P, L, lib, isRug, isRound, isWall, isModel, isGlb, isCloth, isThrow, getImg, radii } from './state.js?v=0.16.0';
import { loadGlb, instanceGlb, driveOf } from './glbmodel.js?v=0.16.0';
import { clothOf, throwOf, throwUnder } from './cloth.js?v=0.16.0';
import { roundedBoxGeometry } from './rounded.js?v=0.16.0';
import { resolveFace, faceDims } from './faces.js?v=0.16.0';
import { createForsa, fullPose } from './forsa.js?v=0.16.0';
import { buildRoom, wallEdges, isInterior, boxGeom, winDepth, beamGeom, skirtSegs, doorGeom, supportOf } from './geom.js?v=0.16.0';
import { V, pointInPoly, segDist, clamp } from './util.js?v=0.16.0';

const M = 0.001; // mm → m
const BODY_R = 180; // 走動時身體半徑（mm）

// 平面多邊形 → 網格；map 把 (u,v) 轉成 3D，want 指定法線方向
function planar(contour, map, want, uvScale = [M, M], holes = []) {
  const pts = contour.map(([u, v]) => new THREE.Vector2(u, v));
  const hs = holes.map(h => h.map(([u, v]) => new THREE.Vector2(u, v)));
  const tris = THREE.ShapeUtils.triangulateShape(pts, hs);
  const pos = [], uv = [];
  for (const q of [...pts, ...hs.flat()]) { pos.push(...map(q.x, q.y)); uv.push(q.x * uvScale[0], q.y * uvScale[1]); }
  const idx = [];
  for (const t of tris) idx.push(t[0], t[1], t[2]);
  if (idx.length >= 3) {
    const g = i => new THREE.Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    const a = g(idx[0]), b = g(idx[1]), c = g(idx[2]);
    const n = b.clone().sub(a).cross(c.clone().sub(a));
    if (n.dot(want) < 0) for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function dedupe(c) {
  return c.filter((q, i) => { const p = c[(i - 1 + c.length) % c.length]; return Math.abs(q[0] - p[0]) > 0.5 || Math.abs(q[1] - p[1]) > 0.5; });
}

// 反光玻璃：鏡面反射＋透明度（室外越暗越像鏡子）
const MirrorShader = {
  ...Reflector.ReflectorShader,
  uniforms: { ...Reflector.ReflectorShader.uniforms, opacity: { value: 0.2 } },
  fragmentShader: `
    uniform vec3 color;
    uniform float opacity;
    uniform sampler2D tDiffuse;
    varying vec4 vUv;
    #include <logdepthbuf_pars_fragment>
    void main() {
      #include <logdepthbuf_fragment>
      vec4 base = texture2DProj(tDiffuse, vUv);
      gl_FragColor = vec4(base.rgb * color, opacity);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};
const BG_DAY = new THREE.Color('#dde3e4'), BG_NIGHT = new THREE.Color('#05070b');
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export class View3D {
  constructor(el, ui) {
    this.el = el; this.ui = ui;
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true }));
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.domElement.style.touchAction = 'none';
    el.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    // 淡淡的環境反射，讓鍍鉻、亮面烤漆（例如檯燈）看得出金屬感
    this.scene.environment = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.3;
    this.lamps = new Map(); // 物件 id → { lamp, outer }
    this.glbs = new Map(); // 物件 id → 匯入模型的實體（glbmodel.instanceGlb）
    this.gen = 0; // 每次重建 +1：模型是非同步載入的，載好時場景若已重建就丟掉
    this.scene.background = BG_DAY.clone();
    this.night = false;   // 夜間模式：室外全暗，只剩開著的燈
    this.mirrors = [];    // 反光玻璃（Reflector）
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.03, 200);
    this.camera.rotation.order = 'YXZ';
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.49;

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x8f7f6a, 1.2);
    this.amb = new THREE.AmbientLight(0xffffff, 0.25);
    this.scene.add(this.hemi, this.amb);
    this.sunState = null; // 日照模式：{ d:{x,y} 朝太陽的水平方向, alt 仰角（度） }
    this.casters = [];    // 日照模式時要擋光的牆與天花板
    this.doorObjs = [];   // 可開關的門片 { id, pivot, g, cur, target, base }
    this.doorOpen = new Map(); // 門 id → 是否開著（重建場景時保留）
    const sun = (this.sun = new THREE.DirectionalLight(0xfff3e2, 1.5));
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun, sun.target);

    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.disposables = [];
    this.texCache = new Map();
    this.mode = 'orbit';
    this.keys = new Set();
    this.yaw = 0; this.pitch = 0; this.px = 0; this.pz = 0;
    this.eye = (S.settings.stature - 110) * M;
    this.joy = { x: 0, y: 0 };
    this.dirty = true; this.active = false; this.framed = false;
    this.clock = new THREE.Clock();
    new ResizeObserver(() => this.resize()).observe(el);
    this.bindWalk();
  }

  show(on) {
    this.active = on;
    if (!on) { if (document.pointerLockElement) document.exitPointerLock(); return; }
    this.resize();
    if (this.dirty) this.rebuild();
    this.clock.getDelta();
    requestAnimationFrame(this.loop);
  }
  markDirty() { this.dirty = true; if (this.active) this.rebuild(); }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  loop = () => {
    if (!this.active) return;
    requestAnimationFrame(this.loop);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.update(dt);
    this.renderer.render(this.scene, this.camera);
  };

  // ---------- 材質 ----------
  baseTex(id, img) {
    let t = this.texCache.get(id);
    if (t && t.image === img) return t;
    t = new THREE.Texture(img);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    t.needsUpdate = true;
    this.texCache.set(id, t);
    return t;
  }
  tiled(id, img, rx, ry) {
    const t = this.baseTex(id, img).clone();
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry);
    t.needsUpdate = true;
    this.disposables.push(t);
    return t;
  }
  // 某一面的材質（key：top/bottom/front/back/left/right/side，見 faces.js）
  mat(li, key) {
    const fc = resolveFace(li, key);
    const img = fc.tex ? getImg(fc.tex) : null;
    let map = null;
    if (img) {
      const [fw, fh] = faceDims(li, key);
      if (fc.kind === 'tile') map = this.tiled(fc.tex, img, fw / fc.tileW, fh / fc.tileH);
      else if (fc.kind === 'photo' && !fc.flip) map = this.baseTex(fc.tex, img);
      else {
        map = this.baseTex(fc.tex, img).clone();
        this.disposables.push(map);
        if (fc.kind === 'extend') {
          // 延伸正面照片：只取照片最外圈的一條像素，拉滿這條邊
          const e = 0.004, ex = fc.edge === 'left' || fc.edge === 'right';
          map.repeat.set(ex ? e : 1, ex ? 1 : e);
          map.offset.set(fc.edge === 'right' ? 1 - e : 0, fc.edge === 'top' ? 1 - e : 0);
        }
      }
      if (fc.flip) { map.wrapS = THREE.RepeatWrapping; map.repeat.x *= -1; map.offset.x = 1 - map.offset.x; }
      map.needsUpdate = true;
    }
    const color = fc.kind === 'color' ? fc.color : li.color || '#cbbfae';
    const m = new THREE.MeshStandardMaterial({ color: map ? 0xffffff : new THREE.Color(color), map, roughness: isRug(li) ? 0.95 : 0.72 });
    this.disposables.push(m);
    return m;
  }
  // BoxGeometry 的六組材質順序：+x 右、-x 左、+y 頂、-y 底、+z 前、-z 後
  boxMats(li) { return ['right', 'left', 'top', 'bottom', 'front', 'back'].map(k => this.mat(li, k)); }

  // ---------- 建立場景 ----------
  clear() {
    for (const { lamp } of this.lamps.values()) lamp.dispose();
    for (const m of this.mirrors) m.dispose();
    this.mirrors = [];
    this.lamps.clear();
    for (const g of this.glbs.values()) g.dispose();
    this.glbs.clear();
    this.gen++;
    for (const o of [...this.group.children]) {
      o.traverse(c => { if (c.geometry) c.geometry.dispose(); });
      this.group.remove(o);
    }
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  rebuild() {
    this.clear();
    this.doorObjs = [];
    this.dirty = false;
    const p = P();
    if (!p) return;
    const lay = L(p);
    const room = p.room;
    const poly = buildRoom(room).poly;
    const walls = wallEdges(poly);
    const H = room.height;
    const xs = poly.map(q => q.x), ys = poly.map(q => q.y);
    const b = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    b.cx = ((b.x0 + b.x1) / 2) * M; b.cz = ((b.y0 + b.y1) / 2) * M;
    b.sx = (b.x1 - b.x0) * M; b.sz = (b.y1 - b.y0) * M;
    this.bounds = b;
    const contour = poly.map(q => [q.x, q.y]);

    // 地板
    const fImg = room.floorTex ? getImg(room.floorTex) : null;
    let fMap = null;
    if (fImg) { fMap = this.tiled(room.floorTex, fImg, 1, 1); }
    const ft = room.floorTile || 300;
    const floorMat = new THREE.MeshStandardMaterial({ color: fMap ? 0xffffff : new THREE.Color(room.floorColor), map: fMap, roughness: 0.8 });
    this.disposables.push(floorMat);
    const floor = new THREE.Mesh(planar(contour, (u, v) => [u * M, 0, v * M], new THREE.Vector3(0, 1, 0), [1 / ft, 1 / ft]), floorMat);
    floor.receiveShadow = true;
    this.group.add(floor);

    // 天花板（只朝下，從上方環繞時自動看穿）
    const ceilMat = new THREE.MeshStandardMaterial({ color: '#f7f5f1', roughness: 0.95 });
    this.disposables.push(ceilMat);
    const ceil = new THREE.Mesh(planar(contour, (u, v) => [u * M, H * M, v * M], new THREE.Vector3(0, -1, 0)), ceilMat);
    this.group.add(ceil);
    this.casters = [ceil];

    // 牆：單面朝內的平面，從外面看會自動透明（像娃娃屋）
    const wallMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(room.wallColor), roughness: 0.92 });
    const capMat = new THREE.MeshStandardMaterial({ color: '#4a443e', roughness: 0.8 });
    const frameMat = new THREE.MeshStandardMaterial({ color: '#8b7b6b', roughness: 0.7 });
    const winMat = new THREE.MeshStandardMaterial({ color: '#f3f1ec', roughness: 0.6 });
    const glassMat = new THREE.MeshStandardMaterial({ color: '#cfe3ec', transparent: true, opacity: 0.22, roughness: 0.1, side: THREE.DoubleSide, depthWrite: false });
    const frostMat = new THREE.MeshStandardMaterial({ color: '#f2f4f2', transparent: true, opacity: 0.82, roughness: 0.9, side: THREE.DoubleSide });
    const backMat = new THREE.MeshStandardMaterial({ color: '#7f776d', roughness: 1 });
    this.disposables.push(wallMat, capMat, frameMat, winMat, glassMat, frostMat, backMat);
    walls.forEach((w, i) => {
      const doors = (room.doors || []).filter(d => d.wall === i).sort((a, c) => a.off - c.off);
      const c = [[0, 0]];
      for (const d of doors) {
        const s = clamp(d.off, 0, w.len), e = clamp(d.off + d.w, 0, w.len), dh = Math.min(d.h, H - 20);
        c.push([s, 0], [s, dh], [e, dh], [e, 0]);
      }
      c.push([w.len, 0], [w.len, H], [0, H]);
      const map = (u, v) => [(w.a.x + w.u.x * u) * M, v * M, (w.a.y + w.u.y * u) * M];
      // 窗戶＝牆上的洞（夾在牆內，不碰到牆邊）
      const wins = (room.windows || []).filter(x => x.wall === i).map(x => {
        const u0 = clamp(x.off, 5, w.len - 5), u1 = clamp(x.off + x.w, 5, w.len - 5);
        const v0 = clamp(x.sill, 5, H - 5), v1 = clamp(x.sill + x.h, 5, H - 5);
        return { u0, u1, v0, v1, dp: winDepth(room, x), frosted: x.glass === 'frosted', mirror: x.glass === 'mirror' };
      }).filter(x => x.u1 - x.u0 > 10 && x.v1 - x.v0 > 10);
      const holes = wins.map(x => [[x.u0, x.v0], [x.u1, x.v0], [x.u1, x.v1], [x.u0, x.v1]]);
      const mesh = new THREE.Mesh(planar(dedupe(c), map, new THREE.Vector3(w.n.x, 0, w.n.y), [M, M], holes), wallMat);
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.casters.push(mesh);
      // 牆頂壓條：讓俯視時看得出牆的輪廓
      const cap = new THREE.Mesh(new THREE.BoxGeometry(w.len * M + 0.1, 0.03, 0.1), capMat);
      const mid = V.add(w.mid, V.scale(w.n, -50));
      cap.position.set(mid.x * M, H * M + 0.015, mid.y * M);
      cap.rotation.y = -Math.atan2(w.u.y, w.u.x);
      this.group.add(cap);
      // 窗框與玻璃
      for (const x of wins) {
        const add = (u, len, hgt, v) => {
          const fr = new THREE.Mesh(new THREE.BoxGeometry(len * M, hgt * M, 0.12), winMat);
          const pt = V.add(V.add(w.a, V.scale(w.u, u)), V.scale(w.n, x.dp - 40)); // 開在量體上時，窗框在量體正面
          fr.position.set(pt.x * M, v * M, pt.y * M);
          fr.rotation.y = -Math.atan2(w.u.y, w.u.x);
          this.group.add(fr);
        };
        const ww = x.u1 - x.u0, hh = x.v1 - x.v0;
        add(x.u0 - 15, 30, hh + 60, (x.v0 + x.v1) / 2);
        add(x.u1 + 15, 30, hh + 60, (x.v0 + x.v1) / 2);
        add((x.u0 + x.u1) / 2, ww, 30, x.v1 + 15);
        add((x.u0 + x.u1) / 2, ww + 80, 40, x.v0 - 20);
        add((x.u0 + x.u1) / 2, 30, hh, (x.v0 + x.v1) / 2); // 中間窗框
        const glass = new THREE.Mesh(new THREE.PlaneGeometry(ww * M, hh * M), x.frosted ? frostMat : glassMat);
        if (x.frosted) this.casters.push(glass); // 霧面玻璃：擋掉直射光（光會擴散，不會有清楚光斑）
        const gp = V.add(V.add(w.a, V.scale(w.u, (x.u0 + x.u1) / 2)), V.scale(w.n, x.dp - 40));
        glass.position.set(gp.x * M, ((x.v0 + x.v1) / 2) * M, gp.y * M);
        glass.rotation.y = -Math.atan2(w.u.y, w.u.x);
        this.group.add(glass);
        if (x.mirror) {
          // 反光玻璃：貼在玻璃室內側的鏡面，只朝房內
          const tw = 1024, th = clamp(Math.round((tw * hh) / ww), 128, 2048);
          const refl = new Reflector(new THREE.PlaneGeometry(ww * M, hh * M), { textureWidth: tw, textureHeight: th, clipBias: 0.003, color: 0xdfe6ea, shader: MirrorShader });
          refl.material.transparent = true;
          refl.material.depthWrite = false;
          const rp = V.add(gp, V.scale(w.n, 3));
          refl.position.set(rp.x * M, ((x.v0 + x.v1) / 2) * M, rp.y * M);
          refl.rotation.y = Math.atan2(w.n.x, w.n.y);
          this.group.add(refl);
          this.mirrors.push(refl);
        }
      }
      // 內牆：開口後面是走道或其他房間，放一面暗牆（看起來像走道，日照時也擋光）
      if (isInterior(room, i)) {
        const ops = [...doors.map(d => ({ u0: d.off, u1: d.off + d.w, v0: 0, v1: Math.min(d.h, H) })), ...wins];
        for (const o of ops) {
          const back = new THREE.Mesh(new THREE.PlaneGeometry((o.u1 - o.u0 + 800) * M, (o.v1 - o.v0 + 400) * M), backMat);
          const pt = V.add(V.add(w.a, V.scale(w.u, (o.u0 + o.u1) / 2)), V.scale(w.n, -900));
          back.position.set(pt.x * M, ((o.v0 + o.v1) / 2) * M, pt.y * M);
          back.rotation.y = Math.atan2(w.n.x, w.n.y); // 正面朝向房內：從外面環繞時看不到它，但仍會擋光
          this.group.add(back);
          this.casters.push(back);
        }
      }
      // 門框（在門洞內側，固定不動）
      for (const d of doors) {
        const dh = Math.min(d.h, H - 20), fw = Math.max(doorGeom(d, walls).fw, 8);
        const fm = d.frameColor ? new THREE.MeshStandardMaterial({ color: new THREE.Color(d.frameColor), roughness: 0.7 }) : frameMat;
        if (fm !== frameMat) this.disposables.push(fm);
        const add = (u, len, hgt, y) => {
          const fr = new THREE.Mesh(new THREE.BoxGeometry(len * M, hgt * M, 0.11), fm);
          const pt = V.add(V.add(w.a, V.scale(w.u, u)), V.scale(w.n, -45));
          fr.position.set(pt.x * M, y * M, pt.y * M);
          fr.rotation.y = -Math.atan2(w.u.y, w.u.x);
          fr.castShadow = true;
          this.group.add(fr);
        };
        add(d.off + fw / 2, fw, dh, dh / 2);
        add(d.off + d.w - fw / 2, fw, dh, dh / 2);
        add(d.off + d.w / 2, d.w, fw, dh - fw / 2);
        this.makeDoorLeaf(d, walls, H);
      }
    });

    // 牆面量體（例如舊冷氣窗台）
    (room.boxes || []).forEach(bx => {
      const g = boxGeom(bx, walls, H);
      if (!g || g.z1 - g.z0 < 5 || bx.w < 5 || bx.depth < 5) return;
      const { W, t0, t1, z0, z1, depth } = g;
      const P3 = (t, d, z) => { const q = V.add(V.add(W.a, V.scale(W.u, t)), V.scale(W.n, d)); return [q.x * M, z * M, q.y * M]; };
      const face = (contour, map, normal, holes = []) => {
        const m = new THREE.Mesh(planar(contour, map, normal, [M, M], holes), wallMat);
        m.receiveShadow = true;
        this.group.add(m);
        this.casters.push(m);
      };
      const nIn = new THREE.Vector3(W.n.x, 0, W.n.y), uV = new THREE.Vector3(W.u.x, 0, W.u.y);
      const hosted = (room.windows || []).filter(x => x.host === bx.id).map(x => {
        const u0 = clamp(x.off, t0 + 5, t1 - 5), u1 = clamp(x.off + x.w, t0 + 5, t1 - 5), v0 = clamp(x.sill, z0 + 5, z1 - 5), v1 = clamp(x.sill + x.h, z0 + 5, z1 - 5);
        return [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
      }).filter(h => h[1][0] - h[0][0] > 10 && h[2][1] - h[1][1] > 10);
      face([[t0, z0], [t1, z0], [t1, z1], [t0, z1]], (u, v) => P3(u, depth, v), nIn, hosted); // 正面
      face([[t0, 0], [t1, 0], [t1, depth], [t0, depth]], (u, v) => P3(u, v, z0), new THREE.Vector3(0, -1, 0)); // 底面
      if (z1 < H - 1) face([[t0, 0], [t1, 0], [t1, depth], [t0, depth]], (u, v) => P3(u, v, z1), new THREE.Vector3(0, 1, 0)); // 頂面
      face([[0, z0], [depth, z0], [depth, z1], [0, z1]], (u, v) => P3(t0, u, v), uV.clone().negate()); // 左右側面
      face([[0, z0], [depth, z0], [depth, z1], [0, z1]], (u, v) => P3(t1, u, v), uV);
    });

    // 樑：從天花板往下凸的長方體
    (room.beams || []).forEach(bm => {
      const g = beamGeom(bm, walls);
      if (!g || bm.drop < 5 || bm.w < 5) return;
      const len = g.t1 - g.t0;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(len * M, bm.drop * M, bm.w * M), wallMat);
      const c = V.add(V.add(g.W.a, V.scale(g.W.u, (g.t0 + g.t1) / 2)), V.scale(g.W.n, bm.dist + bm.w / 2));
      mesh.position.set(c.x * M, (H - bm.drop / 2) * M, c.y * M);
      mesh.rotation.y = -Math.atan2(g.W.u.y, g.W.u.x);
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.casters.push(mesh);
    });
    // 踢腳線
    const sk = room.skirting;
    if (sk?.on && sk.h > 0) {
      const skMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(sk.color), roughness: 0.6 });
      this.disposables.push(skMat);
      walls.forEach((W, i) => skirtSegs(room, i, W).forEach(([t0, t1]) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry((t1 - t0) * M, sk.h * M, Math.max(sk.t, 3) * M), skMat);
        const c = V.add(V.add(W.a, V.scale(W.u, (t0 + t1) / 2)), V.scale(W.n, Math.max(sk.t, 3) / 2));
        m.position.set(c.x * M, (sk.h / 2) * M, c.y * M);
        m.rotation.y = -Math.atan2(W.u.y, W.u.x);
        m.receiveShadow = true;
        this.group.add(m);
      }));
    }

    // 物件（先記下門片，貼在門上的物件要掛到門片底下）
    const leafOf = new Map(this.doorObjs.map(o => [o.id, o]));
    let rugN = 0;
    this.col = { poly, walls, items: [], door: null };
    const d0 = (room.doors || [])[0];
    if (d0 && walls[d0.wall]) {
      const w = walls[d0.wall];
      const pt = V.add(V.add(w.a, V.scale(w.u, d0.off + d0.w / 2)), V.scale(w.n, BODY_R + 350));
      this.col.door = { x: pt.x * M, z: pt.y * M, nx: w.n.x, nz: w.n.y };
    }
    // 被桌巾蓋住的傢俱：3D 稍微縮小一點、不畫外框線（布的格點約 4–6 cm，桌緣的直角會從格點之間戳出來）
    const covered = new Map();
    for (const it of lay.items) {
      const li = lib(it.libId);
      if (!isThrow(li)) continue;
      const ins = clamp((Math.max(li.w, li.d) / 26) * 0.4, 8, 25);
      for (const id of throwUnder(it, li, lay.items, lib, walls)) covered.set(id, Math.max(covered.get(id) || 0, ins));
    }
    for (const it of lay.items) {
      const li = lib(it.libId);
      if (!li) continue;
      if (isWall(li)) {
        if (isGlb(li)) { this.makeGlb(it, li, lay, walls); continue; }
        if (isCloth(li)) { const m = this.makeCloth(it, li, walls, lay); if (m) this.group.add(m); continue; }
        if (it.host && leafOf.has(it.host)) { this.makeDoorArt(it, li, leafOf.get(it.host)); continue; }
        const m = this.makeArt(it, li, walls); if (m) this.group.add(m); continue;
      }
      if (isThrow(li)) { this.group.add(this.makeThrow(it, li, lay, walls)); continue; }
      if (isModel(li)) { this.makeModel(it, li, lay); if (!supportOf(lay, it, lib)) this.col.items.push({ it, li }); continue; }
      if (isGlb(li)) { this.makeGlb(it, li, lay); if (!supportOf(lay, it, lib) && li.h > 250) this.col.items.push({ it, li }); continue; }
      const rug = isRug(li);
      const mesh = this.makeItem(it, li, rug ? rugN++ : 0, covered.get(it.id) || 0);
      this.group.add(mesh);
      if (!rug && li.h > 250) this.col.items.push({ it, li });
    }

    // 陰影範圍
    const s = Math.max(b.sx, b.sz) / 2 + 1;
    const sc = this.sun.shadow.camera;
    sc.left = -s; sc.right = s; sc.top = s; sc.bottom = -s; sc.near = 0.1; sc.far = 30;
    sc.updateProjectionMatrix();
    this.sun.position.set(b.cx + 2.5, 8, b.cz + 1.5);
    this.sun.target.position.set(b.cx, 0, b.cz);

    this.roomH = H * M;
    this.applySun();
    if (!this.framed) { this.frame(); this.framed = true; }
    if (this.mode === 'walk' && !this.free(this.px, this.pz)) this.placeWalker();
  }

  setSun(s) { this.sunState = s; this.applySun(); }
  setNight(on) { this.night = !!on; this.applySun(); }
  // 室外亮度 0（全暗）～1（白天）：夜間模式＝0；日照模式依太陽仰角（傍晚漸暗）
  outside() {
    if (this.night) return 0;
    if (this.sunState) return smooth(-6, 25, this.sunState.alt);
    return 1;
  }

  // 日照模式：牆與天花板擋光，平行光依太陽方位照進窗戶；一般模式：柔和的頂光
  applySun() {
    const b = this.bounds;
    if (!b) return;
    const s = this.sunState, sc = this.sun.shadow.camera, o = this.outside();
    for (const m of this.casters) m.castShadow = !!s;
    this.scene.environmentIntensity = lerp(0.02, 0.3, o);
    this.scene.background.copy(BG_NIGHT).lerp(BG_DAY, o);
    // 反光玻璃：室外越暗越像鏡子（白天約兩成反光，看得到外面也映出房間）
    const mo = lerp(0.9, 0.16, o);
    for (const m of this.mirrors) m.material.uniforms.opacity.value = mo;
    if (s) {
      const up = s.alt > 0;
      const a = (Math.max(s.alt, 1) * Math.PI) / 180;
      const dir = new THREE.Vector3(s.d.x * Math.cos(a), Math.sin(a), s.d.y * Math.cos(a));
      this.sun.position.set(b.cx, 0, b.cz).addScaledVector(dir, 20);
      this.sun.intensity = up ? 3.2 : 0;
      this.sun.color.set(s.alt < 12 ? 0xffc98a : 0xfff1dc); // 低角度的陽光偏暖
      this.hemi.intensity = lerp(0.015, 0.55, o);
      this.amb.intensity = lerp(0.008, 0.12, o);
      const r = Math.max(b.sx, b.sz) / 2 + (this.roomH || 2.6) + 1.5;
      Object.assign(sc, { left: -r, right: r, top: r, bottom: -r, near: 0.5, far: 45 });
    } else {
      this.sun.position.set(b.cx + 2.5, 8, b.cz + 1.5);
      this.sun.intensity = 1.5 * o;
      this.sun.color.set(0xfff3e2);
      this.hemi.intensity = lerp(0.015, 1.2, o);
      this.amb.intensity = lerp(0.008, 0.25, o);
      const r = Math.max(b.sx, b.sz) / 2 + 1;
      Object.assign(sc, { left: -r, right: r, top: r, bottom: -r, near: 0.1, far: 30 });
    }
    sc.updateProjectionMatrix();
    this.sun.target.position.set(b.cx, 0, b.cz);
  }

  makeItem(it, li, rugIdx, inset = 0) {
    const ins = Math.min(inset, li.w / 4, li.d / 4, li.h / 4) * M;
    const w = li.w * M - 2 * ins, d = li.d * M - 2 * ins, h = Math.max(li.h, 3) * M - ins;
    const rug = isRug(li);
    let geo, mats;
    if (isRound(li)) {
      geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 56);
      mats = [this.mat(li, 'side'), this.mat(li, 'top'), this.mat(li, 'bottom')];
    } else {
      const rd = radii(li);
      geo = rd.R > 0 || rd.r > 0 ? roundedBoxGeometry(w, h, d, rd.R * M, rd.r * M, rd.both) : new THREE.BoxGeometry(w, h, d);
      mats = this.boxMats(li);
    }
    const mesh = new THREE.Mesh(geo, mats);
    if (isRound(li)) mesh.scale.set(w, h, d);
    mesh.position.set(it.x * M, h / 2 + (rug ? rugIdx * 0.0006 : 0), it.y * M);
    mesh.rotation.y = (-it.rot * Math.PI) / 180;
    mesh.castShadow = !rug;
    mesh.receiveShadow = true;
    if (!rug && !ins) {
      const lm = new THREE.LineBasicMaterial({ color: 0x3b3631, transparent: true, opacity: 0.35 });
      this.disposables.push(lm);
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), lm));
    }
    return mesh;
  }

  // 牆面物件：正面朝房內，厚度往房內凸出
  // 門片：繞著門框內緣的轉軸轉；兩面可貼皮
  makeDoorLeaf(d, walls, H) {
    const g = doorGeom(d, walls);
    if (!g) return;
    const ft = d.ft || 40, lw = g.leafW, lh = Math.min(g.leafH, H - 20);
    const edge = new THREE.MeshStandardMaterial({ color: new THREE.Color(d.leafColor || '#d8d0c4'), roughness: 0.6 });
    const img = d.tex ? getImg(d.tex) : null;
    // 貼皮以房內看到的為準；門外側那一面是水平反轉的
    const inner = img ? new THREE.MeshStandardMaterial({ map: this.baseTex(d.tex, img), roughness: 0.6 }) : edge;
    // 門外側：mirror＝房內照片左右反轉（預設）、same＝不反轉、photo＝另外上傳的照片
    const mode = d.skinOut || 'mirror';
    let outer = edge;
    if (inner !== edge) this.disposables.push(inner);
    if (mode === 'photo') {
      const imgOut = d.texOut ? getImg(d.texOut) : null;
      if (imgOut) { outer = new THREE.MeshStandardMaterial({ map: this.baseTex(d.texOut, imgOut), roughness: 0.6 }); this.disposables.push(outer); }
    } else if (img && mode === 'same') {
      outer = inner;
    } else if (img) {
      const flip = this.baseTex(d.tex, img).clone();
      flip.wrapS = THREE.RepeatWrapping; flip.repeat.x = -1; flip.offset.x = 1; flip.needsUpdate = true;
      outer = new THREE.MeshStandardMaterial({ map: flip, roughness: 0.6 });
      this.disposables.push(flip, outer);
    }
    this.disposables.push(edge);
    // 轉軸座標系：local x＝從轉軸往關門方向；房內那一面是 local z 的 side 方向（box 的第 4 面＝+z、第 5 面＝-z）
    const side = Math.sign(V.dot({ x: -g.close.y, y: g.close.x }, g.W.n)) || 1;
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(lw * M, lh * M, ft * M), [edge, edge, edge, edge, side > 0 ? inner : outer, side > 0 ? outer : inner]);
    leaf.position.set((lw / 2) * M, (lh / 2) * M, -side * (ft / 2 + 10) * M);
    leaf.castShadow = true; leaf.receiveShadow = true;
    leaf.userData.doorId = d.id;
    const pivot = new THREE.Group();
    pivot.position.set(g.hinge.x * M, 0, g.hinge.y * M);
    pivot.add(leaf);
    this.group.add(pivot);
    const base = g.angle > 0.5 ? g.angle : 90;
    const isOpen = this.doorOpen.has(d.id) ? this.doorOpen.get(d.id) : g.angle > 0.5;
    const o = { id: d.id, pivot, g, side, ft, base, target: isOpen ? base : 0, cur: isOpen ? base : 0 };
    this.setLeaf(o);
    this.doorObjs.push(o);
  }
  setLeaf(o) {
    const th = (o.cur * Math.PI) / 180, g = o.g;
    const dx = g.close.x * Math.cos(th) + g.open.x * Math.sin(th), dy = g.close.y * Math.cos(th) + g.open.y * Math.sin(th);
    o.pivot.rotation.y = -Math.atan2(dy, dx);
  }
  // 貼在門片上的物件：掛在門片的轉軸底下，開門時一起轉
  makeDoorArt(it, li, o) {
    const dd = Math.max(li.d, 2);
    const mats = this.boxMats(li); // 牆面物件：+z＝正面（朝房內），-z＝貼牆的背面
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(li.w * M, li.h * M, dd * M), mats);
    const t = P().room.doors.find(x => x.id === it.host).off + it.off;
    const out = it.face === 'out';
    const z = out ? -o.side * (o.ft + 10 + dd / 2 + 1) : -o.side * (10 - dd / 2 - 1);
    mesh.position.set(Math.abs(t - o.g.hingeT) * M, it.elev * M, z * M);
    const faceDir = out ? -o.side : o.side; // 正面朝外
    mesh.rotation.y = (faceDir < 0 ? Math.PI : 0) + (it.showBack ? Math.PI : 0); // showBack：雙面畫框翻過來掛
    mesh.castShadow = true;
    mesh.userData.doorId = it.host;
    o.pivot.add(mesh);
  }
  // 點門：開 ⇄ 關
  toggleDoor(id) {
    const o = this.doorObjs.find(x => x.id === id);
    if (!o) return;
    o.target = o.target > 0.5 ? 0 : o.base;
    this.doorOpen.set(id, o.target > 0.5);
  }
  // 點一下：門＝開關，特製模型（檯燈）＝選取以調整姿勢
  pickDoor(clientX, clientY) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = document.pointerLockElement ? new THREE.Vector2(0, 0)
      : new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const targets = [...this.doorObjs.map(o => o.pivot), ...[...this.lamps.values()].map(l => l.outer), ...[...this.glbs.values()].map(g => g.outer)];
    const hit = ray.intersectObjects(targets, true)[0];
    if (!hit) return false;
    let o = hit.object;
    while (o && !o.userData.doorId && !o.userData.itemId) o = o.parent;
    if (o?.userData.doorId) { this.toggleDoor(o.userData.doorId); return true; }
    if (o?.userData.itemId) { this.ui.onPickItem?.(o.userData.itemId); return true; }
    return false;
  }

  // 特製模型：檯燈（模型以公分建，外層縮成公尺；坐在底下傢俱的頂面）
  makeModel(it, li, lay) {
    const lamp = createForsa({ palette: li.palette || 'mine' });
    const outer = new THREE.Group();
    outer.scale.setScalar(0.01);
    const sup = supportOf(lay, it, lib);
    outer.position.set(it.x * M, (sup ? sup.h : 0) * M, it.y * M);
    outer.rotation.y = (-it.rot * Math.PI) / 180;
    outer.userData.itemId = it.id;
    outer.add(lamp.root);
    lamp.setPose(fullPose(it.pose));
    lamp.setLight(it.light !== false);
    this.group.add(outer);
    // 反彈光：光打在桌面／地板後再散到房間（夜間才看得出燈照亮了周圍）
    const bounce = new THREE.PointLight(0xffd8a8, 0, 4, 2);
    this.group.add(bounce);
    const l = { lamp, outer, bounce, floor: (sup ? sup.h : 0) * M };
    this.lamps.set(it.id, l);
    this.placeBounce(l, it);
  }
  placeBounce(l, it) {
    const on = it.light !== false;
    l.bounce.intensity = on ? 0.12 : 0;
    if (!on) return;
    l.outer.updateMatrixWorld(true);
    const p = l.lamp.spot.getWorldPosition(new THREE.Vector3());
    const d = l.lamp.spot.target.getWorldPosition(new THREE.Vector3()).sub(p).normalize();
    // 沿燈罩方向找到落點（桌面或地板），找不到就取 1.2 m 外
    let t = d.y < -0.05 ? (l.floor - p.y) / d.y : 1.2;
    t = clamp(t, 0.05, 1.2);
    l.bounce.position.copy(p).addScaledVector(d, t).add(new THREE.Vector3(0, 0.12, 0));
  }
  // 匯入的 3D 模型：非同步載入，載好才放進場景；坐在底下傢俱的頂面，或背面貼牆掛著（傳 walls）
  makeGlb(it, li, lay, walls = null) {
    const gen = this.gen, W = walls?.[it.wall], sup = W ? null : supportOf(lay, it, lib);
    if (walls && !W) return;
    loadGlb(li.glb).then(src => {
      if (!src || gen !== this.gen) return;
      const g = instanceGlb(src, li);
      if (W) {
        const c = V.add(V.add(W.a, V.scale(W.u, it.off)), V.scale(W.n, li.d / 2 + 1));
        g.outer.position.set(c.x * M, (it.elev - li.h / 2) * M, c.y * M); // 模型原點＝外框底部中心
        g.outer.rotation.y = Math.atan2(W.n.x, W.n.y); // 模型的正面（+z）朝房內
      } else {
        g.outer.position.set(it.x * M, (sup ? sup.h : 0) * M, it.y * M);
        g.outer.rotation.y = (-it.rot * Math.PI) / 180;
      }
      g.outer.userData.itemId = it.id;
      this.group.add(g.outer);
      this.glbs.set(it.id, g);
      if (g.lamp) {
        g.floor = (sup ? sup.h : 0) * M;
        this.group.add(g.bounce = new THREE.PointLight(0xffd8a8, 0, 4, 2));
      }
      this.applyGlb(it, g);
    }).catch(e => console.warn('模型載入失敗', e));
  }
  applyGlb(it, g) {
    const drive = driveOf(g.meta);
    const vals = { ...(it.motion || {}) };
    if (drive && it.play) vals[drive.id] = (vals[drive.id] ?? drive.default ?? drive.min) + g.phase;
    g.set(vals);
    g.isolate(it.part || '');
    if (g.lamp) { g.setLight(it.light !== false); this.placeBounce(g, it); }
  }
  // 面板調滑桿時即時更新，不重建整個場景
  updateGlb(it) {
    const g = this.glbs.get(it.id);
    if (!g) return;
    if (!it.play) g.phase = 0;
    if (!isWall(lib(it.libId))) g.outer.rotation.y = (-it.rot * Math.PI) / 180;
    this.applyGlb(it, g);
  }
  // 播放中的模型：主驅動照原本的速度往前走（不存檔，只是看）
  tickGlbs(dt) {
    const lay = L();
    if (!lay || !this.glbs.size) return;
    for (const [id, g] of this.glbs) {
      const it = lay.items.find(x => x.id === id), drive = driveOf(g.meta);
      if (!it?.play || !drive) continue;
      const span = drive.max - drive.min;
      g.phase = (g.phase + (span / drive.seconds) * dt * (it.speed || 1)) % (drive.periodic ? span : Infinity);
      if (!drive.periodic && (it.motion?.[drive.id] ?? drive.min) + g.phase > drive.max) g.phase = 0; // 不循環的：到底了從頭再來
      this.applyGlb(it, g);
    }
  }

  // 調姿勢時即時更新，不重建整個場景
  updateModel(it) {
    const l = this.lamps.get(it.id);
    if (!l) return;
    l.lamp.setPose(fullPose(it.pose));
    l.lamp.setLight(it.light !== false);
    l.outer.rotation.y = (-it.rot * Math.PI) / 180;
    this.placeBounce(l, it);
  }

  makeArt(it, li, walls) {
    const W = walls[it.wall];
    if (!W) return null;
    const w = li.w * M, h = li.h * M, d = Math.max(li.d, 2) * M;
    const mats = this.boxMats(li); // 牆面物件：+z＝正面（朝房內），-z＝貼牆的背面
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mats);
    const right = { x: W.n.y, y: -W.n.x }; // 站在房內面對牆時的右手方向＝物件的 +x
    const c = V.add(V.add(W.a, V.scale(W.u, it.off)), V.scale(W.n, (d / M) / 2 + 1));
    mesh.position.set(c.x * M, it.elev * M, c.y * M);
    mesh.rotation.y = Math.atan2(-right.y, right.x) + (it.showBack ? Math.PI : 0); // showBack：背面朝房內
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  // 垂墜的布：模擬出來的網格；朝房內那一面用正面（或翻面時的背面），貼牆那一面用另一面
  makeCloth(it, li, walls, lay) {
    const W = walls[it.wall];
    if (!W) return null;
    const grp = this.clothMesh(clothOf(it, li, W, lay.items, lib), li, it.showBack);
    const right = { x: W.n.y, y: -W.n.x };
    const c = V.add(W.a, V.scale(W.u, it.off));
    grp.position.set(c.x * M, it.elev * M, c.y * M);
    grp.rotation.y = Math.atan2(-right.y, right.x);
    return grp;
  }
  // 桌巾、床罩：以平面圖上的中心、地板為原點，跟著物件旋轉
  makeThrow(it, li, lay, walls) {
    const grp = this.clothMesh(throwOf(it, li, lay.items, lib, walls), li, it.showBack);
    grp.position.set(it.x * M, 0, it.y * M);
    grp.rotation.y = (-it.rot * Math.PI) / 180;
    return grp;
  }
  // 模擬結果 → 網格（正面朝格子的法線方向；背面用另一面的材質）
  clothMesh(res, li, showBack) {
    const { nx, ny, pos } = res;
    const g = new THREE.BufferGeometry();
    const p = new Float32Array(pos.length), uv = new Float32Array(nx * ny * 2), idx = [];
    for (let k = 0; k < pos.length; k++) p[k] = pos[k] * M;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      uv[k * 2] = i / (nx - 1); uv[k * 2 + 1] = 1 - j / (ny - 1);
      if (i + 1 < nx && j + 1 < ny) { const a = k, b = k + nx, c = k + 1, d = k + nx + 1; idx.push(a, b, c, c, b, d); }
    }
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const inKey = showBack ? 'back' : 'front', outKey = showBack ? 'front' : 'back';
    const front = this.mat(li, inKey), back = this.mat(li, outKey);
    front.roughness = back.roughness = 0.9;
    for (const m of [front, back]) Object.assign(m, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }); // 布只離傢俱幾 mm：讓它蓋過底下傢俱的外框線
    front.side = THREE.FrontSide; back.side = THREE.BackSide;
    if (back.map) { // 從背後看，u 是反的：把圖左右翻回來
      back.map = back.map.clone(); this.disposables.push(back.map);
      back.map.wrapS = THREE.RepeatWrapping; back.map.repeat.x *= -1; back.map.offset.x = 1 - back.map.offset.x; back.map.needsUpdate = true;
    }
    const grp = new THREE.Group();
    const m1 = new THREE.Mesh(g, front), m2 = new THREE.Mesh(g, back);
    m1.castShadow = true; m1.receiveShadow = m2.receiveShadow = true;
    grp.add(m1, m2);
    return grp;
  }

  frame() {
    const b = this.bounds;
    if (!b) return;
    const s = Math.max(b.sx, b.sz, 2);
    this.controls.target.set(b.cx, 0.5, b.cz);
    this.camera.position.set(b.cx - s * 0.55, s * 1.45 + 1.2, b.cz + s * 1.35);
    this.controls.update();
  }

  // ---------- 走動 ----------
  setMode(m) {
    this.mode = m;
    if (m === 'walk') {
      this.controls.enabled = false;
      this.camera.fov = 70;
      // 有門就從門口走進來、面向房內；沒有門就站在中間、面向最開闊的方向
      const door = this.col?.door;
      if (door && this.free(door.x, door.z)) {
        this.px = door.x; this.pz = door.z;
        this.yaw = Math.atan2(-door.nx, -door.nz);
      } else {
        this.placeWalker();
        this.yaw = this.openYaw();
      }
      this.pitch = -0.3;
    } else {
      if (document.pointerLockElement) document.exitPointerLock();
      this.controls.enabled = true;
      this.camera.fov = 50;
      this.frame();
    }
    this.camera.updateProjectionMatrix();
  }

  placeWalker() {
    const b = this.bounds;
    if (!b) return;
    this.px = b.cx; this.pz = b.cz;
    if (this.free(this.px, this.pz)) return;
    for (let r = 0.2; r < 4; r += 0.2)
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
        const x = b.cx + Math.cos(a) * r, z = b.cz + Math.sin(a) * r;
        if (this.free(x, z)) { this.px = x; this.pz = z; return; }
      }
  }

  // 面向最開闊的方向，避免一進來就對著牆
  openYaw() {
    let best = 0, bd = -1;
    for (let i = 0; i < 16; i++) {
      const yaw = (i / 16) * Math.PI * 2, fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      let d = 0;
      while (d < 8 && this.free(this.px + fx * d, this.pz + fz * d)) d += 0.1;
      if (d > bd) { bd = d; best = yaw; }
    }
    return best;
  }

  free(x, z) {
    const c = this.col;
    if (!c) return true;
    const p = { x: x / M, y: z / M };
    if (!pointInPoly(p, c.poly)) return false;
    for (const w of c.walls) if (segDist(p, w.a, w.b) < BODY_R) return false;
    for (const { it, li } of c.items) {
      const l = V.rot(V.sub(p, it), (-it.rot * Math.PI) / 180);
      const a = li.w / 2 + BODY_R, bb = li.d / 2 + BODY_R;
      if (isRound(li) ? (l.x / a) ** 2 + (l.y / bb) ** 2 < 1 : Math.abs(l.x) < a && Math.abs(l.y) < bb) return false;
    }
    return true;
  }

  setEye(cm) { this.eye = cm / 100; }

  update(dt) {
    this.tickGlbs(dt);
    for (const o of this.doorObjs) {
      if (Math.abs(o.cur - o.target) < 0.01) continue;
      const step = 150 * dt;
      o.cur = Math.abs(o.target - o.cur) <= step ? o.target : o.cur + Math.sign(o.target - o.cur) * step;
      this.setLeaf(o);
    }
    if (this.mode !== 'walk') { this.controls.update(); return; }
    const k = this.keys;
    let f = 0, r = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) r += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) r -= 1;
    f += -this.joy.y; r += this.joy.x;
    if (k.has('KeyR') || k.has('KeyF')) {
      this.eye = clamp(this.eye + (k.has('KeyR') ? 1 : -1) * dt * 0.6, 0.3, 2.2);
      this.ui.onEye?.(Math.round(this.eye * 100));
    }
    const sp = (k.has('ShiftLeft') || k.has('ShiftRight') ? 2.6 : 1.3) * dt;
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    const dx = (-sin * f + cos * r) * sp, dz = (-cos * f - sin * r) * sp;
    if (dx && this.free(this.px + dx, this.pz)) this.px += dx;
    if (dz && this.free(this.px, this.pz + dz)) this.pz += dz;
    this.camera.position.set(this.px, this.eye, this.pz);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }

  look(dx, dy, k = 0.0042) {
    this.yaw -= dx * k;
    this.pitch = clamp(this.pitch - dy * k, -1.45, 1.45);
  }

  lockPointer() { this.renderer.domElement.requestPointerLock?.(); }

  bindWalk() {
    const cv = this.renderer.domElement;
    let last = null, tap = null;
    cv.addEventListener('pointerdown', e => { tap = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    cv.addEventListener('pointerup', e => {
      if (!tap) return;
      const moved = Math.hypot(e.clientX - tap.x, e.clientY - tap.y), quick = performance.now() - tap.t < 400;
      tap = null;
      if (moved < 6 && quick) this.pickDoor(e.clientX, e.clientY);
    });
    cv.addEventListener('pointerdown', e => {
      if (this.mode !== 'walk' || document.pointerLockElement) return;
      last = { id: e.pointerId, x: e.clientX, y: e.clientY };
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener('pointermove', e => {
      if (this.mode !== 'walk') return;
      if (document.pointerLockElement === cv) { this.look(e.movementX, e.movementY, 0.0025); return; }
      if (!last || last.id !== e.pointerId) return;
      this.look(e.clientX - last.x, e.clientY - last.y);
      last.x = e.clientX; last.y = e.clientY;
    });
    const end = e => { if (last && last.id === e.pointerId) last = null; };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);

    const typing = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
    window.addEventListener('keydown', e => {
      if (!this.active || this.mode !== 'walk' || typing() || e.metaKey || e.ctrlKey) return;
      this.keys.add(e.code);
      if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
    });
    window.addEventListener('keyup', e => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  bindJoystick(el) {
    const knob = el.firstElementChild;
    let id = null;
    const set = e => {
      const r = el.getBoundingClientRect();
      let x = (e.clientX - r.left - r.width / 2) / (r.width / 2), y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
      const l = Math.hypot(x, y);
      if (l > 1) { x /= l; y /= l; }
      this.joy = { x, y };
      knob.style.transform = `translate(${x * 34}px, ${y * 34}px)`;
    };
    el.addEventListener('pointerdown', e => { id = e.pointerId; el.setPointerCapture(id); set(e); });
    el.addEventListener('pointermove', e => { if (e.pointerId === id) set(e); });
    const end = e => { if (e.pointerId !== id) return; id = null; this.joy = { x: 0, y: 0 }; knob.style.transform = ''; };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
}
