// The things the scenes are made of: bulbs, wires, name tags, and values that glide to a goal.
import * as THREE from "../vendor/three/three.module.js";
import { ease, stillness } from "./stage.js";

export const FONT = '"Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
export const LAMP = "#ffb648";
// Colours for up to eight things that must be told apart, in this order (checked for the common
// kinds of colour blindness, on the dark stage and on the white panel).
export const HUES = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
export const OTHERS = "#a9825a"; // everything after the eighth, together

export function element(tag, className = "", text = undefined) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** One number per thing; `step` moves all of them a little towards their goals. */
export class Glide {
  constructor(count, start = 0) {
    this.now = new Float32Array(count).fill(start);
    this.goal = Float32Array.from(this.now);
  }

  aim(goalOf) {
    for (let i = 0; i < this.goal.length; i += 1) this.goal[i] = goalOf(i);
  }

  snap() {
    this.now.set(this.goal);
  }

  step(rate, dt) {
    const part = ease(rate, dt);
    for (let i = 0; i < this.now.length; i += 1) this.now[i] += (this.goal[i] - this.now[i]) * part;
  }
}

/* ---------- name tags: ordinary page text that follows a point of the scene ---------- */

const ROUND = [[0, -1], [0, 1], [1, 0], [-1, 0], [1, -1], [-1, -1], [1, 1], [-1, 1]];
const SIDES = [0, 16].flatMap((out) => ROUND.map((side) => [...side, out])); // close to the point, then farther out

export class Tags {
  constructor(stage) {
    this.stage = stage;
    this.layer = element("div", "sim-tags");
    stage.host.append(this.layer);
    this.items = [];
    this.point = new THREE.Vector3();
  }

  /** `loose` tags stand beside their point and step aside when they would cover each other. Those
   * loose "above" come back above it as soon as there is room; the others stay where they are well. */
  add(text, className, position, { tag = "span", loose = false } = {}) {
    const node = element(tag, `sim-tag ${className} off`, text);
    if (tag === "button") node.type = "button";
    this.layer.append(node);
    const item = { node, position: new THREE.Vector3(...position), shown: false, loose, side: 0, dx: 0, dy: -24, size: null, anchor: 50 };
    this.items.push(item);
    return item;
  }

  show(item, shown) {
    if (item.shown === shown) return;
    item.shown = shown;
    item.node.classList.toggle("off", !shown);
  }

  write(item, text) {
    if (item.node.textContent === text) return;
    item.node.textContent = text;
    item.size = null;
    item.anchor = text.includes("\n") ? 26 : 50; // a second line hangs below the first
  }

  update(dt = 1) {
    const { camera, width, height } = this.stage;
    const loose = [];
    for (const item of this.items) {
      if (!item.shown) continue;
      this.point.copy(item.position).project(camera);
      item.x = ((this.point.x + 1) / 2) * width;
      item.y = ((1 - this.point.y) / 2) * height;
      item.far = this.point.z;
      item.node.style.visibility = item.far < 1 ? "" : "hidden";
      if (item.loose) loose.push(item);
      else this.#put(item, 0, 0);
    }
    if (loose.length) this.#arrange(loose, dt);
  }

  #put({ node, x, y, anchor }, dx, dy) {
    node.style.transform = `translate(${(x + dx).toFixed(1)}px, ${(y + dy).toFixed(1)}px) translate(-50%, -${anchor}%)`;
  }

  #arrange(loose, dt) {
    const { width, height } = this.stage;
    const taken = loose.map(({ x, y }) => [x, y, 11, 11]); // the points themselves stay visible
    loose.sort((one, other) => one.far - other.far);
    for (const item of loose) {
      item.size ??= [item.node.offsetWidth / 2, item.node.offsetHeight / 2];
      const [w, h] = item.size;
      const place = ([right, down, out]) => [right * (w + 14 + out - Math.abs(down) * 6), down * (h + (right ? 8 : 15) + out)];
      /** How much of the text would lie on something else at this side, with room to spare, or
       * outside the picture. */
      const covered = (side, spare = -3) => {
        const [dx, dy] = place(side);
        const [middle, line] = [item.x + dx, item.y + dy];
        const cut = Math.max(w - middle, middle + w - width, 0) * h * 2 + Math.max(h - line, line + h - height, 0) * w * 2;
        return taken.reduce((sum, [x, y, tw, th]) => sum + Math.max(w + tw + spare - Math.abs(middle - x), 0) * Math.max(h + th + spare - Math.abs(line - y), 0), cut);
      };
      if (covered(SIDES[item.side]) > 0) {
        const all = SIDES.map((side) => covered(side));
        item.side = all.indexOf(Math.min(...all));
      } else {
        const better = item.loose === "above" ? 1 : ROUND.length;
        const back = item.side < better ? -1 : SIDES.slice(0, better).findIndex((side) => covered(side, 3) === 0);
        if (back >= 0) item.side = back; // there is room again
      }
      const [dx, dy] = place(SIDES[item.side]);
      taken.push([item.x + dx, item.y + dy, w, h]);
      const part = ease(9, dt);
      item.dx += (dx - item.dx) * part;
      item.dy += (dy - item.dy) * part;
      this.#put(item, item.dx, item.dy);
    }
  }

  dispose() {
    this.layer.remove();
  }
}

/* ---------- wires: bent tubes, all drawn at once, with a spark that can run along each ---------- */

const WIRE_VERTEX = `
attribute vec3 aFrom;
attribute vec3 aTo;
attribute vec3 aBend;
attribute vec3 aColor;
attribute vec4 aLook;   // radius, opacity, glow, how much of it is there yet (0 to 1)
attribute vec2 aSpark;  // where the spark is (0 to 1, outside: none), how bright
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vColor;
varying vec4 vLook;
varying vec2 vSpark;
varying float vAlong;
void main() {
  float t = (position.y + 0.5) * aLook.w;
  float u = 1.0 - t;
  vec3 middle = (aFrom + aTo) * 0.5 + aBend;
  vec3 pull = 2.0 * middle - 0.5 * (aFrom + aTo);
  vec3 center = u * u * aFrom + 2.0 * u * t * pull + t * t * aTo;
  vec3 ahead = normalize(2.0 * u * (pull - aFrom) + 2.0 * t * (aTo - pull) + vec3(1e-5));
  vec3 side = normalize(cross(abs(ahead.y) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0), ahead));
  vec3 around = side * position.x + cross(ahead, side) * position.z;
  float away = (t - aSpark.x) * 9.0;
  float radius = aLook.x + 0.035 * aSpark.y * exp(-away * away);
  vec4 view = modelViewMatrix * vec4(center + around * radius, 1.0);
  vNormal = normalMatrix * around;
  vView = -view.xyz;
  vColor = aColor;
  vLook = aLook;
  vSpark = aSpark;
  vAlong = t;
  gl_Position = projectionMatrix * view;
}`;

const WIRE_FRAGMENT = `
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vColor;
varying vec4 vLook;
varying vec2 vSpark;
varying float vAlong;
void main() {
  vec3 n = normalize(vNormal);
  float lit = 0.45 + 0.55 * max(dot(n, normalize(vec3(0.25, 0.85, 0.45))), 0.0);
  float shine = pow(max(dot(n, normalize(normalize(vView) + vec3(0.25, 0.85, 0.45))), 0.0), 24.0);
  float away = (vAlong - vSpark.x) * 9.0;
  float spark = vSpark.y * exp(-away * away);
  vec3 color = vColor * lit + shine * 0.25 + vColor * vLook.z + (vColor * 2.0 + vec3(0.9, 0.8, 0.6)) * spark;
  gl_FragColor = vec4(color, clamp(vLook.y + spark, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Wires {
  constructor(count, { segments = 14, sides = 7 } = {}) {
    const tube = new THREE.CylinderGeometry(1, 1, 1, sides, segments, true);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(tube.index);
    geometry.setAttribute("position", tube.getAttribute("position"));
    geometry.instanceCount = count;
    const values = (name, size) => {
      const attribute = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size);
      attribute.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(name, attribute);
      return attribute;
    };
    this.count = count;
    this.from = values("aFrom", 3);
    this.to = values("aTo", 3);
    this.bend = values("aBend", 3);
    this.color = values("aColor", 3);
    this.look = values("aLook", 4);
    this.spark = values("aSpark", 2);
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      vertexShader: WIRE_VERTEX,
      fragmentShader: WIRE_FRAGMENT,
      transparent: true,
      depthWrite: false,
    }));
    this.mesh.frustumCulled = false; // the shader moves it, three.js cannot know where to
    this.paint = new THREE.Color();
  }

  lay(i, from, to, bend = [0, 0, 0]) {
    this.from.setXYZ(i, ...from);
    this.to.setXYZ(i, ...to);
    this.bend.setXYZ(i, ...bend);
  }

  tint(i, color) {
    this.paint.set(color);
    this.color.setXYZ(i, this.paint.r, this.paint.g, this.paint.b);
  }

  draw(i, radius, opacity, glow = 0, grown = 1) {
    this.look.setXYZW(i, radius, opacity, glow, grown);
  }

  /** Spark at `at` (0 to 1) along wire `i`; `power` 0 puts it out. */
  flash(i, at, power) {
    this.spark.setXY(i, at, power);
  }

  commit() {
    for (const one of [this.from, this.to, this.bend, this.color, this.look, this.spark]) one.needsUpdate = true;
  }
}

/* ---------- light bulbs ---------- */

const outline = (points, detail) =>
  new THREE.SplineCurve(points.map(([x, y]) => new THREE.Vector2(x, y))).getPoints(detail);

const GLASS = outline([[0.15, 0], [0.17, 0.12], [0.27, 0.3], [0.37, 0.48], [0.4, 0.66], [0.35, 0.86], [0.2, 1.0], [0.001, 1.04]], 28);
const SOCKET = [[0.001, -0.34], [0.07, -0.34], [0.1, -0.28], [0.16, -0.25], [0.17, -0.21], [0.15, -0.18], [0.17, -0.15],
  [0.15, -0.12], [0.17, -0.09], [0.15, -0.06], [0.17, -0.03], [0.16, 0.02]].map(([x, y]) => new THREE.Vector2(x, y));
const HEART = 0.6; // where the filament is

const GLASS_VERTEX = `
attribute vec4 aLight; // its colour, how bright
varying vec3 vNormal;
varying vec3 vView;
varying vec4 vLight;
void main() {
  vec4 view = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  vNormal = normalMatrix * mat3(instanceMatrix) * normal;
  vView = -view.xyz;
  vLight = aLight;
  gl_Position = projectionMatrix * view;
}`;

const GLASS_FRAGMENT = `
varying vec3 vNormal;
varying vec3 vView;
varying vec4 vLight;
void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(vView);
  float facing = abs(dot(n, v));
  vec3 mirror = reflect(-v, n);
  float window = smoothstep(0.90, 0.97, dot(mirror, normalize(vec3(-0.6, 0.55, 0.6))))
    + 0.35 * smoothstep(0.93, 0.98, dot(mirror, normalize(vec3(0.75, 0.2, 0.6))));
  vec3 color = vec3(0.55, 0.7, 1.0) * (0.03 + 0.55 * pow(1.0 - facing, 2.4)) + vec3(0.8, 0.9, 1.0) * window * 0.5;
  color += vLight.rgb * vLight.a * (0.3 + 1.1 * pow(facing, 1.8));
  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The wire inside: up one leg, along a coil, down the other leg. Only the coil glows fully. */
class Filament extends THREE.Curve {
  getPoint(t, target = new THREE.Vector3()) {
    if (t < 0.2) return target.set(-0.05 - 0.09 * (t / 0.2), 0.02 + (HEART - 0.02) * (t / 0.2), 0);
    if (t > 0.8) return target.set(0.05 + 0.09 * ((1 - t) / 0.2), 0.02 + (HEART - 0.02) * ((1 - t) / 0.2), 0);
    const part = (t - 0.2) / 0.6;
    const round = part * Math.PI * 14;
    const wide = 0.035 * Math.min(part * 12, (1 - part) * 12, 1);
    return target.set(-0.14 + 0.28 * part, HEART + 0.05 * Math.sin(part * Math.PI) + wide * Math.sin(round), wide * Math.cos(round));
  }
}

function filament() {
  const geometry = new THREE.TubeGeometry(new Filament(), 150, 0.012, 5);
  const position = geometry.getAttribute("position");
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) colors.fill(position.getY(i) > HEART - 0.05 ? 1 : 0.12, i * 3, i * 3 + 3);
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geometry;
}

export class Bulbs {
  /** `places`: [x, y, z] of each bulb's neck. Brightness 0 is off, 1 is fully on. */
  constructor(places, scale, colorOf = () => LAMP) {
    const count = places.length;
    this.places = places;
    this.group = new THREE.Group();
    this.light = new Glide(count);
    this.colors = places.map((_, i) => new THREE.Color(colorOf(i)));
    const glass = new THREE.LatheGeometry(GLASS, 28);
    this.shine = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
    this.shine.setUsage(THREE.DynamicDrawUsage);
    glass.setAttribute("aLight", this.shine);
    this.glass = new THREE.InstancedMesh(glass, new THREE.ShaderMaterial({
      vertexShader: GLASS_VERTEX, fragmentShader: GLASS_FRAGMENT, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }), count);
    this.socket = new THREE.InstancedMesh(
      new THREE.LatheGeometry(SOCKET, 20),
      new THREE.MeshStandardMaterial({ color: "#d8c193", roughness: 0.3, metalness: 0.9, envMapIntensity: 2 }),
      count,
    );
    this.thread = new THREE.InstancedMesh(filament(), new THREE.MeshBasicMaterial({ vertexColors: true }), count);
    this.halo = halo(places.map(([x, y, z]) => [x, y + HEART * scale, z]), scale * 5.2);
    this.glass.renderOrder = 2;
    this.halo.renderOrder = 3;
    const at = new THREE.Matrix4();
    places.forEach(([x, y, z], i) => {
      at.makeScale(scale, scale, scale).setPosition(x, y, z);
      for (const mesh of [this.glass, this.socket, this.thread]) mesh.setMatrixAt(i, at);
    });
    this.group.add(this.socket, this.thread, this.glass, this.halo);
    this.paint = new THREE.Color();
    this.update(0);
  }

  update(dt, rate = 7) {
    this.light.step(rate, dt);
    const glow = this.halo.geometry.getAttribute("color");
    this.colors.forEach((color, i) => {
      const light = this.light.now[i];
      this.paint.copy(color).multiplyScalar(light * 6).addScalar(0.035 + light * light * 1.5);
      this.thread.setColorAt(i, this.paint);
      this.paint.copy(color).multiplyScalar(light * 1.3);
      glow.setXYZ(i, this.paint.r, this.paint.g, this.paint.b);
      this.shine.setXYZW(i, color.r, color.g, color.b, light * 0.6);
    });
    this.thread.instanceColor.needsUpdate = true;
    this.shine.needsUpdate = true;
    glow.needsUpdate = true;
  }
}

/** Soft light around points; `color` per point, black shows nothing. */
export function halo(places, size) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(places.flat(), 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(places.length * 3), 3));
  const points = new THREE.Points(geometry, new THREE.PointsMaterial({
    size, map: glowTexture(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  points.frustumCulled = false;
  return points;
}

/** A round picture that is white in the middle and fades out: [distance from the middle, strength]. */
function spot(stops, dark = "0,0,0") {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ink = canvas.getContext("2d");
  const glow = ink.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (const [at, strength] of stops) glow.addColorStop(at, `rgba(255,255,255,${strength})`);
  ink.fillStyle = `rgb(${dark})`;
  ink.fillRect(0, 0, 256, 256);
  ink.fillStyle = glow;
  ink.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(canvas);
}

const glowTexture = () => spot([[0, 0.9], [0.06, 0.5], [0.14, 0.22], [0.3, 0.09], [0.55, 0.025], [1, 0]]);

/** A polished floor that fades into the dark. */
export function floor(size, y, color = "#26345a") {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshStandardMaterial({
      color, roughness: 0.42, metalness: 0.25, transparent: true, depthWrite: false,
      alphaMap: spot([[0, 0.95], [0.45, 0.8], [0.75, 0.3], [1, 0]]),
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = y;
  mesh.receiveShadow = true;
  mesh.renderOrder = -1;
  return mesh;
}

/* ---------- things that travel ---------- */

const smooth = (t) => t * t * (3 - 2 * t);
const UP = new THREE.Vector3(0, 1, 0);

/** Moves one object to where a step wants it: after a short wait, in a set time, maybe in an arc. */
export class Mover {
  /** Nothing is seen of it until it is sent somewhere. */
  constructor(node) {
    this.node = node;
    this.from = { at: new THREE.Vector3(), turn: new THREE.Quaternion(), size: 0 };
    this.goal = { at: new THREE.Vector3(), turn: new THREE.Quaternion(), size: 0 };
    this.t = 1;
    this.time = 1;
    this.lift = 0;
    this.#show(1);
  }

  /** `turn` in degrees around x, y and z. */
  to(at, { turn = [0, 0, 0], size = 1, wait = 0, time = 0.9, lift = 0 } = {}) {
    const { node, from, goal } = this;
    const [x, y, z] = turn.map(THREE.MathUtils.degToRad);
    const wanted = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, "YXZ"));
    const there = goal.at.distanceTo(new THREE.Vector3(...at)) < 1e-4 && Math.abs(goal.turn.dot(wanted)) > 0.99999
      && Math.abs(goal.size - size) < 1e-4;
    if (there) return;
    from.at.copy(node.position);
    from.turn.copy(node.quaternion);
    from.size = node.scale.x;
    goal.at.set(...at);
    goal.turn.copy(wanted);
    goal.size = size;
    this.time = time;
    this.lift = lift;
    this.t = -wait / time;
  }

  finish() {
    this.t = 1;
    this.#show(1);
  }

  step(dt) {
    if (this.t >= 1) return;
    this.t = stillness.matches ? 1 : Math.min(1, this.t + dt / this.time);
    this.#show(smooth(Math.max(this.t, 0)));
  }

  #show(part) {
    const { node, from, goal } = this;
    node.position.lerpVectors(from.at, goal.at, part).addScaledVector(UP, this.lift * Math.sin(Math.PI * part));
    node.quaternion.slerpQuaternions(from.turn, goal.turn, part);
    const size = from.size + (goal.size - from.size) * part;
    node.scale.setScalar(Math.max(size, 1e-4));
    node.visible = size > 0.002;
  }
}

/* ---------- paper with real text on it ---------- */

const isHeading = (line, before) => line.length > 0 && line.length <= 24 && !before.trim() && !/[.!?。…:,]$/.test(line);

// Widths grow evenly with the size of the letters, so every word is measured once, at 100 pixels.
const measured = new Map();

function widthOf(ink, word, bold) {
  const key = (bold ? "b" : "n") + word;
  let width = measured.get(key);
  if (width === undefined) {
    ink.font = `${bold ? 700 : 400} 100px ${FONT}`;
    width = ink.measureText(word).width / 100;
    if (measured.size > 20000) measured.clear();
    measured.set(key, width);
  }
  return width;
}

/** Break `text` into lines no wider than `width` (in letter sizes), at spaces if possible. */
function breakLines(ink, text, width) {
  const lines = [];
  let start = 0;
  let before = "";
  for (const raw of text.split("\n")) {
    const heading = isHeading(raw, before);
    if (!raw.trim()) lines.push({ start, end: start, blank: true });
    const space = widthOf(ink, " ", heading);
    let line = null; // from, to, width
    let at = 0;
    const close = () => {
      if (line) lines.push({ start: start + line.from, end: start + line.to, heading });
      line = null;
    };
    for (const word of raw.trim() ? raw.split(" ") : []) {
      const wide = word ? widthOf(ink, word, heading) : 0;
      if (line && line.wide + space + wide > width) close();
      if (line) {
        line.wide += space + wide;
        line.to = at + word.length;
      } else if (word && wide <= width) {
        const lead = raw.slice(0, at).trim() || at * space + wide > width ? 0 : at; // code is indented
        line = { from: at - lead, to: at + word.length, wide: lead * space + wide };
      } else if (word) {
        for (let from = at; from < at + word.length; ) { // one word that is wider than the paper
          let to = from + 1;
          while (to < at + word.length && widthOf(ink, text.slice(start + from, start + to + 1), heading) <= width) to += 1;
          if (/[\udc00-\udfff]/.test(text[start + to] ?? "")) to += to - from > 1 ? -1 : 1; // never through the middle of an emoji
          line = { from, to, wide: widthOf(ink, text.slice(start + from, start + to), heading) };
          if (to < at + word.length) close();
          from = to;
        }
      }
      at += word.length + 1;
    }
    close();
    start += raw.length + 1;
    before = raw;
  }
  return lines;
}

/** Print `text` on a sheet of `width` x `height` pixels, as large as fits. `boxes(from, to)` tells
 * where those characters stand: [left, top, right, bottom] for every line they are on. */
export function print(text, { width, height, margin = width * 0.07, size = 40, least = 12, color = "#2b2721", paper = "#fdfaf1", head = 0 }) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ink = canvas.getContext("2d");
  const top = margin + head;
  let lines;
  for (; ; size -= 2) {
    lines = breakLines(ink, text, (width - 2 * margin) / size);
    const tall = lines.reduce((sum, { blank }) => sum + (blank ? 0.45 : 1) * size * 1.5, 0);
    if (size - 2 < least || tall <= height - top - margin) break;
  }
  const [font, bold, step] = [`${size}px ${FONT}`, `700 ${size}px ${FONT}`, size * 1.5];
  ink.fillStyle = paper;
  ink.fillRect(0, 0, width, height);
  ink.fillStyle = color;
  ink.textBaseline = "middle";
  let y = top;
  const shown = [];
  for (const line of lines) {
    if (line.blank) {
      y += step * 0.45;
      continue;
    }
    if (y + step > height - margin * 0.6) break;
    ink.font = line.heading ? bold : font;
    ink.fillText(text.slice(line.start, line.end), margin, y + step / 2);
    // Twice, a little fatter in both directions: thin letters fade when the sheet is far away.
    if (!line.heading) ink.fillText(text.slice(line.start, line.end), margin + size * 0.03, y + step / 2 + size * 0.03);
    shown.push({ ...line, y });
    y += step;
  }
  const boxes = (from, to) => shown.filter(({ start, end }) => from < end && to > start).map((line) => {
    ink.font = line.heading ? bold : font;
    const left = ink.measureText(text.slice(line.start, Math.max(from, line.start))).width;
    const right = ink.measureText(text.slice(line.start, Math.min(to, line.end))).width;
    return [margin + left, line.y + step * 0.1, margin + right, line.y + step * 0.94];
  });
  return { canvas, ink, boxes, width, height };
}

export function pictureOf(canvas) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** A sheet (`width` x `height` units) that shows a printed page; it lies in its own x-y plane. */
export function sheet(page, width, height, { thick = 0.02, edge = "#efe8d8" } = {}) {
  const side = new THREE.MeshStandardMaterial({ color: edge, roughness: 0.9 });
  const front = new THREE.MeshStandardMaterial({ map: pictureOf(page.canvas), roughness: 0.82, envMapIntensity: 0.7 });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, thick), [side, side, side, side, front, side]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.front = front;
  mesh.userData.thick = thick;
  return mesh;
}

/** Strokes of a highlighter on a sheet; `draw(part)` draws them from left to right (0 to 1). */
export class Strokes {
  constructor(strokes, page, width, height, lift) {
    this.strokes = strokes.map(({ box: [left, top, right, bottom], color, from = 0, till = 1 }) => ({
      x: (left / page.width - 0.5) * width,
      y: (0.5 - (top + bottom) / 2 / page.height) * height,
      wide: ((right - left) / page.width) * width,
      tall: ((bottom - top) / page.height) * height,
      color, from, till,
    }));
    this.lift = lift;
    this.mesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1).translate(0.5, 0, 0),
      new THREE.MeshBasicMaterial({
        transparent: true, depthWrite: false, toneMapped: false,
        blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor,
      }),
      Math.max(this.strokes.length, 1),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    const paint = new THREE.Color();
    this.strokes.forEach(({ color }, i) => this.mesh.setColorAt(i, paint.set(color)));
    this.part = -1;
    this.draw(0);
  }

  draw(part) {
    if (part === this.part) return;
    this.part = part;
    this.mesh.visible = part > 0.001 && this.strokes.length > 0;
    const at = new THREE.Matrix4();
    this.strokes.forEach(({ x, y, wide, tall, from, till }, i) => {
      const own = Math.min(Math.max((part - from) / (till - from), 0), 1);
      at.makeScale(Math.max(wide * own, 1e-5), tall, 1).setPosition(x, y, this.lift);
      this.mesh.setMatrixAt(i, at);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** What a highlighter pen of this colour leaves on paper. */
export function tint(color, strength = 0.55) {
  return `#${new THREE.Color(color).lerp(new THREE.Color("#ffffff"), 1 - strength).getHexString()}`;
}

/* ---------- a desk with a lamp ---------- */

function chance(seed) {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

export function woodPicture(planks = 5, base = [126, 84, 52]) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1024;
  const ink = canvas.getContext("2d");
  const next = chance(11);
  const tall = 1024 / planks;
  for (let plank = 0; plank < planks; plank += 1) {
    const shade = 0.88 + next() * 0.24;
    ink.save();
    ink.beginPath();
    ink.rect(0, plank * tall, 1024, tall);
    ink.clip();
    ink.fillStyle = `rgb(${base.map((part) => Math.round(part * shade)).join(",")})`;
    ink.fillRect(0, plank * tall, 1024, tall);
    for (let line = 0; line < 90; line += 1) {
      const y = (plank + next()) * tall;
      const bow = (next() - 0.5) * 26;
      ink.strokeStyle = next() > 0.35 ? `rgba(52,30,14,${0.05 + next() * 0.16})` : `rgba(226,176,122,${0.04 + next() * 0.09})`;
      ink.lineWidth = 0.6 + next() * 2.4;
      ink.beginPath();
      ink.moveTo(-10, y);
      ink.bezierCurveTo(300, y + bow, 700, y - bow, 1034, y + (next() - 0.5) * 12);
      ink.stroke();
    }
    ink.fillStyle = "rgba(24,13,6,0.55)";
    ink.fillRect(0, (plank + 1) * tall - 2.5, 1024, 2.5);
    ink.restore();
  }
  return pictureOf(canvas);
}

/** A wooden desk whose top is at height 0, lit by a lamp that stands on its back left corner. */
export function desk(width, depth) {
  const group = new THREE.Group();
  const solid = (mesh) => {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const top = new THREE.MeshStandardMaterial({ map: woodPicture(), roughness: 0.5, metalness: 0.02, envMapIntensity: 0.8 });
  const side = new THREE.MeshStandardMaterial({ color: "#5d3c24", roughness: 0.6 });
  solid(new THREE.Mesh(new THREE.BoxGeometry(width, 0.5, depth), [side, side, top, side, side, side])).position.y = -0.25;
  for (const x of [-1, 1]) {
    for (const z of [-1, 1]) {
      solid(new THREE.Mesh(new THREE.BoxGeometry(0.6, 8, 0.6), side)).position.set(x * (width / 2 - 0.6), -4.4, z * (depth / 2 - 0.6));
    }
  }
  group.add(floor(90, -8.4, "#1f2b4a"));

  const [x, z] = [-width / 2 + 1, -depth / 2 + 0.9];
  const enamel = new THREE.MeshStandardMaterial({ color: "#1f6f63", roughness: 0.28, metalness: 0.35, side: THREE.DoubleSide });
  const metal = new THREE.MeshStandardMaterial({ color: "#c9ced8", roughness: 0.25, metalness: 0.95 });
  const rod = (from, to) => {
    const [a, b] = [new THREE.Vector3(...from), new THREE.Vector3(...to)];
    const mesh = solid(new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, a.distanceTo(b), 14), metal));
    mesh.position.lerpVectors(a, b, 0.5);
    mesh.quaternion.setFromUnitVectors(UP, b.sub(a).normalize());
  };
  solid(new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.85, 0.16, 40), enamel)).position.set(x, 0.08, z);
  const elbow = [x - 0.3, 3.4, z - 0.2];
  const head = [x + 1.5, 5.3, z + 0.7];
  rod([x, 0.1, z], elbow);
  rod(elbow, head);
  const profile = [[0.16, 0.5], [0.22, 0.42], [0.36, 0.3], [0.62, 0.02], [0.8, -0.3], [0.84, -0.36]].map(([r, h]) => new THREE.Vector2(r, h));
  const shade = solid(new THREE.Mesh(new THREE.LatheGeometry(profile, 40), enamel));
  shade.position.set(...head);
  shade.rotation.set(0.35, 0, 0.5);
  shade.castShadow = false;
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.26, 24, 16), new THREE.MeshBasicMaterial({ color: new THREE.Color("#ffdf9e").multiplyScalar(4) }));
  bulb.position.set(head[0] + 0.04, head[1] - 0.12, head[2] + 0.04);
  group.add(bulb);
  const glow = halo([[bulb.position.x, bulb.position.y - 0.1, bulb.position.z]], 4.5);
  glow.geometry.getAttribute("color").setXYZ(0, 1, 0.72, 0.38);
  group.add(glow);

  const lamp = new THREE.SpotLight("#ffd9a6", 430, 0, 0.98, 0.8, 1.75);
  lamp.position.set(-width * 0.28, 13, -depth * 0.12);
  lamp.target.position.set(width * 0.02, 0, depth * 0.08);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(2048, 2048);
  lamp.shadow.bias = -0.0004;
  lamp.shadow.normalBias = 0.02;
  lamp.shadow.camera.near = 3;
  lamp.shadow.camera.far = 32;
  const front = new THREE.DirectionalLight("#fff3e2", 1.7); // for what stands up and faces the reader
  front.position.set(2, 5, 20);
  group.add(lamp, lamp.target, front, new THREE.HemisphereLight("#a9bbe6", "#3a2c22", 0.8));
  return group;
}
