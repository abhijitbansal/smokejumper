import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  InstancedBufferAttribute,
  InstancedMesh,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  Mesh,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { clamp, easeOutCubic, lerp, range } from '../lib/math';
import { CAMERA_KEYS, buildField } from './layout';

/** The ground colour of the page, as linear-ish floats for the shaders. Keep in step with --ground in tokens.css. */
const GROUND = new Color('#0b0715');

const RAMP = /* glsl */ `
vec3 ramp(float t) {
  vec3 c0 = vec3(0.16, 0.10, 0.35);
  vec3 c1 = vec3(0.69, 0.16, 0.45);
  vec3 c2 = vec3(1.00, 0.50, 0.38);
  vec3 c3 = vec3(1.00, 0.78, 0.34);
  vec3 c4 = vec3(1.00, 0.95, 0.88);
  t = clamp(t, 0.0, 1.0) * 4.0;
  if (t < 1.0) return mix(c0, c1, t);
  if (t < 2.0) return mix(c1, c2, t - 1.0);
  if (t < 3.0) return mix(c2, c3, t - 2.0);
  return mix(c3, c4, t - 3.0);
}
`;

const PLATE_VERT = /* glsl */ `
attribute vec2 aSize;
attribute vec2 aSpot;
attribute float aHeat;
attribute float aSeed;
varying vec3 vWorld;
varying vec2 vCenter;
varying vec2 vSize;
varying vec2 vSpot;
varying float vHeat;
varying float vSeed;
varying float vTop;
void main() {
  vSize = aSize;
  vSpot = aSpot;
  vHeat = aHeat;
  vSeed = aSeed;
  vTop = step(0.5, normal.y);
  vCenter = instanceMatrix[3].xz;
  vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const PLATE_FRAG = /* glsl */ `
uniform float uTime;
uniform float uScanZ;
uniform float uBeam;
uniform float uHeat;
uniform float uFog;
uniform vec3 uGround;
uniform vec3 uCam;
varying vec3 vWorld;
varying vec2 vCenter;
varying vec2 vSize;
varying vec2 vSpot;
varying float vHeat;
varying float vSeed;
varying float vTop;
${RAMP}
void main() {
  vec2 local = vWorld.xz - vCenter;
  vec2 hs = vSize * 0.5;
  float edge = min(hs.x - abs(local.x), hs.y - abs(local.y));
  float line = 1.0 - smoothstep(0.0, 0.035, edge);
  float checked = 1.0 - smoothstep(uScanZ - 0.4, uScanZ + 0.05, vWorld.z);
  float beam = exp(-pow((vWorld.z - uScanZ) * 2.6, 2.0));

  vec3 col = vec3(0.050, 0.036, 0.115);
  col += step(0.5, fract(vWorld.z * 16.0)) * 0.016 * vec3(0.5, 0.4, 1.0);
  col += checked * vec3(0.03, 0.026, 0.065);
  vec3 border = mix(vec3(0.26, 0.22, 0.55), vec3(0.80, 0.76, 0.97), checked);
  col = mix(col, border, line * (0.5 + 0.5 * vTop));
  col += beam * uBeam * vec3(0.55, 0.30, 0.55) * 0.55;

  vec2 q = local - vSpot;
  float r = vHeat > 1.5 ? 0.30 : 0.21;
  float g = exp(-dot(q, q) / (r * r));
  float pulse = 0.88 + 0.12 * sin(uTime * 2.6 + vSeed * 6.2831);
  float t = g * min(vHeat, 1.1) * uHeat * checked * pulse;
  col += ramp(t) * t * 0.95;

  float d = length(vWorld - uCam);
  float f = 1.0 - exp(-pow(d * uFog, 2.0));
  col = mix(col, uGround, f);
  gl_FragColor = vec4(col, 1.0);
}
`;

const GROUND_VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const GROUND_FRAG = /* glsl */ `
uniform float uScanZ;
uniform float uBeam;
uniform float uFocus;
uniform float uFog;
uniform vec2 uHero;
uniform vec3 uGround;
uniform vec3 uCam;
varying vec3 vWorld;
void main() {
  vec2 gp = vWorld.xz;
  vec2 w = max(fwidth(gp), vec2(0.0001));
  vec2 g1 = abs(fract(gp - 0.5) - 0.5) / w;
  float l1 = 1.0 - min(min(g1.x, g1.y), 1.0);
  vec2 g5 = abs(fract(gp / 5.0 - 0.5) - 0.5) / (w / 5.0);
  float l5 = 1.0 - min(min(g5.x, g5.y), 1.0);
  vec3 col = uGround + vec3(0.03, 0.02, 0.08) * l1 + vec3(0.07, 0.05, 0.17) * l5;

  float beam = exp(-pow((gp.y - uScanZ) * 2.0, 2.0));
  col += vec3(0.95, 0.45, 0.55) * beam * uBeam * 0.22;

  vec2 hp = gp - uHero;
  float rr = length(hp);
  float R = mix(2.2, 0.62, uFocus);
  float ring = 1.0 - smoothstep(0.0, 0.025 + 0.01 * R, abs(rr - R));
  float ticks = step(0.5, fract(atan(hp.y, hp.x) * 4.0 / 3.14159265)) ;
  col += vec3(1.0, 0.52, 0.40) * ring * (0.5 + 0.5 * ticks) * uFocus * 0.95;
  float hair = (1.0 - smoothstep(0.0, 0.012, min(abs(hp.x), abs(hp.y)))) * smoothstep(1.4, 0.7, rr) * smoothstep(0.35, 0.55, rr);
  col += vec3(1.0, 0.52, 0.40) * hair * uFocus * 0.6;

  float d = length(vWorld - uCam);
  float f = 1.0 - exp(-pow(d * uFog, 2.0));
  col = mix(col, uGround, f);
  gl_FragColor = vec4(col, 1.0);
}
`;

const EMBER_VERT = /* glsl */ `
attribute float aPhase;
attribute vec3 aMotion;
attribute float aStrength;
uniform float uTime;
uniform float uHeat;
uniform float uScale;
uniform float uPx;
uniform float uScanZ;
varying float vLife;
varying float vAlpha;
void main() {
  float t = fract(uTime * 0.11 * (0.7 + aPhase * 0.6) + aPhase * 7.0);
  vec3 p = position;
  p.y += 0.05 + t * aMotion.z;
  p.x += aMotion.x * t + sin(t * 9.0 + aPhase * 40.0) * 0.05;
  p.z += aMotion.y * t + cos(t * 7.0 + aPhase * 30.0) * 0.05;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float checked = 1.0 - smoothstep(uScanZ - 0.4, uScanZ + 0.05, position.z);
  vLife = t;
  vAlpha = (1.0 - t) * smoothstep(0.0, 0.08, t) * uHeat * checked * aStrength;
  gl_PointSize = (0.06 + 0.1 * aPhase * (1.0 - t)) * uScale * uPx / max(0.1, -mv.z);
}
`;

const EMBER_FRAG = /* glsl */ `
varying float vLife;
varying float vAlpha;
${RAMP}
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d);
  a *= a;
  gl_FragColor = vec4(ramp(1.0 - vLife * 0.75) * 1.5, a * vAlpha);
}
`;

export type Thermal = {
  /** Place the camera and the beats for scroll progress p (0..1). */
  setProgress(p: number): void;
  /** Draw one frame. seconds drives the ambient glow; pass a fixed number under reduced motion. */
  render(seconds: number): void;
  resize(): void;
  dispose(): void;
};

export type ThermalOptions = { canvas: HTMLCanvasElement; reduced: boolean };

/** Throws when WebGL is not available; the caller then shows the still poster. */
export function createThermal({ canvas, reduced }: ThermalOptions): Thermal {
  const small = Math.min(window.innerWidth, window.innerHeight) < 600;
  const renderer = new WebGLRenderer({ canvas, antialias: !small, alpha: false, powerPreference: 'high-performance' });
  renderer.setClearColor(GROUND, 1);
  const dpr = Math.min(window.devicePixelRatio || 1, small ? 1.5 : 2);
  renderer.setPixelRatio(dpr);

  const scene = new Scene();
  const camera = new PerspectiveCamera(38, 1, 0.05, 140);
  const { plates, spots } = buildField();
  const hero = spots.find((s) => s.heat > 1.5);
  if (!hero) throw new Error('thermal: no hero spot');

  const shared = {
    uTime: { value: 0 },
    uScanZ: { value: -14 },
    uBeam: { value: 0 },
    uHeat: { value: 0 },
    uFocus: { value: 0 },
    uFog: { value: 0.0115 },
    // the shaders write display values straight to the canvas, so this is sRGB: #0b0715
    uGround: { value: new Vector3(11 / 255, 7 / 255, 21 / 255) },
    uCam: { value: camera.position },
  };

  /* plates: three instanced boxes of unit size, scaled per instance */
  const box = new BoxGeometry(1, 0.04, 1);
  const count = plates.length;
  const size = new Float32Array(count * 2);
  const spot = new Float32Array(count * 2);
  const heat = new Float32Array(count);
  const seed = new Float32Array(count);
  const dummy = new Object3D();
  const plateMat = new ShaderMaterial({ vertexShader: PLATE_VERT, fragmentShader: PLATE_FRAG, uniforms: shared });
  const mesh = new InstancedMesh(box, plateMat, count);
  plates.forEach((p, i) => {
    dummy.position.set(p.x, 0.02, p.z);
    dummy.scale.set(p.w, 1, p.d);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    size[i * 2] = p.w;
    size[i * 2 + 1] = p.d;
    seed[i] = p.seed;
  });
  spots.forEach((s) => {
    const p = plates[s.plate];
    if (!p) return;
    spot[s.plate * 2] = s.x - p.x;
    spot[s.plate * 2 + 1] = s.z - p.z;
    heat[s.plate] = s.heat;
  });
  // A plate with no spot keeps (0,0) and heat 0, which draws nothing.
  box.setAttribute('aSize', new InstancedBufferAttribute(size, 2));
  box.setAttribute('aSpot', new InstancedBufferAttribute(spot, 2));
  box.setAttribute('aHeat', new InstancedBufferAttribute(heat, 1));
  box.setAttribute('aSeed', new InstancedBufferAttribute(seed, 1));
  mesh.frustumCulled = false;
  scene.add(mesh);

  /* ground grid, with the scan beam and the locator ring */
  const groundGeo = new PlaneGeometry(200, 200);
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = new ShaderMaterial({
    vertexShader: GROUND_VERT,
    fragmentShader: GROUND_FRAG,
    uniforms: { ...shared, uHero: { value: new Vector2(hero.x, hero.z) } },
  });
  const ground = new Mesh(groundGeo, groundMat);
  ground.position.y = -0.005;
  scene.add(ground);

  /* embers that rise from every finding */
  const PER = 22;
  const total = spots.length * PER;
  const base = new Float32Array(total * 3);
  const phase = new Float32Array(total);
  const motion = new Float32Array(total * 3);
  const strength = new Float32Array(total);
  let k = 0;
  spots.forEach((s, si) => {
    for (let j = 0; j < PER; j += 1) {
      const a = ((si * 31 + j * 17) % 97) / 97;
      const b = ((si * 53 + j * 29) % 89) / 89;
      base[k * 3] = s.x + (a - 0.5) * 0.18;
      base[k * 3 + 1] = 0.04;
      base[k * 3 + 2] = s.z + (b - 0.5) * 0.18;
      phase[k] = (j + 0.5) / PER;
      motion[k * 3] = (a - 0.5) * 0.7;
      motion[k * 3 + 1] = (b - 0.5) * 0.7;
      motion[k * 3 + 2] = (s.heat > 1.5 ? 2.4 : 1.5) * (0.6 + 0.4 * a);
      strength[k] = clamp(s.heat, 0.5, 1.4) * 0.8;
      k += 1;
    }
  });
  const emberGeo = new BufferGeometry();
  emberGeo.setAttribute('position', new BufferAttribute(base, 3));
  emberGeo.setAttribute('aPhase', new BufferAttribute(phase, 1));
  emberGeo.setAttribute('aMotion', new BufferAttribute(motion, 3));
  emberGeo.setAttribute('aStrength', new BufferAttribute(strength, 1));
  const emberUniforms = { ...shared, uScale: { value: 600 }, uPx: { value: dpr } };
  const emberMat = new ShaderMaterial({
    vertexShader: EMBER_VERT,
    fragmentShader: EMBER_FRAG,
    uniforms: emberUniforms,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const embers = new Points(emberGeo, emberMat);
  embers.frustumCulled = false;
  scene.add(embers);

  /* camera path */
  const posCurve = new CatmullRomCurve3(CAMERA_KEYS.map((key) => new Vector3(...key.pos)), false, 'centripetal');
  const targetCurve = new CatmullRomCurve3(CAMERA_KEYS.map((key) => new Vector3(...key.target)), false, 'centripetal');
  const pos = new Vector3();
  const target = new Vector3();
  let progress = 0;
  let width = 1;
  let height = 1;

  const applyCamera = () => {
    posCurve.getPoint(clamp(progress), pos);
    targetCurve.getPoint(clamp(progress), target);
    if (!reduced) {
      // the canopy swings under the jumper; fades out as the ground comes close
      const swing = clamp(pos.y / 12) * 0.6;
      pos.x += Math.sin(progress * 17) * swing;
    }
    camera.position.copy(pos);
    camera.lookAt(target);
    if (!reduced) camera.rotateZ(Math.sin(progress * 13 + 0.7) * 0.022 * clamp(pos.y / 10));
  };

  const resize = () => {
    const parent = canvas.parentElement;
    width = Math.max(1, parent?.clientWidth ?? window.innerWidth);
    height = Math.max(1, parent?.clientHeight ?? window.innerHeight);
    renderer.setSize(width, height, false);
    const aspect = width / height;
    const base = 38;
    // portrait phones get a taller field of view so the map keeps its width
    const fov = aspect < 1.2 ? Math.min(72, (2 * Math.atan(Math.tan((base * Math.PI) / 360) * (1.2 / aspect)) * 180) / Math.PI) : base;
    camera.fov = fov;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    emberUniforms.uScale.value = (height * 0.5) / Math.tan((fov * Math.PI) / 360);
  };
  resize();
  applyCamera();

  return {
    setProgress(p: number) {
      progress = p;
      shared.uScanZ.value = lerp(-14, 12, easeOutCubic(range(p, 0.1, 0.5)));
      // the beam is only drawn while it is sweeping, so the opening frame is a quiet map
      shared.uBeam.value = range(p, 0.1, 0.16) * (1 - range(p, 0.46, 0.54));
      shared.uHeat.value = easeOutCubic(range(p, 0.46, 0.64));
      shared.uFocus.value = easeOutCubic(range(p, 0.78, 0.96));
      applyCamera();
    },
    render(seconds: number) {
      shared.uTime.value = seconds;
      renderer.render(scene, camera);
    },
    resize,
    dispose() {
      box.dispose();
      groundGeo.dispose();
      emberGeo.dispose();
      plateMat.dispose();
      groundMat.dispose();
      emberMat.dispose();
      mesh.dispose();
      // No forceContextLoss: React StrictMode mounts twice on the same canvas, and a lost context cannot be reused.
      renderer.dispose();
    },
  };
}
