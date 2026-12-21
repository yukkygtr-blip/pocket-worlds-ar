import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";
import { createMotion, waterfallUniforms } from "./motion.js";

// ---- settings -------------------------------------------------------------
const params = new URLSearchParams(location.search);
// World Labs (Marble) worlds: y-down; groundPlaneOffset / metricScale come from <n>-world.json.
// offset: moves the world (m, after the convention) so the subject sits above root's origin,
//   with the bubble's bottom near the floor; radius / centerY: bubble size and height.
// viewYaw: which side the viewer stands on (0 = viewer on +z looking -z, PI = the opposite);
//   pick the side where the original camera stood, so nothing blocks the subject.
// lite: smaller file shipped in the repo; file: full-quality version, used when present.
// auto: no hand-tuned placement, guessed by autoFit() after loading.
const WORLDS = {
  "sunset-waterfall": { label: "夕焼けの滝", file: "./splats/sunset-waterfall-500k.spz", lite: "./splats/sunset-waterfall-150k.spz",
    groundPlaneOffset: 0.30189112, metricScale: 0.509654, flipY: true,
    offset: [0, 5.5, 6.4], radius: 5, centerY: 5, viewYaw: 0, small: 0.04, backdropDeg: 28,
    waterfall: { top: [0.05, 9.2, -1.5], bottom: [0.07, 1.3, 0.0], r: 0.75, speed: 2.5 } },
  "jelly-cat": { label: "ゼリーネコ", file: "./splats/jelly-cat-500k.spz", lite: "./splats/jelly-cat-150k.spz",
    groundPlaneOffset: 0.35433394, metricScale: 0.6001804, flipY: true, auto: true },
  "floating-island": { label: "雲の上の浮島", file: "./splats/floating-island-500k.spz", lite: "./splats/floating-island-150k.spz",
    groundPlaneOffset: 1.0113508, metricScale: 0.95291436, flipY: true,
    offset: [-0.1, 0.6, 1.5], radius: 2.2, centerY: 1.4, viewYaw: 0 },
};
let worldKey = params.get("world") || Object.keys(WORLDS)[0];
// key for creating worlds from the phone: ?key=... once, then remembered
if (params.get("key")) localStorage.setItem("createKey", params.get("key"));
const createKey = () => localStorage.getItem("createKey") || "";
let SMALL = 0.08;            // diorama scale when first placed (per world: meta.small)
const BIG = 1.0;             // life size
const GROW_SECONDS = 2.5;

// ---- DOM ------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const overlay = $("overlay"), msg = $("msg");
const arBtn = $("arBtn"), growBtn = $("growBtn"), resetBtn = $("resetBtn"), exitBtn = $("exitBtn");
const radiusRow = $("adjust"), radiusIn = $("radius"), radiusVal = $("radiusVal");
const fwdIn = $("fwd"), upIn = $("up");
const fileIn = $("file"), fileLbl = $("fileLbl");
const say = (t) => { msg.textContent = t; msg.classList.toggle("hidden", !t); };

// ---- three / spark --------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.01, 200);

const spark = new SparkRenderer({ renderer });
scene.add(spark);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1, 0);
controls.enableDamping = true;

// root = the thing we place on the floor; its origin is the world's ground point.
const root = new THREE.Group();
scene.add(root);
const inner = new THREE.Group();   // undoes the file's coordinate convention
root.add(inner);

// Round "bubble" cut-out: splats outside a sphere get opacity 0 (soft edge), so an
// endless world reads as a small floating diorama. Done on the splat data itself:
// Spark's SplatEdit SDFs stopped cutting once the parent group was scaled.
const BUBBLE_CENTER = new THREE.Vector3(0, 1.0, 0);
const SOFT_EDGE = 0.35;
let bubbleRadius = 2.4;
let origOpacity = null;   // Float32Array, per splat, as loaded

let splat = null;
let viewYaw = 0;
let backdropCos = -2;   // cos of the backdrop cone's half-angle; -2 = no backdrop

// Per-world tweaks the user made with the sliders (front/back, up/down, bubble size).
const adjKey = () => "adj:" + worldKey;
function loadAdj() { try { return JSON.parse(localStorage.getItem(adjKey())) || {}; } catch { return {}; } }
function saveAdj(a) { localStorage.setItem(adjKey(), JSON.stringify(a)); }

function applyConvention(meta, resetCamera = true) {
  const adj = loadAdj();
  const [ox, oy, oz] = meta.offset ?? [0, 0, 0];
  inner.position.set(ox, (meta.groundPlaneOffset ?? 0) + oy + (adj.up ?? 0), oz + (adj.fwd ?? 0));
  fwdIn.value = adj.fwd ?? 0; upIn.value = adj.up ?? 0;
  inner.rotation.set(meta.flipY ? Math.PI : 0, 0, 0);
  inner.scale.setScalar(meta.metricScale ?? 1);
  BUBBLE_CENTER.y = meta.centerY ?? 1.0;
  const r = adj.radius ?? meta.radius;
  if (r) { radiusIn.value = r; setRadius(r, false); }
  viewYaw = meta.viewYaw ?? 0;
  SMALL = meta.small ?? 0.08;
  backdropCos = meta.backdropDeg ? Math.cos(meta.backdropDeg * Math.PI / 180) : -2;
  if (!resetCamera) return;
  // PC preview: stand on the viewer's side, a few bubble-radii away
  const dist = (meta.radius ?? 2.4) * 2.6;
  camera.position.set(Math.sin(viewYaw) * dist, BUBBLE_CENTER.y + dist * 0.35, Math.cos(viewYaw) * dist);
  controls.target.copy(BUBBLE_CENTER);
  controls.update();
}

async function loadSplat(opts, meta) {
  say("Splatを読み込み中…");
  arBtn.disabled = true;
  if (splat) { inner.remove(splat); splat.dispose?.(); }
  splat = new SplatMesh({ ...opts, objectModifier: motion.modifier });
  inner.add(splat);
  applyConvention(meta);
  currentMeta = meta;
  try {
    try { await splat.initialized; } catch (e) {
      if (!meta.lite || opts.url === meta.lite) throw e;
      // full-quality file not there (e.g. on GitHub Pages): use the light one
      inner.remove(splat); splat.dispose?.();
      opts = { url: meta.lite };
      splat = new SplatMesh({ ...opts, objectModifier: motion.modifier });
      inner.add(splat);
      await splat.initialized;
    }
    if (meta.auto && !meta.offset) { Object.assign(meta, autoFit(meta)); applyConvention(meta); }
    origOpacity = null;
    applyBubble();
    setupMotion(meta);
    startAssemble();
    if (renderer.xr.isPresenting) say(placed ? "" : "白い輪をタップして置く");
    else say(xrSupported ? "「ARで見る」を押してください" : "PCプレビュー（ドラッグで回転）");
  } catch (e) {
    console.error(e);
    say("読み込みに失敗しました: " + e.message);
  }
  arBtn.disabled = !xrSupported;
}

// New worlds: guess where the subject is. Marble puts the scene in front of its camera (-z
// here), so take the splats in a 35° cone ahead; their median distance is the subject's
// distance (matches hand-tuned values within ~10% on the first worlds).
function autoFit(meta) {
  const probe = new THREE.Object3D();
  probe.position.set(0, meta.groundPlaneOffset ?? 0, 0);
  probe.rotation.set(meta.flipY ? Math.PI : 0, 0, 0);
  probe.scale.setScalar(meta.metricScale ?? 1);
  probe.updateMatrix();
  const ps = splat.packedSplats, p = new THREE.Vector3(), cone = Math.cos(35 * Math.PI / 180);
  const pts = [];
  for (let i = 0; i < ps.numSplats; i += 3) {
    const q = ps.getSplat(i);
    if (q.opacity < 0.3) continue;
    p.copy(q.center).applyMatrix4(probe.matrix);
    const h = Math.hypot(p.x, p.z);
    if (h < 0.6 || -p.z / h < cone) continue;
    pts.push([h, p.y, p.x]);
  }
  if (pts.length < 100) return { offset: [0, 0, 0], radius: 2.4, centerY: 1.2, viewYaw: 0 };
  const med = (a) => { a.sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
  const d = med(pts.map((v) => v[0]));
  const near = pts.filter((v) => v[0] > d * 0.6 && v[0] < d * 1.4);
  const cy = med(near.map((v) => v[1])), cx = med(near.map((v) => v[2]));
  const radius = THREE.MathUtils.clamp(0.8 * d + 0.8, 2, 6);
  console.log("autoFit", { d, cx, cy, radius });
  return { offset: [-cx, radius - cy, d], radius, centerY: radius, viewYaw: 0, small: 0.2 / radius };
}

// ---- motion (assemble swirl, waterfall flow, rim flutter) ------------------
const motion = createMotion();
const ASSEMBLE_SECONDS = 3.2;
let currentMeta = null, assembleT0 = null;

function setupMotion(meta) {
  if (!splat?.packedSplats || !meta) return;
  inner.updateMatrix();
  const toLocal = inner.matrix.clone().invert();
  const k = 1 / (meta.metricScale ?? 1);              // root metres -> local units
  motion.u.center.value.copy(BUBBLE_CENTER).applyMatrix4(toLocal);
  motion.u.up.value.set(0, 1, 0).transformDirection(toLocal);
  motion.u.radius.value = bubbleRadius * k;
  motion.u.wfLen.value = 0;
  if (meta.waterfall) waterfallUniforms(motion.u, toLocal, k, meta.waterfall);
}
function startAssemble() { assembleT0 = performance.now(); motion.u.assemble.value = 0; }

const BACKDROP_SOFT = 0.03;
function applyBubble() {
  const ps = splat?.packedSplats;
  if (!ps) return;
  const awayX = -Math.sin(viewYaw), awayZ = -Math.cos(viewYaw);  // from the viewer, through the subject
  inner.updateMatrix();
  const m = inner.matrix;            // splat-local -> root-local (root scale doesn't matter)
  const p = new THREE.Vector3();
  const r0 = bubbleRadius - SOFT_EDGE, r1 = bubbleRadius;
  const first = !origOpacity;
  if (first) origOpacity = new Float32Array(ps.numSplats);
  for (let i = 0; i < ps.numSplats; i++) {
    const { center, scales, quaternion, opacity, color } = ps.getSplat(i);
    if (first) origOpacity[i] = opacity;
    p.copy(center).applyMatrix4(m).sub(BUBBLE_CENTER);
    const d = p.length();
    let k = d <= r0 ? 1 : d >= r1 ? 0 : 1 - (d - r0) / (r1 - r0);
    if (k < 1 && backdropCos > -1) {
      // backdrop: keep what lies straight behind the subject (e.g. a sunset), seen from the viewer
      const c = (p.x * awayX + p.z * awayZ) / d;
      k = Math.max(k, THREE.MathUtils.clamp((c - backdropCos) / BACKDROP_SOFT, 0, 1));
    }
    ps.setSplat(i, center, scales, quaternion, origOpacity[i] * k, color);
  }
  ps.needsUpdate = true;
  splat.updateVersion?.();
}

function setRadius(r, apply) {
  bubbleRadius = r;
  radiusVal.textContent = r.toFixed(1) + " m";
  if (apply) { applyBubble(); setupMotion(currentMeta); }
}
radiusIn.addEventListener("input", () => setRadius(parseFloat(radiusIn.value), false));
radiusIn.addEventListener("change", () => {
  saveAdj({ ...loadAdj(), radius: parseFloat(radiusIn.value) });
  setRadius(parseFloat(radiusIn.value), true);
});
setRadius(parseFloat(radiusIn.value), false);
for (const [el, k] of [[fwdIn, "fwd"], [upIn, "up"]]) {
  el.addEventListener("change", () => {
    saveAdj({ ...loadAdj(), [k]: parseFloat(el.value) });
    applyConvention(currentMeta, false);
    applyBubble(); setupMotion(currentMeta);
  });
}
$("adjReset").addEventListener("click", () => {
  localStorage.removeItem(adjKey());
  applyConvention(currentMeta, false);
  applyBubble(); setupMotion(currentMeta);
});

fileIn.addEventListener("change", async () => {
  const f = fileIn.files[0];
  if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  // Only World Labs .spz keeps the Marble meta; other files are shown as-is (y-up assumed).
  const isMarble = /\.spz$/i.test(f.name);
  await loadSplat({ fileBytes: bytes, fileName: f.name },
    isMarble ? { flipY: true } : { flipY: false });
});

// ---- reticle --------------------------------------------------------------
const reticle = new THREE.Mesh(
  new THREE.RingGeometry(0.08, 0.1, 40).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: 0xffffff }),
);
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);

// ---- grow animation -------------------------------------------------------
let grow = null; // { from, to, t0 }
function animateScale(to) {
  grow = { from: root.scale.x, to, t0: performance.now() };
}
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

growBtn.addEventListener("click", () => {
  const big = root.scale.x > (SMALL + BIG) / 2;
  animateScale(big ? SMALL : BIG);
  growBtn.textContent = big ? "広げる" : "縮める";
});

// ---- WebXR AR -------------------------------------------------------------
let xrSupported = false;
let hitSource = null, placed = false;

if (navigator.xr?.isSessionSupported) {
  navigator.xr.isSessionSupported("immersive-ar").then((ok) => {
    xrSupported = ok;
    if (!ok) say("この端末/ブラウザはARに未対応です（PCプレビュー）");
    arBtn.disabled = !ok || !splat;
  });
} else {
  say(window.isSecureContext ? "WebXR がありません（PCプレビュー）" : "HTTPS で開く必要があります（PCプレビュー）");
}

// Taps on our buttons must not also count as an AR "select" (which places the world).
for (const el of [$("bar"), radiusRow, $("create")]) el.addEventListener("beforexrselect", (e) => e.preventDefault());

arBtn.addEventListener("click", async () => {
  try {
    const session = await navigator.xr.requestSession("immersive-ar", {
      requiredFeatures: ["hit-test"],
      optionalFeatures: ["dom-overlay"],
      domOverlay: { root: overlay },
    });
    renderer.xr.setReferenceSpaceType("local");
    await renderer.xr.setSession(session);
    onEnterAr(session);
  } catch (e) {
    console.error(e);
    say("ARを開始できません: " + e.message);
  }
});

async function onEnterAr(session) {
  overlay.classList.add("ar");
  controls.enabled = false;
  placed = false;
  root.visible = false;
  arBtn.classList.add("hidden");
  fileLbl.classList.add("hidden");
  $("world").classList.add("hidden");
  exitBtn.classList.remove("hidden");
  radiusRow.classList.remove("hidden");
  say("スマホをゆっくり動かして床を探し、白い輪をタップ");

  const viewerSpace = await session.requestReferenceSpace("viewer");
  hitSource = await session.requestHitTestSource({ space: viewerSpace });

  session.addEventListener("select", () => {
    if (placed || !reticle.visible) return;
    placeAtReticle();
  });
  session.addEventListener("end", onExitAr);
}

function placeAtReticle() {
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  reticle.matrix.decompose(p, q, s);
  root.position.copy(p);
  // Turn the world so the viewer stands on its viewYaw side (where the original camera
  // stood), so nothing blocks the subject.
  const cam = renderer.xr.getCamera();
  const camPos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  root.rotation.set(0, Math.atan2(camPos.x - p.x, camPos.z - p.z) - viewYaw, 0);
  root.scale.setScalar(SMALL);
  startAssemble();
  root.visible = true;
  reticle.visible = false;
  placed = true;
  growBtn.textContent = "広げる";
  growBtn.classList.remove("hidden");
  resetBtn.classList.remove("hidden");
  say("ピンチで拡大縮小・横ドラッグで回転");
}

function onExitAr() {
  hitSource?.cancel?.();
  hitSource = null;
  overlay.classList.remove("ar");
  controls.enabled = true;
  reticle.visible = false;
  root.visible = true;
  root.position.set(0, 0, 0);
  root.rotation.set(0, 0, 0);
  root.scale.setScalar(1);
  for (const b of [growBtn, resetBtn, exitBtn, radiusRow]) b.classList.add("hidden");
  arBtn.classList.remove("hidden");
  fileLbl.classList.remove("hidden");
  $("world").classList.remove("hidden");
  $("createBtn").classList.toggle("hidden", !createKey());
  say("「ARで見る」を押してください");
}

resetBtn.addEventListener("click", () => {
  placed = false;
  grow = null;
  root.visible = false;
  growBtn.classList.add("hidden");
  resetBtn.classList.add("hidden");
  say("白い輪をタップして置き直す");
});
exitBtn.addEventListener("click", () => renderer.xr.getSession()?.end());

// ---- touch gestures in AR (pinch = scale, 1-finger horizontal drag = rotate)
const pointers = new Map();
let pinch0 = null, drag0 = null;
overlay.addEventListener("pointerdown", (e) => {
  if (!renderer.xr.isPresenting || e.target.closest("#bar, #adjust, #create")) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch0 = { d: Math.hypot(a.x - b.x, a.y - b.y), s: root.scale.x };
    drag0 = null;
  } else if (pointers.size === 1) {
    drag0 = { x: e.clientX, r: root.rotation.y };
  }
});
overlay.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId) || !placed) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2 && pinch0) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    grow = null;
    root.scale.setScalar(THREE.MathUtils.clamp(pinch0.s * d / pinch0.d, 0.02, 2));
  } else if (pointers.size === 1 && drag0) {
    root.rotation.y = drag0.r + (e.clientX - drag0.x) * 0.01;
  }
});
const endPointer = (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch0 = null;
  if (pointers.size === 0) drag0 = null;
};
overlay.addEventListener("pointerup", endPointer);
overlay.addEventListener("pointercancel", endPointer);

// ---- loop -----------------------------------------------------------------
renderer.setAnimationLoop((t, frame) => {
  motion.u.time.value = performance.now() / 1000;
  if (assembleT0 !== null) {
    const k = Math.min(1, (performance.now() - assembleT0) / (ASSEMBLE_SECONDS * 1000));
    motion.u.assemble.value = k;
    if (k >= 1) assembleT0 = null;
  }
  splat?.updateVersion();     // re-run the motion modifier this frame
  if (grow) {
    const k = Math.min(1, (performance.now() - grow.t0) / (GROW_SECONDS * 1000));
    root.scale.setScalar(grow.from + (grow.to - grow.from) * ease(k));
    if (k >= 1) grow = null;
  }
  if (frame && hitSource && !placed) {
    const hits = frame.getHitTestResults(hitSource);
    if (hits.length) {
      const pose = hits[0].getPose(renderer.xr.getReferenceSpace());
      reticle.matrix.fromArray(pose.transform.matrix);
      reticle.visible = true;
    } else {
      reticle.visible = false;
    }
  }
  if (!renderer.xr.isPresenting) controls.update();
  renderer.render(scene, camera);
});

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

radiusRow.classList.remove("hidden"); // also handy in the PC preview
window.__dbg = { THREE, motion, startAssemble, animateScale, camera, controls, root, inner, applyBubble, get splat() { return splat; } };
const worldSel = $("world");
async function refreshWorlds() {
  try {
    const r = await fetch("./splats/worlds.json");
    if (r.ok) for (const w of await r.json()) if (!WORLDS[w.key]) WORLDS[w.key] = w;
  } catch { /* no created worlds yet */ }
  worldSel.innerHTML = "";
  // newest created worlds first, then the built-in ones
  const keys = Object.keys(WORLDS).sort((a, b) => (WORLDS[b].created ?? "").localeCompare(WORLDS[a].created ?? ""));
  for (const k of keys) worldSel.add(new Option(WORLDS[k].label, k, false, k === worldKey));
}
function selectWorld(k) {
  worldKey = k;
  worldSel.value = k;
  return loadSplat({ url: WORLDS[k].file }, WORLDS[k]);
}
worldSel.addEventListener("change", () => selectWorld(worldSel.value));
await refreshWorlds();
if (!WORLDS[worldKey]) worldKey = Object.keys(WORLDS)[0];
worldSel.value = worldKey;
loadSplat({ url: params.get("splat") || WORLDS[worldKey].file }, WORLDS[worldKey]);

// ---- create a world from the phone (text and/or photo) ---------------------
const createPanel = $("create"), createBtn = $("createBtn"), jobMsg = $("jobMsg");
createBtn.classList.toggle("hidden", !createKey());
createBtn.addEventListener("click", () => createPanel.classList.toggle("hidden"));
$("createClose").addEventListener("click", () => createPanel.classList.add("hidden"));
const photoIn = $("photo"), photoPrev = $("photoPrev");
let photoData = null;
photoIn.addEventListener("change", async () => {
  const f = photoIn.files[0];
  if (!f) { photoData = null; photoPrev.classList.add("hidden"); return; }
  // shrink to <= 2048 px JPEG before sending
  const bmp = await createImageBitmap(f);
  const k = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement("canvas");
  cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
  photoData = cv.toDataURL("image/jpeg", 0.9);
  photoPrev.src = photoData;
  photoPrev.classList.remove("hidden");
});
$("send").addEventListener("click", async () => {
  const prompt = $("prompt").value.trim();
  if (!prompt && !photoData) { jobMsg.textContent = "説明を書くか、写真を選んでください"; return; }
  $("send").disabled = true;
  jobMsg.textContent = "送信中…";
  try {
    const r = await fetch("./api/create", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: createKey(), prompt, image: photoData, ext: "jpg" }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || r.status);
    jobMsg.textContent = "受付しました。できあがるまで数分かかります（この画面は閉じても大丈夫）";
    pollJobs(d.id);
  } catch (e) {
    jobMsg.textContent = "送信できませんでした: " + e.message;
  } finally {
    $("send").disabled = false;
  }
});
let pollTimer = null;
function pollJobs(id) {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    try {
      const r = await fetch("./api/jobs?key=" + encodeURIComponent(createKey()));
      const job = (await r.json()).find((j) => j.id === id);
      if (!job) return;
      const sec = Math.round((Date.now() / 1000) - job.created);
      jobMsg.textContent = `${job.label}：${job.message}（${sec}秒）`;
      if (job.status !== "done" && job.status !== "failed") say(`生成中：${job.message}（${sec}秒）`);
      if (job.status === "done" || job.status === "failed") {
        clearInterval(pollTimer);
        if (job.status === "done") {
          await refreshWorlds();
          // swap it in where the old one stands (in AR the placement is kept), then assemble
          await selectWorld(job.id);
          say(`「${job.label}」ができました`);
        } else say(job.message);
      }
    } catch { /* retry next tick */ }
  }, 5000);
}
