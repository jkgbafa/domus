// Walk-through viewer.
// Standing still you see a 360-degree Cycles render made at that exact spot (pano.py), so every stop is
// path-traced. Moving between stops flies through the baked 3D model (bake.py) and settles into the next render.
import * as THREE from "./vendor/three.module.min.js";

const EYE = 1.55, RAD = Math.PI / 180;
const $ = (id) => document.getElementById(id);
const canvas = $("scene");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, 1, 0.07, 900);
const phone = Math.min(screen.width, screen.height) < 700;

const me = { x: 0, y: 0, z: 0, yaw: 82 * RAD, pitch: 0.06, fov: 70 };
const orbit = { on: false, az: -2.0, el: 0.42, r: 27 };
let stops = [], byId = {}, at = null, moving = false, tour = null, dirty = true, hover = null;

// the model: shown while moving and in Orbit; hidden behind the panorama when standing still
const model = new THREE.Group();
model.visible = false;
scene.add(model);
let modelReady = false;

// the panorama: a sphere around the eye, drawn over everything
const sphere = new THREE.SphereGeometry(40, 72, 36);
sphere.scale(-1, 1, 1);
const pano = new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, opacity: 0 }));
pano.rotation.y = -Math.PI / 2; // the renders are centred on north
pano.renderOrder = 10;
scene.add(pano);

const markers = new THREE.Group(); // rings on the floor where you can step next
scene.add(markers);
const ringShape = new THREE.RingGeometry(0.17, 0.25, 40), dotShape = new THREE.CircleGeometry(0.07, 24);

// ---------------------------------------------------------------- loading
const say = (text) => ($("message").textContent = text);
const texture = (url) =>
  new Promise((done, fail) =>
    new THREE.TextureLoader().load(url, (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = renderer.capabilities.getMaxAnisotropy();
      done(t);
    }, undefined, () => fail(new Error("Could not load " + url))),
  );
const bytes = async (url) => {
  const r = await fetch(url + ".gz");
  if (!r.ok) throw new Error("Could not load " + url);
  return new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
};

const views = new Map(); // stop id -> promise of its panorama
function view(stop) {
  if (!views.has(stop.id)) {
    const big = !phone && renderer.capabilities.maxTextureSize >= 8192;
    views.set(stop.id, texture(`pano/${stop.id}${big ? "" : "@4096"}.jpg`).then((t) => ((t.generateMipmaps = false), (t.minFilter = THREE.LinearFilter), t)));
  }
  return views.get(stop.id);
}

async function loadModel() {
  const m = await (await fetch("tour/manifest.json")).json();
  const size = phone ? 1024 : 2048; // only seen in motion and from above, so the middle atlases are plenty
  const suffix = size < m.resolution ? "@" + size : "";
  await Promise.all([
    texture("tour/sky.jpg").then((t) => ((t.mapping = THREE.EquirectangularReflectionMapping), (scene.background = t))),
    ...m.zones.map(async (z) => {
      const [buf, map] = await Promise.all([bytes(`tour/${z.name}.bin`), texture(`tour/${z.name}${suffix}.jpg`)]);
      const n = z.vertices, g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Uint16Array(buf, 0, n * 3), 3, true));
      g.setAttribute("uv", new THREE.BufferAttribute(new Uint16Array(buf, n * 6, n * 2), 2, true));
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf.slice(n * 10)), 1));
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide }));
      mesh.position.fromArray(z.min);
      mesh.scale.set(z.max[0] - z.min[0], z.max[1] - z.min[1], z.max[2] - z.min[2]);
      mesh.frustumCulled = false;
      model.add(mesh);
    }),
    ...m.glass.map(async (gl) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(await bytes(`tour/${gl.name}.bin`)), 3));
      const [r, gr, b, a] = gl.colour;
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(r, gr, b), transparent: true, opacity: a, depthWrite: false, side: THREE.DoubleSide }));
      mesh.renderOrder = 2;
      model.add(mesh);
    }),
    ...m.plants.map(async (p) => {
      const buf = await bytes(`tour/${p.file}.bin`), n = p.vertices, g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(buf, 0, n * 3), 3));
      g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(buf, n * 12, n * 2), 2));
      g.computeVertexNormals();
      const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, map: p.textured ? await texture(`tour/${p.file}.jpg`) : null, color: p.textured ? 0xffffff : 0x4d6b3c });
      const mesh = new THREE.InstancedMesh(g, mat, p.instances.length);
      const mx = new THREE.Matrix4(), shade = new THREE.Color();
      p.instances.forEach((e, i) => {
        mesh.setMatrixAt(i, mx.fromArray(e));
        const indoors = e[12] > -0.45 && e[12] < 9.35 && -e[14] > 5.6 && -e[14] < 15.25; // plants indoors sit out of the sun
        mesh.setColorAt(i, shade.setScalar(indoors ? 0.55 : 1));
      });
      mesh.frustumCulled = false;
      model.add(mesh);
    }),
  ]);
  model.add(new THREE.HemisphereLight(0xdfe9ff, 0x5f6a45, 1.9));
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
  sun.position.set(-0.41, 0.74, 0.53); // the baked sun: high in the south-west
  model.add(sun);
  const earth = new THREE.Mesh(new THREE.CircleGeometry(600, 48), new THREE.MeshBasicMaterial({ color: 0x77754f }));
  earth.rotation.x = -Math.PI / 2;
  earth.position.y = -0.31;
  model.add(earth);
  modelReady = dirty = true;
}

// ---------------------------------------------------------------- moving between stops
const ease = (t) => t * t * (3 - 2 * t);
const tween = (ms, each) =>
  new Promise((done) => {
    const t0 = performance.now();
    const run = (now) => {
      const t = Math.min((now - t0) / ms, 1);
      each(ease(t));
      dirty = true;
      t < 1 ? requestAnimationFrame(run) : done();
    };
    requestAnimationFrame(run);
  });

function arrive(stop, map) {
  at = stop;
  Object.assign(me, { x: stop.x, y: stop.y, z: stop.z });
  pano.material.map = map;
  pano.material.needsUpdate = true;
  markers.clear();
  for (const id of stop.links) {
    const to = byId[id], g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.62, depthTest: false, depthWrite: false });
    g.add(new THREE.Mesh(ringShape, mat), new THREE.Mesh(dotShape, mat));
    g.rotation.x = -Math.PI / 2;
    g.position.set(to.x, to.z + 0.03, -to.y);
    g.children.forEach((c) => (c.renderOrder = 11));
    g.userData = to;
    markers.add(g);
    view(to).catch(() => {}); // have the next views ready before they are asked for
  }
  $("eyebrow").textContent = stop.level;
  $("name").textContent = stop.room;
  document.querySelectorAll("#places button").forEach((b) => b.toggleAttribute("data-current", b.dataset.room === stop.room));
  history.replaceState(null, "", "?stop=" + stop.id);
}

async function go(stop, jump = false) {
  if (moving || !stop || stop === at) return;
  moving = true;
  setMode(false);
  markers.visible = false;
  try {
    const next = view(stop);
    if (jump || !at || !modelReady) {
      $("fade").classList.add("on");
      const [map] = await Promise.all([next, new Promise((r) => setTimeout(r, 290))]);
      arrive(stop, map);
      Object.assign(me, { yaw: stop.yaw * RAD, pitch: -0.03 }); // a jump lands you facing the room
      pano.material.opacity = 1;
    } else {
      const map = await next; // have the destination in hand before leaving, so a failed download never strands you
      const from = { ...me }, d = Math.hypot(stop.x - from.x, stop.y - from.y);
      model.visible = true;
      await tween(170, (t) => (pano.material.opacity = 1 - t));
      await tween(Math.min(1300, 420 + d * 190), (t) => Object.assign(me, { x: from.x + (stop.x - from.x) * t, y: from.y + (stop.y - from.y) * t, z: from.z + (stop.z - from.z) * t }));
      arrive(stop, map);
      await tween(260, (t) => (pano.material.opacity = t));
    }
  } catch (error) {
    views.delete(stop.id); // let a later click try the download again
    console.error(error);
  } finally {
    $("fade").classList.remove("on");
    pano.material.opacity = 1;
    model.visible = false;
    markers.visible = true;
    moving = false;
    dirty = true;
  }
}

function ahead(yaw, spread = 0.45) {
  // the linked stop that lies most nearly in a given direction
  let best = null, score = spread;
  for (const id of at.links) {
    const to = byId[id], d = Math.hypot(to.x - at.x, to.y - at.y) || 1;
    const dot = ((to.x - at.x) * Math.cos(yaw) + (to.y - at.y) * Math.sin(yaw)) / d;
    if (dot > score) (score = dot), (best = to);
  }
  return best;
}

function setMode(orbiting) {
  if (orbiting && !modelReady) return;
  orbit.on = orbiting;
  model.visible = orbiting || moving;
  pano.visible = markers.visible = !orbiting;
  $("walk").classList.toggle("on", !orbiting);
  $("orbit").classList.toggle("on", orbiting);
  $("hint").textContent = orbiting ? "Drag to circle the house · Scroll to zoom" : "Drag to look around · Click a ring on the floor to walk there";
  if (orbiting) ($("eyebrow").textContent = "Overview"), ($("name").textContent = "The whole house");
  else if (at) ($("eyebrow").textContent = at.level), ($("name").textContent = at.room);
  dirty = true;
}

function stopTour() {
  if (!tour) return;
  tour = null;
  $("play").lastElementChild.textContent = "Resume tour";
}
let tourAt = 0;
function startTour() {
  const order = [...new Set(stops.map((s) => s.room))].map((room) => stops.find((s) => s.room === room));
  tour = { until: performance.now() + 9000, turn: tourAt % 2 ? 0.06 : -0.06 };
  go(order[tourAt % order.length], true);
  $("play").lastElementChild.textContent = "Pause tour";
}

// ---------------------------------------------------------------- input
const keys = new Set(), fingers = new Map(), ray = new THREE.Raycaster(), pointer = new THREE.Vector2();
let press = null, pinch = 0;
function markerAt(e) {
  pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(pointer, camera);
  const hit = markers.visible && ray.intersectObjects(markers.children, true)[0];
  return hit ? hit.object.parent : null;
}
canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
  press = { t: performance.now(), far: 0 };
  pinch = 0;
  stopTour();
});
canvas.addEventListener("pointermove", (e) => {
  if (!fingers.has(e.pointerId)) {
    const m = orbit.on ? null : markerAt(e);
    if (m !== hover) {
      for (const g of markers.children) g.children[0].material.opacity = g === m ? 1 : 0.62;
      canvas.style.cursor = m ? "pointer" : "";
      (hover = m), (dirty = true);
    }
    return;
  }
  const [px, py] = fingers.get(e.pointerId);
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
  if (fingers.size === 2) {
    const [a, b] = [...fingers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (pinch) orbit.on ? (orbit.r = Math.max(12, Math.min(60, orbit.r * (pinch / d)))) : (me.fov = Math.max(35, Math.min(85, me.fov * (pinch / d))));
    (pinch = d), (dirty = true);
    return;
  }
  const dx = e.clientX - px, dy = e.clientY - py, k = (0.0042 * me.fov) / 70;
  if (press) press.far += Math.abs(dx) + Math.abs(dy);
  if (orbit.on) (orbit.az -= dx * k), (orbit.el = Math.max(0.08, Math.min(1.45, orbit.el + dy * k)));
  else (me.yaw += dx * k), (me.pitch = Math.max(-1.35, Math.min(1.35, me.pitch + dy * k)));
  dirty = true;
});
const release = (e) => {
  fingers.delete(e.pointerId);
  if (press && !orbit.on && press.far < 6 && performance.now() - press.t < 400) {
    const m = markerAt(e);
    if (m) go(m.userData);
    else {
      // a click on the view walks towards whatever stop lies that way
      const dir = ray.ray.direction;
      go(ahead(Math.atan2(-dir.z, dir.x), 0.8));
    }
  }
  press = null;
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  stopTour();
  if (orbit.on) orbit.r = Math.max(12, Math.min(60, orbit.r * Math.exp(e.deltaY * 0.001)));
  else me.fov = Math.max(35, Math.min(85, me.fov * Math.exp(e.deltaY * 0.0008)));
  dirty = true;
}, { passive: false });

addEventListener("keydown", (e) => {
  if (e.target.closest?.("aside, dialog") || e.metaKey || e.ctrlKey) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === " ") return e.preventDefault(), tour ? stopTour() : startTour();
  if (k === "p") return document.body.classList.toggle("presenting");
  if (k === "Escape") return document.body.classList.remove("presenting"), closePanel();
  if (k === "h") return setMode(true);
  if (k.startsWith("Arrow")) e.preventDefault();
  stopTour();
  if (!orbit.on && at && (k === "ArrowUp" || k === "w")) return go(ahead(me.yaw));
  if (!orbit.on && at && (k === "ArrowDown" || k === "s")) return go(ahead(me.yaw + Math.PI));
  keys.add(k);
});
addEventListener("keyup", (e) => keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key));
addEventListener("blur", () => keys.clear());

// ---------------------------------------------------------------- panel
const panel = $("panel");
function openPanel(what) {
  panel.hidden = false;
  $("heading").textContent = { rooms: "Rooms", plans: "Blueprints", help: "Controls" }[what];
  $("places").hidden = what !== "rooms";
  $("drawings").hidden = what === "help";
  $("instructions").hidden = what !== "help";
  $("menu").setAttribute("aria-expanded", "true");
  panel.scrollTop = 0;
  if (what === "plans") $("drawings").scrollIntoView();
  $("close").focus();
}
function closePanel() {
  panel.hidden = true;
  $("menu").setAttribute("aria-expanded", "false");
}
$("menu").onclick = () => openPanel("rooms");
$("plans").onclick = () => openPanel("plans");
$("help").onclick = () => openPanel("help");
$("close").onclick = closePanel;
$("home").onclick = $("orbit").onclick = () => (stopTour(), setMode(true));
$("walk").onclick = () => setMode(false);
$("play").onclick = () => (tour ? stopTour() : startTour());
$("plus").onclick = () => (stopTour(), orbit.on ? (orbit.r = Math.max(12, orbit.r * 0.85)) : go(ahead(me.yaw)), (dirty = true));
$("minus").onclick = () => (stopTour(), orbit.on ? (orbit.r = Math.min(60, orbit.r * 1.18)) : go(ahead(me.yaw + Math.PI)), (dirty = true));

function listRooms() {
  let number = 0, level = "";
  for (const stop of stops) {
    if ($("places").querySelector(`[data-room="${stop.room}"]`)) continue;
    if (stop.level !== level) {
      const head = document.createElement("small");
      head.textContent = level = stop.level;
      $("places").append(head);
    }
    const b = document.createElement("button");
    b.dataset.room = stop.room;
    b.innerHTML = `<span class="no">${++number}</span><span>${stop.room}</span>`;
    b.onclick = () => (stopTour(), closePanel(), go(stop, true));
    $("places").append(b);
  }
}
const sheet = $("sheet");
document.querySelectorAll("[data-sheet]").forEach((b) => {
  b.onclick = () => {
    const img = sheet.querySelector("img");
    img.src = b.dataset.sheet;
    img.alt = b.textContent.trim();
    $("sheetDownload").href = b.dataset.sheet;
    sheet.classList.remove("zoom");
    sheet.showModal();
  };
});
sheet.querySelector("img").onclick = () => sheet.classList.toggle("zoom");

// ---------------------------------------------------------------- frame loop
function size() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  dirty = true;
}
addEventListener("resize", size);

let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  const turn = keys.has("ArrowLeft") - keys.has("ArrowRight");
  if (turn && !orbit.on) (me.yaw += turn * 1.5 * dt), (dirty = true);
  if (tour && !orbit.on && !moving) {
    if (now < tour.until) (me.yaw += tour.turn * dt), (dirty = true);
    else tourAt++, startTour();
  }
  if (dirty) {
    dirty = false;
    if (orbit.on) {
      const c = Math.cos(orbit.el) * orbit.r;
      camera.fov = 60;
      camera.position.set(4.5 + c * Math.cos(orbit.az), 3 + Math.sin(orbit.el) * orbit.r, -7.2 - c * Math.sin(orbit.az));
      camera.lookAt(4.5, 3, -7.2);
    } else {
      const c = Math.cos(me.pitch);
      camera.fov = camera.aspect < 1 ? Math.min(me.fov + 14, 95) : me.fov;
      camera.position.set(me.x, me.z + EYE, -me.y);
      camera.lookAt(me.x + Math.cos(me.yaw) * c, me.z + EYE + Math.sin(me.pitch), -me.y - Math.sin(me.yaw) * c);
      pano.position.copy(camera.position);
    }
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
}

async function start() {
  stops = await (await fetch("pano/stops.json")).json();
  byId = Object.fromEntries(stops.map((s) => [s.id, s]));
  listRooms();
  const q = new URLSearchParams(location.search);
  const first = byId[q.get("stop")] || stops.find((s) => s.room.toLowerCase() === (q.get("room") || "").toLowerCase()) || stops[0];
  size();
  arrive(first, await view(first));
  Object.assign(me, { yaw: first.yaw * RAD, pitch: 0.03 });
  pano.material.opacity = 1;
  $("loading").hidden = true;
  requestAnimationFrame(frame);
  loadModel().catch(console.error); // the 3D model streams in behind the first view
  if (q.has("check")) {
    // self-check (index.html?check): every stop must be reachable on foot from the street
    const seen = new Set([stops[0].id]), queue = [stops[0]];
    while (queue.length) for (const id of queue.pop().links) if (!seen.has(id)) seen.add(id), queue.push(byId[id]);
    const lost = stops.filter((s) => !seen.has(s.id)).map((s) => s.id);
    console.assert(!lost.length, "unreachable stops", lost);
    document.title = lost.length ? "walk check FAILED: " + lost : "walk check passed";
  }
}
start().catch((error) => {
  say("The 3D view could not start on this device.");
  $("loading").querySelector("a").hidden = false;
  console.error(error);
});
