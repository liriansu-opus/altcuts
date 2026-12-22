// The presenter: a small matte robot in a rollneck and studio headphones.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const ease = smooth;
export const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
export const noise = (t, s = 0) => { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return (hash(i + s * 57) * (1 - u) + hash(i + 1 + s * 57) * u) * 2 - 1; };

function knit(repeat) {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d");
  for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) {
    const rib = Math.abs(((x % 16) / 16) * 2 - 1), v = Math.abs((((y + rib * 9) % 8) / 8) * 2 - 1);
    const k = Math.round(255 * (0.25 + 0.5 * (1 - rib) + 0.25 * v)); g.fillStyle = `rgb(${k},${k},${k})`; g.fillRect(x, y, 1, 1);
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); t.anisotropy = 8; return t;
}

const shadow = (o) => { o.traverse((m) => { if (m.isMesh && !m.userData.noShadow) { m.castShadow = true; m.receiveShadow = true; } }); return o; };

export function createHost({ shell = 0xe9e2d3, knitColor = 0x23303a, accent = 0xd8492a } = {}) {
  const M = {
    shell: new THREE.MeshPhysicalMaterial({ color: shell, roughness: 0.42, clearcoat: 0.25, clearcoatRoughness: 0.5 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x07080a, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.06 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.55 }),
    metal: new THREE.MeshStandardMaterial({ color: 0xb9bcc0, roughness: 0.28, metalness: 1 }),
    accent: new THREE.MeshPhysicalMaterial({ color: accent, roughness: 0.5, clearcoat: 0.3 }),
    knit: new THREE.MeshPhysicalMaterial({ color: knitColor, roughness: 0.95, sheen: 1, sheenRoughness: 0.5, sheenColor: new THREE.Color(knitColor).lerp(new THREE.Color(0xffffff), 0.25), bumpMap: knit([22, 12]), bumpScale: 2.2 }),
    light: new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 3.1, 2.7) }),
  };
  const mesh = (g, m, p, parent) => { const o = new THREE.Mesh(g, m); if (p) o.position.set(...p); parent.add(o); return o; };
  const root = new THREE.Group();
  const torso = new THREE.Group(); root.add(torso);
  const prof = [[0.02, -1.1], [0.5, -1.08], [0.6, -0.98], [0.6, -0.7], [0.585, -0.3], [0.62, 0.05], [0.66, 0.3], [0.62, 0.5], [0.5, 0.64], [0.34, 0.72], [0.25, 0.77], [0.23, 0.82]].map((p) => new THREE.Vector2(...p));
  const body = mesh(new THREE.LatheGeometry(new THREE.SplineCurve(prof).getPoints(60), 72), M.knit, null, torso); body.scale.z = 0.72;
  const collarMat = M.knit.clone(); collarMat.bumpMap = knit([34, 2]); 
  const collar = mesh(new THREE.TorusGeometry(0.235, 0.085, 20, 60), collarMat, [0, 0.83, 0], torso); collar.rotation.x = Math.PI / 2; collar.scale.set(1, 0.9, 1.5);
  const neck = new THREE.Group(); neck.position.set(0, 0.86, 0); torso.add(neck);
  mesh(new THREE.CylinderGeometry(0.13, 0.15, 0.3, 32), M.dark, [0, 0.08, 0], neck);
  const head = new THREE.Group(); head.position.y = 0.72; neck.add(head);
  mesh(new RoundedBoxGeometry(1.5, 1.12, 1.16, 10, 0.4), M.shell, null, head);
  mesh(new RoundedBoxGeometry(1.2, 0.8, 0.3, 8, 0.15), M.glass, [0, -0.005, 0.462], head);
  mesh(new RoundedBoxGeometry(1.245, 0.845, 0.28, 8, 0.14), M.dark, [0, -0.005, 0.452], head);
  // vents
  for (let i = 0; i < 4; i++) mesh(new THREE.BoxGeometry(0.018, 0.018, 0.16), M.dark, [-0.09 + i * 0.06, 0.556, -0.36], head);
  // headphones
  const band = mesh(new THREE.TorusGeometry(0.83, 0.05, 18, 80, Math.PI), M.dark, [0, 0.02, -0.04], head); band.scale.set(1, 0.79, 1.7);
  for (const s of [-1, 1]) {
    const ear = new THREE.Group(); ear.position.set(s * 0.8, -0.02, -0.04); ear.rotation.z = -s * Math.PI / 2; head.add(ear);
    const cup = [[0, 0.17], [0.2, 0.165], [0.27, 0.13], [0.3, 0.07], [0.3, 0.02], [0.28, -0.02]].map((p) => new THREE.Vector2(...p));
    mesh(new THREE.LatheGeometry(new THREE.SplineCurve(cup).getPoints(24), 56), M.accent, null, ear);
    mesh(new THREE.TorusGeometry(0.235, 0.075, 16, 48), M.dark, [0, -0.03, 0], ear).rotation.x = Math.PI / 2;
    mesh(new THREE.CylinderGeometry(0.115, 0.115, 0.012, 40), M.metal, [0, 0.172, 0], ear);
    
  }
  // antenna light
  mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 10), M.metal, [0.42, 0.62, -0.2], head);
  mesh(new THREE.SphereGeometry(0.034, 20, 16), M.accent, [0.42, 0.72, -0.2], head);
  // face
  const pill = (w, h) => { const s = new THREE.Shape(), r = Math.min(w, h) / 2; s.absarc(w / 2 - r, h / 2 - r, r, 0, Math.PI / 2); s.absarc(-w / 2 + r, h / 2 - r, r, Math.PI / 2, Math.PI); s.absarc(-w / 2 + r, -h / 2 + r, r, Math.PI, Math.PI * 1.5); s.absarc(w / 2 - r, -h / 2 + r, r, Math.PI * 1.5, Math.PI * 2); return new THREE.ShapeGeometry(s, 20); };
  const face = new THREE.Group(); face.position.set(0, 0.03, 0.6135); head.add(face);
  const eyes = [-1, 1].map((s) => { const e = mesh(pill(0.125, 0.25), M.light, [s * 0.235, 0.07, 0], face); e.userData.noShadow = true; return e; });
  const mouth = mesh(pill(0.2, 0.2), M.light, [0, -0.2, 0], face); mouth.userData.noShadow = true;

  // arms: upper + fore capsules between shoulder, elbow and hand
  const arms = [-1, 1].map((s) => {
    const up = mesh(new THREE.CapsuleGeometry(0.15, 1, 8, 24), M.knit, null, torso);
    const lo = mesh(new THREE.CapsuleGeometry(0.125, 1, 8, 24), M.knit, null, torso);
    const cuff = mesh(new THREE.TorusGeometry(0.115, 0.045, 14, 36), collarMat, null, torso);
    const hand = mesh(new THREE.SphereGeometry(0.15, 32, 24), M.shell, null, torso); hand.scale.set(0.92, 1.12, 0.72);
    const thumb = mesh(new THREE.CapsuleGeometry(0.045, 0.09, 6, 16), M.shell, null, torso);
    return { s, up, lo, cuff, hand, thumb };
  });
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), D = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
  const span = (m, a, b) => { m.position.copy(a).add(b).multiplyScalar(0.5); D.copy(b).sub(a); m.scale.y = D.length() / 1.28; m.quaternion.setFromUnitVectors(Y, D.normalize()); };
  function setArm(arm, hx, hy, hz) {
    A.set(arm.s * 0.54, 0.4, 0); C.set(arm.s * hx, hy, hz);
    const L = 0.8, d = Math.min(A.distanceTo(C), 1.58); D.copy(C).sub(A).normalize(); C.copy(A).addScaledVector(D, d);
    const h = Math.sqrt(Math.max(0, L * L - (d * d) / 4));
    B.copy(A).add(C).multiplyScalar(0.5); const n = new THREE.Vector3(arm.s * 0.75, -0.6, -0.45); n.addScaledVector(D, -n.dot(D)).normalize(); B.addScaledVector(n, h);
    span(arm.up, A, B); span(arm.lo, B, C);
    D.copy(C).sub(B).normalize(); arm.cuff.position.copy(C).addScaledVector(D, -0.12); arm.cuff.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), D);
    arm.hand.position.copy(C).addScaledVector(D, 0.06); arm.hand.quaternion.setFromUnitVectors(Y, D);
    arm.thumb.position.copy(arm.hand.position).add(new THREE.Vector3(-arm.s * 0.12, 0.05, 0.03)); arm.thumb.rotation.set(0.3, 0, arm.s * 0.7);
  }
  shadow(root); eyes.concat(mouth).forEach((m) => { m.castShadow = false; m.receiveShadow = false; });

  /** Pose from the voice: `voice(t)` returns { open, bright, energy }. */
  function pose(t, voice, o = {}) {
    const { seed = 1, energy = 1, look = [0, 0], tilt = 0, hands = [[0.36, -0.5, 0.52], [0.36, -0.5, 0.52]], power = 1, lean = 0, turn = 0, brow = 0 } = o;
    const v = voice(t);
    const nod = (voice(t - 0.05).energy * 0.6 + voice(t - 0.14).energy * 0.4);
    torso.rotation.set(lean + noise(t * 0.5, seed) * 0.018, turn * 0.35 + noise(t * 0.37, seed + 3) * 0.05 * energy, noise(t * 0.42, seed + 5) * 0.016 * energy);
    torso.position.y = Math.sin(t * 1.7 + seed) * 0.008;
    neck.rotation.set(0.3 * (look[1] + noise(t * 0.7, seed + 7) * 0.12 * energy) + nod * 0.05 * energy, 0.45 * look[0], tilt * 0.4);
    head.rotation.set(look[1] * 0.7 + nod * 0.1 * energy + noise(t * 0.9, seed + 11) * 0.045 * energy - 0.02, look[0] * 0.65 + turn * 0.4 + noise(t * 0.6, seed + 13) * 0.11 * energy, tilt * 0.6 + noise(t * 0.55, seed + 17) * 0.05 * energy);
    let blink = 1;
    for (let k = 0; k < 14; k++) { const at = 0.9 + k * 2.35 + hash(k + seed * 9) * 1.3; const d = Math.abs(t - at); if (d < 0.1) blink = Math.min(blink, 0.08 + 0.92 * smooth(0.02, 0.1, d)); }
    if (o.blinkAt) for (const at of o.blinkAt) { const d = Math.abs(t - at); if (d < 0.11) blink = Math.min(blink, 0.06 + 0.94 * smooth(0.02, 0.11, d)); }
    const gx = look[0] * 0.05 + noise(t * 0.8, seed + 19) * 0.018, gy = -look[1] * 0.04;
    eyes.forEach((e, i) => { e.scale.set(1 + (1 - blink) * 0.22, blink * (1 + brow * 0.16 + v.energy * 0.05), 1); e.position.x = (i ? 1 : -1) * 0.235 + gx; e.position.y = 0.075 + gy + brow * 0.02; });
    const open = v.open;
    mouth.scale.set(0.92 + 0.35 * v.bright - 0.12 * open, 0.13 + open * 0.92, 1); mouth.position.set(gx * 0.8, -0.205 + gy - open * 0.012, 0);
    M.light.color.setRGB(3.4 * power, 3.1 * power, 2.7 * power);
    const beat = v.energy * 0.05 * energy;
    arms.forEach((a, i) => { const h = hands[i]; setArm(a, h[0] + noise(t * 0.8, seed + 23 + i) * 0.03, h[1] + beat + noise(t * 0.7, seed + 29 + i) * 0.03, h[2] + beat * 0.6); });
  }
  return { root, head, torso, pose, M, shadow };
}

export { shadow };
