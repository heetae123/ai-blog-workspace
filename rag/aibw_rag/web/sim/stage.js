// The dark room every simulation plays in: renderer, light, camera and the drawing loop.
import * as THREE from "../vendor/three/three.module.js";

const FIELD_OF_VIEW = 34;
const HALF = Math.tan(THREE.MathUtils.degToRad(FIELD_OF_VIEW / 2));
const MAX_FRAME = 0.05; // seconds; a longer pause must not make things jump
const CAMERA_RATE = 2.6;

export const stillness = window.matchMedia("(prefers-reduced-motion: reduce)");

/** How far a value moves towards its goal in `dt` seconds, whatever the frame rate. */
export const ease = (rate, dt) => (stillness.matches ? 1 : 1 - Math.exp(-rate * dt));

export function canDraw() {
  try {
    return Boolean(document.createElement("canvas").getContext("webgl2"));
  } catch (error) {
    return false;
  }
}

export class Stage {
  /** Without `picture` (no 3D on this computer) everything runs the same but nothing is drawn:
   * the steps, texts and numbers beside the stage need no picture. `onLost(lost)` is called when
   * the graphics card gives the picture up (it was reset, say) and when it is back. */
  constructor(host, picture = true, onLost = () => {}) {
    this.host = host;
    this.onLost = onLost;
    this.width = 1;
    this.height = 1;
    this.scene = new THREE.Scene();
    this.renderer = null;
    if (picture) this.#prepare();
    this.camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 200);

    // Where the camera is, where the step wants it, and what the hand adds to that.
    this.view = null;
    this.goal = { target: new THREE.Vector3(), width: 20, height: 12, azimuth: 0, elevation: 20 };
    this.hand = { azimuth: 0, elevation: 0, zoom: 1 };
    this.handNow = { ...this.hand };

    this.play = null; // the scene being played: { update(dt, time), and maybe tap(ray), over(ray) }
    this.pointer = null;
    this.time = 0;
    this.last = 0;
    this.frame = 0;
    this.running = false;
    this.calm = 0; // seconds without a camera move, for "settled"
    if (!picture) return;
    this.#listen();
    this.observer = new ResizeObserver(() => this.#resize());
    this.observer.observe(host);
    this.#resize();
  }

  /** This stage is over; another one takes its place. */
  close() {
    this.stop();
    this.observer?.disconnect();
    const { renderer } = this;
    this.renderer = null;
    if (!renderer) return;
    renderer.domElement.remove();
    renderer.dispose();
    renderer.forceContextLoss(); // a browser keeps only a few pictures at a time
  }

  #prepare() {
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.className = "sim-canvas";
    renderer.domElement.setAttribute("aria-hidden", "true");
    this.host.prepend(renderer.domElement);
    this.renderer = renderer;
    this.scene.background = backdrop();
    this.scene.environment = softboxes(renderer);
    this.scene.environmentIntensity = 0.5;
    renderer.domElement.addEventListener("webglcontextlost", () => {
      if (this.renderer) this.onLost(true);
    });
    renderer.domElement.addEventListener("webglcontextrestored", () => {
      if (!this.renderer) return; // too late, another stage was made
      this.scene.environment = softboxes(renderer); // the only picture that three.js cannot send again
      this.onLost(false);
    });
  }

  /** Move the camera so that `width` x `height` around `target` is in the picture. */
  look({ target, width, height, azimuth = 0, elevation = 20 }, snap = false) {
    this.goal = { target: new THREE.Vector3(...target), width, height, azimuth, elevation };
    if (snap || !this.view) this.view = { ...this.goal, target: this.goal.target.clone() };
  }

  resetHand() {
    this.hand = { azimuth: 0, elevation: 0, zoom: 1 };
  }

  turn(azimuth, elevation) {
    this.hand.azimuth = clamp(this.hand.azimuth + azimuth, -150, 150);
    this.hand.elevation = clamp(this.hand.elevation + elevation, -80, 80);
  }

  zoom(factor) {
    this.hand.zoom = clamp(this.hand.zoom * factor, 0.35, 1.8);
  }

  get moved() {
    return this.hand.azimuth !== 0 || this.hand.elevation !== 0 || this.hand.zoom !== 1;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const tick = (now) => {
      if (!this.running) return;
      this.frame = requestAnimationFrame(tick);
      const dt = Math.min((now - this.last) / 1000, MAX_FRAME);
      this.last = now;
      this.draw(dt);
    };
    this.frame = requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.frame);
  }

  draw(dt) {
    this.time += dt;
    this.#moveCamera(dt);
    if (this.play) this.play.update(dt, this.time);
    if (this.pointer) {
      this.renderer.domElement.classList.toggle("over", Boolean(this.play?.over?.(this.pointer)));
      this.pointer = null; // looked at once per move
    }
    this.renderer?.render(this.scene, this.camera);
  }

  #distance({ width, height }) {
    return Math.max(height / 2, width / 2 / this.camera.aspect) / HALF;
  }

  /** Send everything in the scene to the graphics card now, a little at a time, so that nothing
   * stutters when it first comes into view. */
  async warm() {
    if (!this.renderer || this.renderer.getContext().isContextLost()) return;
    const pictures = new Set();
    this.scene.traverse(({ material }) => {
      for (const one of [material].flat()) if (one?.map) pictures.add(one.map);
    });
    let sent = 0;
    for (const picture of pictures) {
      this.renderer.initTexture(picture);
      sent += 1;
      if (sent % 6 === 0) await new Promise((resolve) => setTimeout(resolve));
    }
    await this.renderer.compileAsync(this.scene, this.camera);
  }

  /** A place `share` of the way from what the step looks at to the eye, how to turn there to face
   * the eye, and how much height fits into the picture at that place. */
  facing(share) {
    const { target, azimuth, elevation } = this.goal;
    const distance = this.#distance(this.goal);
    const [up, round] = [elevation, azimuth].map(THREE.MathUtils.degToRad);
    const towards = new THREE.Vector3(Math.cos(up) * Math.sin(round), Math.sin(up), Math.cos(up) * Math.cos(round));
    const at = target.clone().addScaledVector(towards, distance * share);
    const height = distance * (1 - share) * HALF * 2;
    return { at: at.toArray(), turn: [-elevation, azimuth, 0], height: Math.min(height, height * this.camera.aspect * 1.2) };
  }

  #moveCamera(dt) {
    if (!this.view) return;
    const { view, goal, hand, handNow } = this;
    const step = ease(CAMERA_RATE, dt);
    const before = view.target.distanceTo(goal.target) + Math.abs(view.width - goal.width)
      + Math.abs(view.azimuth - goal.azimuth) / 10 + Math.abs(view.elevation - goal.elevation) / 10;
    view.target.lerp(goal.target, step);
    for (const key of ["width", "height", "azimuth", "elevation"]) view[key] += (goal[key] - view[key]) * step;
    const quick = ease(12, dt);
    for (const key of ["azimuth", "elevation", "zoom"]) handNow[key] += (hand[key] - handNow[key]) * quick;
    this.calm = before < 0.02 ? this.calm + dt : 0;

    const distance = this.#distance(view) * handNow.zoom;
    const up = THREE.MathUtils.degToRad(clamp(view.elevation + handNow.elevation, 3, 88));
    const round = THREE.MathUtils.degToRad(view.azimuth + handNow.azimuth);
    this.camera.position.set(
      view.target.x + distance * Math.cos(up) * Math.sin(round),
      view.target.y + distance * Math.sin(up),
      view.target.z + distance * Math.cos(up) * Math.cos(round),
    );
    this.camera.lookAt(view.target);
    this.camera.updateMatrixWorld();
  }

  /** The line from the eye through this point of the picture. */
  #ray(event) {
    const { left, top } = this.renderer.domElement.getBoundingClientRect();
    const point = new THREE.Vector2(
      ((event.clientX - left) / this.width) * 2 - 1,
      1 - ((event.clientY - top) / this.height) * 2,
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(point, this.camera);
    return ray;
  }

  #resize() {
    const { clientWidth: width, clientHeight: height } = this.host;
    if (!width || !height) return;
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  #listen() {
    const canvas = this.renderer.domElement;
    const fingers = new Map();
    let spread = 0;
    let travelled = 0; // pixels since the finger went down: a tap or a turn?
    const distance = () => {
      const [a, b] = [...fingers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    canvas.addEventListener("pointerdown", (event) => {
      canvas.setPointerCapture(event.pointerId);
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (fingers.size === 2) spread = distance();
      if (fingers.size === 1) travelled = 0;
      canvas.classList.add("held");
    });
    canvas.addEventListener("pointermove", (event) => {
      const finger = fingers.get(event.pointerId);
      if (!finger) {
        this.pointer = event.pointerType === "mouse" ? this.#ray(event) : null;
        return;
      }
      const dx = event.clientX - finger.x;
      const dy = event.clientY - finger.y;
      finger.x = event.clientX;
      finger.y = event.clientY;
      travelled += Math.abs(dx) + Math.abs(dy);
      if (fingers.size === 1) {
        this.turn(-dx * 0.3, dy * 0.3);
      } else if (fingers.size === 2) {
        const now = distance();
        this.zoom(spread / Math.max(now, 1));
        spread = now;
      }
    });
    const release = (event) => {
      fingers.delete(event.pointerId);
      if (fingers.size === 0) canvas.classList.remove("held");
    };
    canvas.addEventListener("pointerup", (event) => {
      if (fingers.size === 1 && travelled < 6 && event.button === 0) this.play?.tap?.(this.#ray(event));
      release(event);
    });
    canvas.addEventListener("pointerleave", () => {
      this.pointer = null;
    });
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      this.zoom(Math.exp(clamp(event.deltaY, -120, 120) * 0.0015));
    }, { passive: false });
  }
}

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function backdrop() {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ink = canvas.getContext("2d");
  ink.fillStyle = "#0a1020";
  ink.fillRect(0, 0, 512, 512);
  const glow = ink.createRadialGradient(256, 210, 20, 256, 250, 380);
  glow.addColorStop(0, "#2a3b5e");
  glow.addColorStop(0.55, "#152038");
  glow.addColorStop(1, "#0a1020");
  ink.fillStyle = glow;
  ink.fillRect(0, 0, 512, 512);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// What shiny things reflect: a dark room with a warm window above and a cool one at each side.
function softboxes(renderer) {
  const room = new THREE.Scene();
  const panel = (color, power, x, y, z, width, height) => {
    const light = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }),
    );
    light.position.set(x, y, z);
    light.lookAt(0, 0, 0);
    room.add(light);
  };
  room.background = new THREE.Color("#141c2e");
  panel("#ffe6c4", 9, 0, 9, 2, 9, 5);
  panel("#bcd4ff", 5, -9, 3, 5, 3, 8);
  panel("#bcd4ff", 4, 9, 3, 5, 3, 8);
  panel("#ffd9a8", 2, 0, 2, -10, 14, 3);
  const maker = new THREE.PMREMGenerator(renderer);
  const { texture } = maker.fromScene(room, 0.03);
  maker.dispose();
  room.traverse((node) => {
    if (node.isMesh) {
      node.geometry.dispose();
      node.material.dispose();
    }
  });
  return texture;
}

/** Free everything a finished scene put on the graphics card. */
export function dispose(root) {
  root.traverse((node) => {
    node.geometry?.dispose();
    for (const material of [node.material].flat()) {
      if (!material) continue;
      for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
      material.dispose();
    }
    if (node.isInstancedMesh || node.isLight) node.dispose(); // a light has the picture of its shadows
  });
  root.removeFromParent();
}
