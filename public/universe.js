// The 3D view: a project is a star, a session is a planet, a subagent is a moon.
import * as THREE from '/vendor/three.module.js';
import { OrbitControls } from '/vendor/OrbitControls.js';
import { hash } from '/projects.js';

export const STATUS_COLOR = { running: '#5fe3b2', waiting: '#ffb84d', failed: '#ff6b5e', done: '#7db8ff', idle: '#8296a3' };
const MAX_PLANETS = 48;
const TAU = Math.PI * 2;

const randomFrom = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/* Dokular */

function canvasTexture(width, height, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d'), width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const glowTexture = canvasTexture(256, 256, (ctx) => {
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,255,255,.5)');
  g.addColorStop(0.45, 'rgba(255,255,255,.13)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
});

const ringTexture = canvasTexture(256, 256, (ctx) => {
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(128, 128, 116, 0, TAU);
  ctx.stroke();
});

const reticleTexture = canvasTexture(256, 256, (ctx) => {
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2.5;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.arc(128, 128, 116, i * TAU / 4 + 0.35, (i + 1) * TAU / 4 - 0.35);
    ctx.stroke();
  }
});

/** Every session keeps its own surface, drawn from its id: gas bands or cratered rock. */
function planetTexture(id, provider) {
  const random = randomFrom(hash(id));
  const hue = (hash(provider || id) % 360 + random() * 26 - 13 + 360) % 360;
  return canvasTexture(256, 128, (ctx, w, h) => {
    const tone = (l, s = 34, dh = 0) => `hsl(${hue + dh} ${s}% ${l}%)`;
    ctx.fillStyle = tone(46);
    ctx.fillRect(0, 0, w, h);
    if (random() < 0.5) {
      for (let y = 0; y < h;) {
        const band = 4 + random() * 15;
        ctx.fillStyle = tone(34 + random() * 32, 26 + random() * 26, random() * 30 - 15);
        ctx.beginPath();
        ctx.moveTo(0, y);
        const phase = random() * TAU;
        for (let x = 0; x <= w; x += 8) ctx.lineTo(x, y + Math.sin((x / w) * TAU * 2 + phase) * 2.4);
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.fill();
        y += band;
      }
    } else {
      for (let i = 0; i < 150; i++) {
        const x = random() * w;
        const y = random() * h;
        const r = 1.5 + random() ** 3 * 20;
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = tone(28 + random() * 42, 30, random() * 40 - 20);
        for (const dx of [-w, 0, w]) {
          ctx.beginPath();
          ctx.ellipse(x + dx, y, r * 1.5, r, 0, 0, TAU);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }
  });
}

/* Malzemeler */

const planetMaterial = (map) => new THREE.ShaderMaterial({
  uniforms: {
    map: { value: map }, sun: { value: new THREE.Vector3() }, sunColor: { value: new THREE.Color('#fff') },
    rim: { value: new THREE.Color() }, rimPower: { value: 0 }, fade: { value: 1 },
  },
  vertexShader: `
    varying vec2 vUv; varying vec3 vNormal; varying vec3 vWorld;
    void main() {
      vUv = uv;
      vec4 world = modelMatrix * vec4(position, 1.0);
      vWorld = world.xyz;
      vNormal = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * viewMatrix * world;
    }`,
  fragmentShader: `
    uniform sampler2D map; uniform vec3 sun; uniform vec3 sunColor; uniform vec3 rim; uniform float rimPower; uniform float fade;
    varying vec2 vUv; varying vec3 vNormal; varying vec3 vWorld;
    void main() {
      vec3 n = normalize(vNormal);
      vec3 view = normalize(cameraPosition - vWorld);
      float light = smoothstep(-0.15, 1.0, dot(n, normalize(sun - vWorld)));
      vec3 color = texture2D(map, vUv).rgb * (0.16 + light * 1.5 * sunColor);
      float edge = pow(1.0 - max(dot(n, view), 0.0), 2.4);
      color += rim * edge * rimPower + vec3(0.35, 0.5, 0.6) * edge * 0.16;
      gl_FragColor = vec4(color * fade, 1.0);
      #include <colorspace_fragment>
    }`,
});

const starMaterial = (color) => new THREE.ShaderMaterial({
  uniforms: { color: { value: new THREE.Color(color) }, time: { value: 0 }, power: { value: 1 } },
  vertexShader: `
    varying vec3 vPos; varying vec3 vNormal; varying vec3 vView;
    void main() {
      vPos = position;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vNormal = normalize(normalMatrix * normal);
      vView = normalize(-mv.xyz);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    uniform vec3 color; uniform float time; uniform float power;
    varying vec3 vPos; varying vec3 vNormal; varying vec3 vView;
    float h(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
    float noise(vec3 p) {
      vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
                 mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z);
    }
    void main() {
      vec3 p = vPos * 2.6;
      float n = noise(p + time * 0.22) * 0.6 + noise(p * 2.7 - time * 0.3) * 0.3 + noise(p * 6.0 + time * 0.4) * 0.15;
      float facing = max(dot(vNormal, vView), 0.0);
      vec3 hot = mix(color, vec3(1.0, 0.97, 0.9), 0.55);
      vec3 c = mix(color * color * 0.55, color, smoothstep(0.2, 0.52, n));
      c = mix(c, hot, smoothstep(0.52, 0.8, n));
      c += hot * pow(facing, 3.0) * 0.22 + color * pow(1.0 - facing, 2.0) * 1.1;
      gl_FragColor = vec4(c * power, 1.0);
      #include <colorspace_fragment>
    }`,
});

const sprite = (map, color, opacity) => new THREE.Sprite(new THREE.SpriteMaterial({
  map, color, opacity, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
}));

const sphere = new THREE.SphereGeometry(1, 40, 28);
const hitSphere = new THREE.SphereGeometry(1, 10, 8);
const hitMaterial = new THREE.MeshBasicMaterial({ visible: false });
const circle = new THREE.BufferGeometry().setFromPoints(
  Array.from({ length: 160 }, (_, i) => new THREE.Vector3(Math.cos((i / 160) * TAU), 0, Math.sin((i / 160) * TAU))),
);
// The trail runs behind the planet; its colour fades to black, which is invisible when added.
const TRAIL = 48;
const trailGeometry = new THREE.BufferGeometry();
{
  const position = [];
  const color = [];
  for (let i = 0; i < TRAIL; i++) {
    const angle = (i / (TRAIL - 1)) * 1.15;
    position.push(Math.cos(angle), 0, Math.sin(angle));
    const k = (1 - i / (TRAIL - 1)) ** 1.6;
    color.push(k, k, k);
  }
  trailGeometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  trailGeometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
}

export class Universe {
  #systems = new Map();
  #bodies = new Map();
  #time = 0;
  #last = 0;
  #flight = null;
  #selected = null;
  #hovered = null;
  #waves = [];
  #insets = { left: 0, right: 0, top: 0, bottom: 0 };
  #still = matchMedia('(prefers-reduced-motion: reduce)');
  #followed = new THREE.Vector3();
  #visible = '';

  /** Throws when the browser has no WebGL; the page then works with its list alone. */
  constructor(canvas, labels, { onSession, onProject, onHover = () => {} }) {
    this.canvas = canvas;
    this.labels = labels;
    this.onSession = onSession;
    this.onProject = onProject;
    this.onHover = onHover;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    this.renderer.setClearColor('#05090d');
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(46, 1, 0.1, 3000);
    this.camera.position.set(0, 46, 76);
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.07, minDistance: 4, maxDistance: 420, maxPolarAngle: Math.PI * 0.86, zoomSpeed: 0.8, rotateSpeed: 0.6 });
    this.controls.addEventListener('start', () => { this.#flight = null; });
    this.reticle = sprite(reticleTexture, '#ffffff', 0.95);
    this.reticle.visible = false;
    this.scene.add(this.reticle);
    this.#sky();
    this.#pointer();
    new ResizeObserver(() => this.#resize()).observe(canvas);
    this.#resize();
    this.renderer.setAnimationLoop((now) => this.#frame(now));
  }

  #sky() {
    const random = randomFrom(20261227);
    this.sky = new THREE.Group();
    for (const [count, size, opacity] of [[2600, 1.3, 0.75], [420, 2.4, 0.95]]) {
      const position = [];
      const color = [];
      const tint = new THREE.Color();
      for (let i = 0; i < count; i++) {
        const band = random() < 0.45; // part of the stars form a galactic band
        const y = band ? (random() + random() - 1) * 0.22 : random() * 2 - 1;
        const a = random() * TAU;
        const r = Math.sqrt(Math.max(0, 1 - y * y));
        position.push(Math.cos(a) * r * 1200, y * 1200, Math.sin(a) * r * 1200);
        tint.setHSL(random() < 0.7 ? 0.56 : 0.09, 0.45, 0.55 + random() * 0.4);
        color.push(tint.r, tint.g, tint.b);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
      this.sky.add(new THREE.Points(geometry, new THREE.PointsMaterial({ size, sizeAttenuation: false, vertexColors: true, transparent: true, opacity, depthWrite: false })));
    }
    for (let i = 0; i < 16; i++) {
      const cloud = sprite(glowTexture, ['#12495a', '#0d3a55', '#5b3418', '#14504a'][i % 4], 0.2 + random() * 0.16);
      const a = random() * TAU;
      cloud.position.set(Math.cos(a) * 1000, (random() - 0.5) * 420, Math.sin(a) * 1000);
      cloud.scale.setScalar(500 + random() * 620);
      this.sky.add(cloud);
    }
    this.sky.rotation.z = 0.38;
    this.scene.add(this.sky);
  }

  /* Veri */

  #label(kind) {
    const node = document.createElement('button');
    node.type = 'button';
    node.tabIndex = -1; // the list offers the same targets to the keyboard
    node.className = `tag ${kind}`;
    this.labels.append(node);
    return node;
  }

  #makeSystem(project) {
    const { color } = project;
    const group = new THREE.Group();
    const random = randomFrom(hash(project.id));
    const plane = new THREE.Group(); // each system has its own tilt
    plane.rotation.set((random() - 0.5) * 0.5, random() * TAU, (random() - 0.5) * 0.5);
    const star = new THREE.Mesh(sphere, starMaterial(color));
    star.scale.setScalar(2);
    star.userData = { project: project.id };
    const glow = sprite(glowTexture, color, 0.8);
    glow.scale.setScalar(15);
    const orbits = new THREE.Group();
    plane.add(orbits);
    group.add(star, glow, plane);
    group.scale.setScalar(0.001);
    this.scene.add(group);
    const system = {
      id: project.id, group, plane, star, glow, orbits, color: new THREE.Color(color), label: this.#label('star'),
      target: new THREE.Vector3(), size: 0.001, shown: true, radius: 8, rings: '',
    };
    system.label.addEventListener('click', () => this.onProject(project.id));
    this.#systems.set(project.id, system);
    return system;
  }

  #makeBody(session) {
    const seed = hash(session.id);
    const texture = planetTexture(session.id, session.provider);
    const pivot = new THREE.Group();
    const mesh = new THREE.Mesh(sphere, planetMaterial(texture));
    mesh.rotation.z = ((seed % 100) / 100 - 0.5) * 0.8;
    const hit = new THREE.Mesh(hitSphere, hitMaterial);
    hit.userData = { session: session.id };
    const glow = sprite(glowTexture, '#ffffff', 0);
    const ring = sprite(ringTexture, '#ffffff', 0);
    const trail = new THREE.Line(trailGeometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    pivot.add(mesh, hit, glow, ring);
    const badge = document.createElement('span');
    badge.className = 'unread-badge';
    badge.textContent = 'Bitti';
    badge.hidden = true;
    const label = this.#label('planet');
    label.append(badge);
    const body = {
      id: session.id, pivot, mesh, hit, glow, ring, trail, texture, label,
      angle: (seed % 6283) / 1000, orbit: 0, height: 0, size: 0.5, grow: 0.001, speed: 0.1, status: null, moon: false, parent: null, badge,
    };
    body.label.addEventListener('click', () => this.onSession(session.id));
    body.label.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') this.#hover(session.id, e); });
    body.label.addEventListener('pointerleave', () => this.#hover(null));
    this.#bodies.set(session.id, body);
    return body;
  }

  #dropBody(body) {
    for (const part of [body.pivot, body.trail]) part.removeFromParent();
    body.mesh.material.dispose();
    body.glow.material.dispose();
    body.ring.material.dispose();
    body.trail.material.dispose();
    body.texture.dispose();
    body.label.remove();
    this.#bodies.delete(body.id);
    if (this.#hovered === body.id) this.#hover(null);
  }

  /** `filter` is a set of project ids; an empty set shows every project. */
  update(projects, filter) {
    const alive = new Set();
    const present = new Set(projects.map((p) => p.id));
    for (const project of projects) {
      const system = this.#systems.get(project.id) || this.#makeSystem(project);
      system.shown = !filter.size || filter.has(project.id);
      system.color.set(project.color);
      system.star.material.uniforms.color.value.copy(system.color);
      system.glow.material.color.copy(system.color);
      for (const line of system.orbits.children) line.material.color.copy(system.color);
      const running = project.sessions.filter((s) => s.status === 'running').length;
      system.label.textContent = running ? `${project.label} · ${running} çalışıyor` : project.label;
      const ids = new Set(project.sessions.map((s) => s.id));
      const planets = project.sessions
        .filter((s) => !ids.has(s.parentID))
        .sort((a, b) => b.live - a.live || b.updatedAt - a.updatedAt)
        .slice(0, MAX_PLANETS);
      // Orbits follow creation order, so a planet does not jump when its session becomes active.
      planets.sort((a, b) => b.startedAt - a.startedAt);
      let ring = 0;
      let used = 0;
      const rings = [];
      for (const session of planets) {
        if (used >= 3 + ring * 2) { ring++; used = 0; }
        used++;
        const orbit = 5.4 + ring * 2.7;
        if (!rings.includes(orbit)) rings.push(orbit);
        this.#place(session, system, null, orbit, alive, (used / (3 + ring * 2)) * TAU + ring * 0.9);
        this.#moons(session, project.sessions, system, alive);
      }
      system.radius = (rings.at(-1) || 4) + 2;
      const key = rings.join();
      if (key !== system.rings) {
        system.rings = key;
        for (const line of [...system.orbits.children]) { line.material.dispose(); line.removeFromParent(); }
        for (const orbit of rings) {
          const line = new THREE.LineLoop(circle, new THREE.LineBasicMaterial({ color: system.color, transparent: true, opacity: 0.17, depthWrite: false }));
          line.scale.setScalar(orbit);
          system.orbits.add(line);
        }
      }
    }
    for (const body of [...this.#bodies.values()]) if (!alive.has(body.id)) this.#dropBody(body);
    for (const system of [...this.#systems.values()]) {
      if (present.has(system.id)) continue;
      for (const line of system.orbits.children) line.material.dispose();
      system.star.material.dispose();
      system.glow.material.dispose();
      system.group.removeFromParent();
      system.label.remove();
      this.#systems.delete(system.id);
    }
    this.#layout();
  }

  #moons(parent, sessions, system, alive) {
    if (alive.size > 1500) return;
    sessions.filter((s) => s.parentID === parent.id).forEach((moon, i) => {
      const host = this.#bodies.get(parent.id);
      const runningOffset = moon.status === 'running' ? 0.55 : 0;
      this.#place(moon, system, host, host.size + 0.75 + (i % 4) * 0.42 + runningOffset, alive);
      this.#moons(moon, sessions, system, alive);
    });
  }

  #place(session, system, host, orbit, alive, angle = null) {
    alive.add(session.id);
    const fresh = !this.#bodies.has(session.id);
    const body = this.#bodies.get(session.id) || this.#makeBody(session);
    const seat = host ? host.pivot : system.plane;
    if (body.pivot.parent !== seat) seat.add(body.pivot, body.trail);
    if (angle !== null && body.orbit !== orbit) body.angle = angle; // spread over a ring on arrival
    Object.assign(body, { system, parent: host, moon: Boolean(host), orbit });
    body.height = host ? (((hash(session.id) % 5) - 2) * 0.14) : (((hash(session.id) % 9) - 4) * 0.28);
    body.size = host ? (session.status === 'running' ? 0.34 : 0.24) : Math.min(1.15, 0.42 + Math.log10(1 + session.tokens / 1000) * 0.15);
    const base = (host ? 0.9 : 0.42) / Math.sqrt(orbit / 5);
    body.speed = base * (session.status === 'running' ? 0.75 : session.status === 'waiting' ? 0.1 : session.status === 'done' ? 0.035 : 0.06);
    body.badge.hidden = !(session.alert === true || (session.alert === undefined && (session.unseen || session.status === 'waiting' || session.status === 'failed')));
    body.badge.textContent = session.status === 'waiting' ? 'Soru var' : session.status === 'failed' ? 'Hata' : 'Bitti';
    body.badge.className = `unread-badge ${session.status === 'waiting' ? 'waiting' : session.status === 'failed' ? 'failed' : 'done'}`;
    body.label.replaceChildren(body.badge, document.createTextNode(session.title));
    if (body.status !== session.status) {
      if (!fresh) this.#wave(body, STATUS_COLOR[session.status]);
      body.status = session.status;
      body.label.dataset.status = session.status;
      const color = new THREE.Color(STATUS_COLOR[session.status]);
      body.mesh.material.uniforms.rim.value.copy(color);
      body.mesh.material.uniforms.rimPower.value = { running: 1.5, waiting: 1.6, failed: 1.1, done: 1.4, idle: 0 }[session.status];
      body.glow.material.color.copy(color);
      body.ring.material.color.copy(color);
      body.trail.material.color.copy(color);
      body.trail.visible = session.status === 'running';
    }
  }

  /** A status change sends out one ring, so it is noticed from afar. */
  #wave(body, color) {
    if (this.#still.matches || !body.system?.shown) return;
    const ring = sprite(ringTexture, color, 0.9);
    body.pivot.add(ring);
    this.#waves.push({ ring, age: 0, size: body.size });
  }

  #layout() {
    const shown = [...this.#systems.values()].filter((s) => s.shown);
    // Biggest in the middle; the rest on a golden-angle spiral.
    shown.sort((a, b) => b.radius - a.radius || a.id.localeCompare(b.id));
    const placed = [];
    shown.forEach((system, i) => {
      if (!i) system.target.set(0, 0, 0);
      else {
        const angle = i * 2.39996;
        for (let r = shown[0].radius; ; r += 1.5) {
          system.target.set(Math.cos(angle) * r * 1.15, ((hash(system.id) % 9) - 4) * 0.8, Math.sin(angle) * r);
          if (placed.every((p) => Math.hypot(p.target.x - system.target.x, p.target.z - system.target.z) > p.radius + system.radius + 2)) break;
        }
      }
      placed.push(system);
      if (system.size < 0.01) system.group.position.copy(system.target);
    });
    const visible = shown.map((s) => `${s.id}:${s.radius}`).join('|');
    if (visible !== this.#visible) {
      this.#visible = visible;
      if (!this.#selected) this.fit();
    }
  }

  /* Kamera */

  setInsets(insets) {
    this.#insets = { ...this.#insets, ...insets };
    this.#resize();
  }

  #resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    const { left, right, top, bottom } = this.#insets;
    // Shifts the picture so its centre sits in the area the panels leave free.
    this.camera.setViewOffset(w, h, (right - left) / 2, (bottom - top) / 2, w, h);
    this.camera.updateProjectionMatrix();
    this.free = { w: Math.max(200, w - left - right), h: Math.max(160, h - top - bottom), W: w, H: h };
    if (!this.#selected) this.fit();
  }

  #fly(target, distance, direction = null) {
    const from = this.camera.position.clone().sub(this.controls.target);
    const to = (direction || from).clone().normalize().multiplyScalar(distance);
    this.#flight = { t: 0, target0: this.controls.target.clone(), target, offset0: from, offset1: to };
    if (this.#still.matches) this.#flight.t = 1;
  }

  /** Shows every project that passes the filter. */
  fit() {
    const shown = [...this.#systems.values()].filter((s) => s.shown);
    if (!shown.length) return;
    const box = new THREE.Box3();
    for (const s of shown) box.union(new THREE.Box3().setFromCenterAndSize(s.target, new THREE.Vector3(s.radius * 2, 2, s.radius * 2)));
    const center = box.getCenter(new THREE.Vector3());
    const half = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const { w, h, H } = this.free;
    const back = new THREE.Vector3(0, 0.68, 1).normalize();
    const up = new THREE.Vector3(0, back.z, -back.y);
    // The nearest distance at which the rim of every system lands inside the free area.
    let distance = 18;
    for (const s of shown) {
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        const p = new THREE.Vector3(Math.cos(a) * s.radius, 0, Math.sin(a) * s.radius).add(s.target).sub(center);
        const spread = Math.max(Math.abs(p.x) * (H / w), (Math.abs(p.dot(up)) + 1.5) * (H / h)) / half;
        distance = Math.max(distance, p.dot(back) + spread * 1.04);
      }
    }
    this.#fly(() => center, distance, back);
  }

  focusProject(id) {
    const system = this.#systems.get(id);
    if (!system) return;
    this.#selected = null;
    this.reticle.visible = false;
    this.#fly(() => system.star.getWorldPosition(new THREE.Vector3()), 13);
  }

  select(id) {
    this.#selected = this.#bodies.has(id) ? id : null;
    const body = this.#bodies.get(this.#selected);
    this.reticle.visible = Boolean(body);
    if (!body) return this.fit();
    this.#fly(() => body.pivot.getWorldPosition(new THREE.Vector3()), body.moon ? 7 : 12);
  }

  /* Fare */

  /** Tells the page which planet the mouse is on, once per change. */
  #hover(id, event = null) {
    if (this.#hovered === id) return;
    this.#hovered = id;
    this.onHover(id, event && { x: event.clientX, y: event.clientY });
  }

  #pointer() {
    const ray = new THREE.Raycaster();
    const point = new THREE.Vector2();
    const pick = (event) => {
      const box = this.canvas.getBoundingClientRect();
      point.set(((event.clientX - box.left) / box.width) * 2 - 1, -((event.clientY - box.top) / box.height) * 2 + 1);
      ray.setFromCamera(point, this.camera);
      const targets = [];
      for (const system of this.#systems.values()) if (system.shown) targets.push(system.star);
      for (const body of this.#bodies.values()) if (body.system.shown) targets.push(body.hit);
      const hits = ray.intersectObjects(targets, false);
      return (hits.find((x) => x.object.userData.session) || hits[0])?.object.userData || null;
    };
    let down = null;
    this.canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; this.#hover(null); });
    this.canvas.addEventListener('pointermove', (e) => {
      if (e.buttons) return;
      const found = pick(e);
      this.#hover(found?.session || null, e);
      this.canvas.classList.toggle('over', Boolean(found));
    });
    this.canvas.addEventListener('pointerleave', () => this.#hover(null));
    this.canvas.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
      const found = pick(e);
      if (found?.session) this.onSession(found.session);
      else if (found?.project) this.onProject(found.project);
    });
  }

  /* Çizim */

  #frame(now) {
    const dt = Math.min(0.05, (now - this.#last) / 1000 || 0);
    this.#last = now;
    const still = this.#still.matches;
    if (!still) this.#time += dt;
    const ease = still ? 1 : 1 - Math.exp(-dt * 4);
    const world = new THREE.Vector3();

    for (const system of this.#systems.values()) {
      system.size += ((system.shown ? 1 : 0.001) - system.size) * ease;
      system.group.visible = system.size > 0.01;
      system.group.scale.setScalar(system.size);
      system.group.position.lerp(system.target, ease);
      system.star.material.uniforms.time.value = this.#time;
      system.glow.material.opacity = 0.72 + Math.sin(this.#time * 0.9 + system.radius) * 0.06;
    }
    for (const body of this.#bodies.values()) {
      if (!body.system.group.visible) continue;
      if (!still) body.angle -= body.speed * dt;
      body.grow += (body.size - body.grow) * ease;
      const x = Math.cos(body.angle) * body.orbit;
      const z = Math.sin(body.angle) * body.orbit;
      body.pivot.position.set(x, body.height + Math.sin(body.angle * 1.7) * (body.moon ? 0.08 : 0.16), z);
      body.mesh.scale.setScalar(body.grow);
      body.mesh.rotation.y = this.#time * 0.25 + body.orbit;
      body.hit.scale.setScalar(body.grow + (body.moon ? 0.2 : 0.55));
      body.trail.scale.setScalar(body.orbit);
      body.trail.rotation.y = -body.angle;
      const uniforms = body.mesh.material.uniforms;
      uniforms.sun.value.copy(body.system.group.position);
      uniforms.sunColor.value.copy(body.system.color);
      const beat = still ? 0.5 : 0.5 + Math.sin(this.#time * (body.status === 'waiting' ? 3.4 : 2)) * 0.5;
      body.glow.scale.setScalar(body.grow * 5.6);
      body.glow.material.opacity = { running: 0.3 + beat * 0.16, waiting: 0.34 + beat * 0.3, failed: 0.2, done: 0.3, idle: 0 }[body.status];
      body.ring.scale.setScalar(body.grow * (3 + beat * 0.7));
      body.ring.material.opacity = body.status === 'waiting' ? 0.9 - beat * 0.45 : 0;
    }
    this.#waves = this.#waves.filter((wave) => {
      wave.age += dt / 1.5;
      wave.ring.scale.setScalar(wave.size * (2 + wave.age * 12));
      wave.ring.material.opacity = Math.max(0, 0.9 * (1 - wave.age));
      if (wave.age < 1 && wave.ring.parent?.parent) return true;
      wave.ring.removeFromParent();
      wave.ring.material.dispose();
      return false;
    });
    this.sky.rotation.y = this.#time * 0.003;
    this.scene.updateMatrixWorld();

    const chosen = this.#bodies.get(this.#selected);
    if (this.#flight) {
      const f = this.#flight;
      f.t = Math.min(1, f.t + dt / 1.3);
      const k = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
      const target = f.target();
      this.controls.target.lerpVectors(f.target0, target, k);
      this.camera.position.copy(this.controls.target).add(world.lerpVectors(f.offset0, f.offset1, k));
      this.#followed.copy(target);
      if (f.t === 1) this.#flight = null;
    } else if (chosen) {
      // Travel with the chosen planet while the user is free to look around it.
      chosen.pivot.getWorldPosition(world);
      const step = world.clone().sub(this.#followed);
      this.controls.target.add(step);
      this.camera.position.add(step);
      this.#followed.copy(world);
    }
    this.controls.update();
    if (chosen) {
      chosen.pivot.getWorldPosition(this.reticle.position);
      this.reticle.scale.setScalar(chosen.size * 3.6);
      this.reticle.material.rotation = this.#time * 0.4;
    } else if (this.#selected) this.select(null);
    this.sky.position.copy(this.camera.position);
    this.renderer.render(this.scene, this.camera);
    this.#drawLabels();
  }

  #drawLabels() {
    const point = new THREE.Vector3();
    const { W, H } = this.free;
    const { left, right, top, bottom } = this.#insets;
    const wanted = [];
    const add = (label, object, lift, rank) => {
      object.getWorldPosition(point);
      const distance = point.distanceTo(this.camera.position);
      const px = (lift / distance) * (H / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
      point.project(this.camera);
      wanted.push({ label, rank, x: (point.x + 1) / 2 * W, y: (1 - point.y) / 2 * H + px + 6, hidden: point.z > 1 });
    };
    for (const s of this.#systems.values()) {
      if (s.shown) add(s.label, s.star, 2.2 * s.size, 1);
      else s.label.hidden = true;
    }
    for (const b of this.#bodies.values()) {
      const rank = b.id === this.#hovered ? 5 : b.id === this.#selected ? 4 : b.status === 'waiting' ? 3 : b.status === 'done' ? 2.5 : b.status === 'running' ? 2 : 0;
      if (rank && b.system.shown) add(b.label, b.pivot, b.size * 1.3, rank);
      else b.label.hidden = true;
    }
    // Important labels first; one that would cover another stays hidden.
    const taken = [];
    for (const item of wanted.sort((a, b) => b.rank - a.rank)) {
      const { label, x, y } = item;
      label.hidden = false;
      const half = (label.cachedWidth && label.cachedText === label.textContent ? label.cachedWidth : label.offsetWidth) / 2;
      label.cachedWidth = half * 2;
      label.cachedText = label.textContent;
      const box = [x - half, y, x + half, y + 26];
      const out = item.hidden || box[0] < left || box[2] > W - right || y < top || box[3] > H - bottom;
      if (out || taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) {
        label.hidden = true;
        continue;
      }
      taken.push(box);
      label.style.transform = `translate(${Math.round(box[0])}px, ${Math.round(y)}px)`;
    }
  }
}
