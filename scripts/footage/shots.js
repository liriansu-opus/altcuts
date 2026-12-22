import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { areaLight, domeLight } from "./engine.js";
import { createHost, ease, noise, shadow } from "./host.js";

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const mix = (a, b, k) => a + (b - a) * k;
const FLOOR = -2.65;

export function buildShots({ timing, images, envMap }) {
  const FPS = 24;
  const voiceOf = (take) => {
    const env = timing[take].env;
    const at = (t) => {
      const x = Math.max(0, Math.min(env.length - 1.001, t * FPS * 4)), i = Math.floor(x), f = x - i;
      const p = env[i], q = env[Math.min(i + 1, env.length - 1)]; return [mix(p[0], q[0], f), mix(p[1], q[1], f)];
    };
    return (t) => {
      const a = at(t + 0.02), b = at(t - 0.02), c = at(t + 0.05), slow = (at(t)[0] + at(t - 0.08)[0] + at(t - 0.16)[0] + at(t + 0.08)[0]) / 4;
      const rms = (a[0] * 2 + b[0] + c[0]) / 4; const z = (a[1] + b[1]) / 2;
      return { open: Math.pow(ease(0.006, 0.12, rms), 0.8) * (1 - 0.55 * ease(0.16, 0.4, z)), bright: ease(0.05, 0.3, z), energy: ease(0.01, 0.1, slow) };
    };
  };
  const word = (take, line, i) => timing[take].lines.find((l) => l.line === line).words[i];
  const silent = () => ({ open: 0, bright: 0.3, energy: 0 });

  // ---------- set pieces ----------
  const newScene = (env = 0.25) => { const s = new THREE.Scene(); s.background = new THREE.Color(0); s.environment = envMap; s.environmentIntensity = env; return s; };
  function cyc(scene, color, { z = -4.2, rough = 0.95, w = 30 } = {}) {
    const p = [[12, FLOOR], [z + 2.4, FLOOR]];
    for (let i = 1; i <= 24; i++) { const a = (i / 24) * Math.PI / 2; p.push([z + 2.4 - Math.sin(a) * 2.4, FLOOR + 2.4 - Math.cos(a) * 2.4]); }
    p.push([z, 14]);
    const pos = [], idx = [], nor = [];
    p.forEach(([pz, py], i) => { const n0 = p[Math.max(0, i - 1)], n1 = p[Math.min(p.length - 1, i + 1)]; const n = new THREE.Vector2(-(n1[1] - n0[1]), n1[0] - n0[0]).normalize(); for (const x of [-w, w]) { pos.push(x, py, pz); nor.push(0, -n.y, -n.x); } if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k, k - 1, k + 1); } });
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor.map((v) => v), 3)); g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, roughness: rough, side: THREE.DoubleSide })); m.receiveShadow = true; scene.add(m); return m;
  }
  function stool(scene, x = 0, z = 0) {
    const g = new THREE.Group(); const wood = new THREE.MeshPhysicalMaterial({ color: 0x6b4128, roughness: 0.5, clearcoat: 0.3 }); const steel = new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.4, metalness: 0.6 });
    const seat = new THREE.Mesh(new RoundedBoxGeometry(1.35, 0.14, 1.1, 6, 0.06), wood); seat.position.y = -1.16; g.add(seat);
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.5, 14), steel); l.position.set(a * 0.56, -1.92, b * 0.42); l.rotation.set(b * 0.09, 0, -a * 0.09); g.add(l); }
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.022, 10, 60), steel); ring.rotation.x = Math.PI / 2; ring.scale.y = 0.78; ring.position.y = -2.15; g.add(ring);
    g.position.set(x, 0, z); scene.add(shadow(g)); return g;
  }
  function legs(scene, host, x = 0, z = 0) {
    const g = new THREE.Group(); const m = new THREE.MeshStandardMaterial({ color: 0x14171b, roughness: 0.9 }), sole = new THREE.MeshPhysicalMaterial({ color: 0xe7dfcf, roughness: 0.6 });
    for (const s of [-1, 1]) {
      const limb = (a, b, r) => { const d = b.clone().sub(a), o = new THREE.Mesh(new THREE.CapsuleGeometry(r, d.length(), 8, 20), m); o.position.copy(a).addScaledVector(d, 0.5); o.quaternion.setFromUnitVectors(V(0, 1, 0), d.normalize()); g.add(o); };
      limb(V(s * 0.28, -0.98, 0.1), V(s * 0.4, -0.95, 0.95), 0.18); limb(V(s * 0.4, -0.95, 0.95), V(s * 0.38, -2.05, 0.72), 0.14);
      const shoe = new THREE.Mesh(new RoundedBoxGeometry(0.34, 0.24, 0.66, 6, 0.11), sole); shoe.position.set(s * 0.38, -2.12, 0.86); shoe.rotation.x = 0.2; g.add(shoe);
    }
    g.position.set(x, 0, z); scene.add(shadow(g));
  }
  function boom(scene, tip, from) {
    const g = new THREE.Group(); const black = new THREE.MeshStandardMaterial({ color: 0x0e0f10, roughness: 0.6 }), foam = new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 1 });
    const d = from.clone().sub(tip).normalize(); const rod = (a, b, r, mt) => { const e = b.clone().sub(a), o = new THREE.Mesh(new THREE.CapsuleGeometry(r, e.length(), 6, 20), mt); o.position.copy(a).addScaledVector(e, 0.5); o.quaternion.setFromUnitVectors(V(0, 1, 0), e.normalize()); g.add(o); };
    rod(tip, tip.clone().addScaledVector(d, 0.75), 0.115, foam); rod(tip.clone().addScaledVector(d, 0.8), tip.clone().addScaledVector(d, 1.15), 0.05, new THREE.MeshStandardMaterial({ color: 0x8a8d91, metalness: 1, roughness: 0.35 })); rod(tip.clone().addScaledVector(d, 1.1), from, 0.03, black);
    scene.add(shadow(g)); return g;
  }
  function softbox(scene, pos, look, w = 1.5, h = 1.9, on = 4.6, color = [1, 0.93, 0.84]) {
    const g = new THREE.Group(); const cloth = new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: 0.9, side: THREE.DoubleSide });
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(...color.map((c) => c * on)) })); face.userData.noShadow = true; g.add(face);
    const shell = new THREE.CylinderGeometry(0.2, Math.SQRT1_2, 1, 4, 1, true); shell.rotateY(Math.PI / 4); shell.rotateX(-Math.PI / 2); shell.scale(w * 1.02, h * 1.02, 0.7); shell.rotateY(Math.PI); shell.translate(0, 0, -0.36);
    const sh = new THREE.Mesh(shell, cloth); g.add(sh);
    g.position.copy(pos); g.lookAt(look); scene.add(g);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, pos.y - FLOOR + 0.2, 12), cloth); pole.position.set(pos.x, (pos.y + FLOOR) / 2, pos.z - 0.4); scene.add(pole); return g;
  }
  const rig = (host, scene, x = 0, y = 0, z = 0) => { host.root.position.set(x, y, z); scene.add(host.root); };
  const cam = (pos, target, fov, aperture, extra = {}) => ({ pos, target, fov, aperture, ...extra });
  const hand = (t, s, k) => V(noise(t * 0.9, s) * k, noise(t * 1.1, s + 2) * k, 0);

  // Three looks the whole film quotes: Harbor (blue), Kiln (rust), Linen (sand).
  const LOOK = {
    harbor: { wall: 0x5d8f99, key: 0xfff0dd, rim: 0x8fd4ff, knit: 0x2b3a44, accent: 0xe0552f },
    kiln: { wall: 0xb9704f, key: 0xffe6cf, rim: 0xffb27a, knit: 0x24353b, accent: 0xf0b53c },
    linen: { wall: 0xd9d0c0, key: 0xfff6ea, rim: 0xffffff, knit: 0x35594b, accent: 0xd8492a },
  };

  // ---------- shots ----------
  const S = {};

  S.hook_slow = () => {
    const take = "hook_slow", scene = newScene(0.22), L = LOOK.harbor; cyc(scene, L.wall); stool(scene);
    const host = createHost({ knitColor: L.knit, accent: L.accent }); rig(host, scene); legs(scene, host); boom(scene, V(0.62, 2.95, 0.5), V(5.5, 5.4, -0.6));
    const lights = [areaLight(scene, { pos: [-4.6, 5.2, 4.6], target: [0, 0.8, 0], color: L.key, intensity: 330, size: 1.3, angle: 0.42, penumbra: 0.9, b1: 11, b2: 13 }), areaLight(scene, { pos: [4.6, 4.4, -2.6], target: [0, 1.1, 0], color: L.rim, intensity: 170, size: 0.7, angle: 0.4, b1: 29, b2: 31 }), areaLight(scene, { pos: [-5.5, 5.5, 1], target: [-1.2, 1.5, -4.2], color: 0xbfe6f2, intensity: 120, size: 0.5, angle: 0.42, penumbra: 1, b1: 37, b2: 41 }), domeLight(scene, { color: 0xa9cfe0, intensity: 0.62 })];
    const v = voiceOf(take), three = word(take, "three_times", 4), dis = word(take, "disappear", 0);
    return { scene, lights, frames: timing[take].frames, grade: { exposure: 1.3, bloom: 0.2, sat: 1.0 },
      update: (t) => { const g = ease(three.start - 0.35, three.start + 0.05, t) * (1 - ease(three.end + 0.5, three.end + 1, t)), h = ease(dis.start - 0.1, dis.start + 0.35, t);
        host.pose(t, v, { seed: 3, energy: 0.8, look: [mix(0.06, -0.18, h) + noise(t * 0.4, 9) * 0.06, 0.02 - g * 0.06], tilt: h * 0.1, hands: [[0.44, mix(-0.6, -0.55, g), 0.72], [mix(0.42, 0.82, g), mix(-0.6, 0.42, g), mix(0.72, 0.62, g)]], brow: g * 0.6 }); },
      camera: (t) => { const k = t / 10; return cam(V(mix(-0.55, -0.2, k), mix(0.72, 0.95, k), mix(9.4, 7.6, k)), V(0, mix(0.18, 0.62, k), 0), 31, 0.055, { focus: mix(9.0, 7.1, k) }); } };
  };

  S.hook_cold = () => {
    const take = "hook_cold", scene = newScene(0.28), L = LOOK.kiln; cyc(scene, L.wall);
    const host = createHost({ knitColor: L.knit, accent: L.accent }); rig(host, scene);
    const lights = [areaLight(scene, { pos: [4.2, 3.6, 3.8], target: [0, 1.3, 0], color: L.key, intensity: 215, size: 0.9, angle: 0.45, penumbra: 0.8, b1: 11, b2: 13 }), areaLight(scene, { pos: [-4.4, 3.2, -2.4], target: [0, 1.4, 0], color: L.rim, intensity: 210, size: 0.6, angle: 0.4, b1: 29, b2: 31 }), areaLight(scene, { pos: [3, 5, 1], target: [1, 1.5, -4.2], color: 0xff9a62, intensity: 110, size: 0.4, angle: 0.5, penumbra: 1, b1: 37, b2: 41 }), domeLight(scene, { color: 0xffb896, intensity: 0.6 })];
    const v = voiceOf(take), sv = word(take, "survived", 10);
    return { scene, lights, frames: timing[take].frames, grade: { exposure: 1.28, bloom: 0.2, sat: 0.96, tint: [1.03, 1, 0.95] },
      update: (t) => host.pose(t, v, { seed: 5, energy: 1.9, lean: 0.06 + 0.05 * ease(sv.start - 0.1, sv.start + 0.2, t), look: [0.03, 0], tilt: 0.05, brow: 0.7, blinkAt: [0.15], hands: [[0.5, -0.2, 0.75], [0.5, -0.1, 0.8]] }),
      camera: (t) => { const k = ease(0, 3.2, t), p = ease(sv.start - 0.04, sv.start + 0.1, t) * 0.32; const j = hand(t * 1.4, 4, 0.02); return cam(V(0.34, 1.42, mix(4.35, 4.05, k) - p).add(j), V(0.02, 1.52, 0.2).add(j.multiplyScalar(0.6)), 27, 0.075, { focus: mix(3.7, 3.4, k) - p, roll: 0.03 }); } };
  };

  function monitor(tex, w = 1.9) {
    const h = w * 9 / 16, g = new THREE.Group(); const body = new THREE.Mesh(new RoundedBoxGeometry(w + 0.22, h + 0.3, 0.5, 6, 0.09), new THREE.MeshPhysicalMaterial({ color: 0x202225, roughness: 0.45, clearcoat: 0.2 })); body.position.set(0, -0.03, -0.26); g.add(body);
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: 0x000000 }); const scr = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat); scr.position.z = 0.002; scr.userData.noShadow = true; g.add(scr);
    const led = new THREE.Mesh(new THREE.CircleGeometry(0.018, 20), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.5, 0.25) })); led.position.set(w / 2 - 0.03, -h / 2 - 0.09, 0.001); g.add(led);
    shadow(g); scr.castShadow = false; return { g, mat, scr };
  }

  S.hook_show = () => {
    const take = "hook_show", scene = newScene(0.1); 
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 20), new THREE.MeshStandardMaterial({ color: 0x5a6472, roughness: 0.9 })); wall.position.set(0, 0, -3.4); wall.receiveShadow = true; scene.add(wall);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 20), new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.35 })); floor.rotation.x = -Math.PI / 2; floor.position.y = FLOOR; floor.receiveShadow = true; scene.add(floor);
    const host = createHost({ knitColor: 0x2a3338, accent: LOOK.harbor.accent }); rig(host, scene, -1.95, -0.35, 1.0);
    const seqs = ["hook_slow", "hook_cold", "body_b"], mons = seqs.map((id, i) => { const tex = new THREE.Texture(); tex.colorSpace = THREE.SRGBColorSpace; const m = monitor(tex, 2.05); m.g.position.set(0.15 + i * 2.0 - (i === 2 ? 0.05 : 0), [1.95, 0.5, 1.95][i], -1.6 + [0, 0.25, 0.35][i]); m.g.rotation.y = [-0.08, -0.2, -0.36][i]; if (i === 1) m.g.position.x = 1.15; if (i === 2) m.g.position.x = 2.35; scene.add(m.g); return { ...m, tex, id }; });
    const glow = [0x6fb9cc, 0xe07a4e, 0xd8c6a4].map((c, i) => areaLight(scene, { pos: [mons[i].g.position.x - 0.1, mons[i].g.position.y, -1.0], target: [-1.8, 1.0, 1.0], color: c, intensity: 0, size: 0.8, angle: 1.0, penumbra: 1, b1: [11, 29, 37][i], b2: [13, 31, 41][i], shadow: 512 }));
    const lights = [...glow, areaLight(scene, { pos: [-5.4, 4.4, 4.2], target: [-1.8, 1.0, 1], color: 0x9fc0ff, intensity: 105, size: 0.9, angle: 0.34, penumbra: 0.9, b1: 43, b2: 47 }), areaLight(scene, { pos: [-4.4, 3.6, -1.8], target: [-1.8, 1.2, 1], color: 0xffc79a, intensity: 80, size: 0.4, angle: 0.4, b1: 53, b2: 59, shadow: 512 }), domeLight(scene, { color: 0x8aa0c0, intensity: 0.34 }), areaLight(scene, { pos: [2.2, -2.2, -1.9], target: [1.6, 1.2, -3.4], color: 0x5f8fd0, intensity: 42, size: 0.5, angle: 1.1, penumbra: 1, b1: 61, b2: 67, shadow: 512 })];
    const v = voiceOf(take), at = [0, 1, 2].map((i) => word(take, "still_running", i).start - 0.04);
    return { scene, lights, frames: timing[take].frames, grade: { exposure: 1.4, bloom: 0.2, sat: 1.0, vig: 0.25 },
      prepare: async (n) => { for (const m of mons) { const list = images.seq(m.id), k = (n * 1 + 12) % list.length; m.tex.image = await images.load(list[k]); m.tex.needsUpdate = true; } },
      update: (t) => { const turn = ease(at[0] - 0.5, at[0] + 0.05, t), back = ease(at[2] + 1.15, at[2] + 1.6, t);
        mons.forEach((m, i) => { const on = t > at[i] ? 1 : 0, fl = on ? 1 + 1.2 * Math.exp(-(t - at[i]) * 9) : 0; m.mat.color.setScalar(on * 1.0 * fl); glow[i].light.intensity = on * 15 * fl; });
        host.pose(t, v, { seed: 7, energy: 1.0, turn: 0.32 + 0.3 * turn - 0.3 * back, look: [mix(mix(-0.12, 0.62, turn), 0.0, back), -0.05 * turn], hands: [[0.4, -0.45, 0.6], [mix(0.42, 0.95, turn), mix(-0.45, 0.42, turn), mix(0.6, 0.5, turn)]], brow: 0.5 * turn }); },
      camera: (t) => { const k = ease(0, 6.4, t); return cam(V(mix(-0.5, -0.15, k), 1.15, mix(8.3, 7.7, k)), V(mix(0.0, 0.32, k), 0.98, 0), 32, 0.045, { focus: mix(7.2, 7.3, ease(at[0], at[0] + 0.8, t)) }); } };
  };

  const bodyPose = (host, v, t, o = {}) => { const pick = word("body", "quiet", 1), stop = word("body", "stop_asking", 1), keep = word("body", "argue", 0), argue = word("body", "argue", 7), back = word("body", "decision", 9);
    const a = ease(pick.start - 0.3, pick.start + 0.1, t) * (1 - ease(pick.end + 0.9, pick.end + 1.5, t)), b = ease(stop.start - 0.25, stop.start + 0.1, t) * (1 - ease(stop.end + 1.2, stop.end + 1.7, t)), c = ease(keep.start - 0.3, keep.start + 0.25, t) * (1 - ease(argue.end + 0.1, argue.end + 0.7, t)), d = ease(back.start - 0.3, back.start, t) * (1 - ease(back.end, back.end + 0.4, t));
    host.pose(t, v, { seed: 11, energy: 1.1, look: [0.05 * Math.sin(t * 0.7) - 0.14 * a, 0.02 - 0.05 * c + 0.05 * d], tilt: -0.1 * a + 0.08 * b - 0.05 * d, brow: c * 0.7 + b * 0.3, blinkAt: [6.85], hands: [[mix(0.42, 0.95, c), mix(-0.5, 0.12, c), 0.72], [mix(mix(0.42, 0.7, Math.max(a, b)), 0.95, c), mix(mix(-0.5, 0.34, Math.max(a, b)), 0.12, c), 0.74]], ...o }); };
  const bodyScene = (full) => { const scene = newScene(0.3), L = LOOK.linen; cyc(scene, L.wall); stool(scene); const host = createHost({ knitColor: L.knit, accent: L.accent }); rig(host, scene); if (full) legs(scene, host);
    const blinds = new THREE.Group(); for (let i = 0; i < 9; i++) { const s = new THREE.Mesh(new THREE.BoxGeometry(5, 0.27, 0.03), new THREE.MeshBasicMaterial({ color: 0 })); s.position.y = i * 0.5; s.castShadow = true; blinds.add(s); } blinds.position.set(-5.6, 2.6, 4.2); blinds.lookAt(0.8, 1.0, -3.6); scene.add(blinds);
    const lights = [areaLight(scene, { pos: [-4.2, 4.4, 5.0], target: [0, 1, 0], color: L.key, intensity: 215, size: 1.2, angle: 0.3, penumbra: 0.8, b1: 11, b2: 13 }), areaLight(scene, { pos: [-9.2, 7.6, 7.4], target: [0.9, 1.0, -4.2], color: 0xffe2b8, intensity: 900, size: 0.14, angle: 0.42, penumbra: 0.4, b1: 37, b2: 41, shadow: 2048 }), areaLight(scene, { pos: [4.6, 3.8, -2.6], target: [0, 1.2, 0], color: L.rim, intensity: 120, size: 0.7, angle: 0.4, b1: 29, b2: 31 }), domeLight(scene, { color: 0xeef0f2, intensity: 0.95 })];
    return { scene, host, lights }; };
  const linenGrade = { exposure: 1.02, bloom: 0.3, sat: 1.05, vig: 0.28 };

  S.body_a = () => { const { scene, host, lights } = bodyScene(true), v = voiceOf("body"); const plant = new THREE.Group(); scene.add(plant);
    return { scene, lights, frames: timing.body.frames, grade: linenGrade, update: (t) => bodyPose(host, v, t), camera: (t) => { const k = t / 13.4; return cam(V(mix(0.5, 0.15, k), 0.95, mix(7.2, 6.7, k)), V(0.02, 0.72, 0), 30, 0.055, { focus: mix(6.75, 6.25, k) }); } }; };
  S.body_b = () => { const { scene, host, lights } = bodyScene(false), v = voiceOf("body");
    return { scene, lights, frames: timing.body.frames, grade: { ...linenGrade, exposure: 1.08 }, update: (t) => bodyPose(host, v, t), camera: (t) => { const j = hand(t, 8, 0.018), k = ease(6.8, 12.4, t); return cam(V(-0.95, 1.28, mix(4.0, 3.7, k)).add(j), V(0.06, 1.5, 0.15).add(j), 29, 0.075, { focus: mix(3.55, 3.25, k), roll: -0.025 }); } }; };
  S.body_c = () => { // behind the scenes, from the side
    const { scene, host, lights } = bodyScene(true), v = voiceOf("body"); softbox(scene, V(3.6, 2.5, 3.4), V(0, 1.2, 0), 1.7, 2.2, 3.4); boom(scene, V(0.35, 2.75, 0.75), V(-5.8, 4.6, 1.6)); lights[0].light.intensity = 90;
    lights.push(areaLight(scene, { pos: [3.5, 2.5, 3.3], target: [0, 1, 0], color: 0xfff0dc, intensity: 90, size: 0.8, angle: 0.6, penumbra: 0.8, b1: 43, b2: 47 }));
    const m = monitor(null, 1.25); m.mat.color.set(0x0b0d10); const tex = new THREE.Texture(); tex.colorSpace = THREE.SRGBColorSpace; m.mat.map = tex; m.mat.color.setScalar(1.1); m.mat.needsUpdate = true; m.g.position.set(2.55, 0.05, 1.5); m.g.rotation.y = -0.25; scene.add(m.g); const st = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.6, 12), new THREE.MeshStandardMaterial({ color: 0x111214 })); st.position.set(2.55, -1.5, 1.25); scene.add(st);
    return { scene, lights, frames: timing.body.frames, grade: { ...linenGrade, exposure: 1.0, bloom: 0.3 }, prepare: async (n) => { const list = images.seq("body_a"); if (list.length) { tex.image = await images.load(list[Math.max(0, Math.min(list.length - 1, n))]); tex.needsUpdate = true; } },
      update: (t) => bodyPose(host, v, t, { turn: 0.12 }), camera: (t) => { const k = t / 13.4; return cam(V(mix(-3.9, -3.3, k), 1.25, mix(6.6, 6.9, k)), V(mix(0.75, 0.6, k), 0.75, 0.2), 34, 0.05, { focus: mix(7.1, 7.0, k) }); } }; };

  // The same sentence, five set-ups, cut on the words.
  S.proof_snap = () => {
    const take = "proof_snap", scene = newScene(0.28), wall = cyc(scene, 0xffffff); const host = createHost({}); rig(host, scene); stool(scene); legs(scene, host);
    const key = areaLight(scene, { pos: [-4.4, 4.6, 4.4], target: [0, 1, 0], intensity: 250, size: 1.1, angle: 0.42, penumbra: 0.9, b1: 11, b2: 13 }), rim = areaLight(scene, { pos: [4.6, 3.8, -2.6], target: [0, 1.2, 0], intensity: 170, size: 0.6, angle: 0.4, b1: 29, b2: 31 }), dome = domeLight(scene, { intensity: 0.65 });
    const v = voiceOf(take), w = (i) => word(take, "keeps_going", i).start - 0.03; // Watch the picture change, while the sentence keeps going.
    const cuts = [[0, "linen", 0], [w(2), "kiln", 1], [w(3), "harbor", 2], [w(4), "linen", 3], [w(6), "kiln", 4], [w(7), "harbor", 5], [w(8), "kiln", 1]];
    const cams = [cam(V(0.3, 0.95, 6.8), V(0, 0.75, 0), 30, 0.05, { focus: 6.3 }), cam(V(-1.5, 1.35, 3.9), V(0.05, 1.5, 0.1), 28, 0.07, { focus: 3.7 }), cam(V(3.1, 0.6, 5.6), V(0, 0.9, 0), 31, 0.05, { focus: 6.0 }), cam(V(0, 1.55, 3.3), V(0, 1.55, 0), 27, 0.06, { focus: 2.75 }), cam(V(-0.4, 0.4, 9.6), V(0, 0.05, 0), 30, 0.05, { focus: 9.2 }), cam(V(1.7, 1.5, 3.7), V(-0.1, 1.5, 0.1), 28, 0.07, { focus: 3.55 })];
    const cur = (t) => cuts.filter((c) => t >= c[0]).pop() ?? cuts[0];
    return { scene, lights: [key, rim, dome], hardCuts: true, frames: timing[take].frames, grade: { exposure: 1.2, bloom: 0.2, sat: 1.0 },
      update: (t) => { const L = LOOK[cur(t)[1]]; wall.material.color.set(L.wall); host.M.knit.color.set(L.knit); host.M.accent.color.set(L.accent); key.light.color.set(L.key); rim.light.color.set(L.rim); dome.light.color.set(L.wall).lerp(new THREE.Color(0xffffff), 0.55); dome.light.intensity = cur(t)[1] === "linen" ? 0.75 : 0.6; key.light.intensity = cur(t)[1] === "linen" ? 215 : 270; host.pose(t, v, { seed: 13, energy: 1.2, look: [0, 0], brow: 0.4, hands: [[0.44, -0.5, 0.72], [0.44, -0.5, 0.72]] }); },
      camera: (t) => cams[cur(t)[2]] };
  };

  // Film strips on a light table.
  function strip(img, curve, { width = 0.92, len, y = 0.02, tint = [1, 1, 1] }) {
    const N = 220, L = curve.getLength(), pos = [], uv = [], idx = [];
    for (let i = 0; i <= N; i++) { const u = i / N, p = curve.getPointAt(u), t = curve.getTangentAt(u), nx = -t.z, nz = t.x, l = Math.hypot(nx, nz) || 1;
      for (const s of [-1, 1]) { pos.push(p.x + (nx / l) * s * width / 2, p.y + y + 0.018 * Math.sin(u * 23 + s), p.z + (nz / l) * s * width / 2); uv.push((u * L) / (width * 1.42), (s + 1) / 2); } if (i) { const k = i * 2; idx.push(k - 2, k, k - 1, k - 1, k, k + 1); } }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    const mat = new THREE.ShaderMaterial({ transparent: true, side: THREE.DoubleSide, uniforms: { map: { value: null }, off: { value: 0 }, reveal: { value: 99 }, tint: { value: new THREE.Vector3(...tint) }, gain: { value: 1 }, count: { value: 6 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `uniform sampler2D map; uniform float off, reveal, gain, count; uniform vec3 tint; varying vec2 vUv;
        float rbox(vec2 p, vec2 b, float r){ vec2 q=abs(p)-b+r; return length(max(q,0.))+min(max(q.x,q.y),0.)-r; }
        void main(){ if(vUv.x>reveal) discard; float x=vUv.x+off; float y=1.-vUv.y;
          float hx=fract(x*7.)-.5; float hy=min(abs(y-.062),abs(y-.938)); float hole=rbox(vec2(hx*.2,hy),vec2(.052,.032),.014);
          if(hole<0.) discard;
          vec3 base=vec3(.105,.062,.04); float f=fract(x); vec2 q=vec2(f,(y-.13)/.74); vec3 c=base;
          if(q.x>.035&&q.x<.965&&q.y>0.&&q.y<1.){ vec2 uvf=vec2((q.x-.035)/.93,q.y); float idx=mod(floor(x),count); vec3 im=texture2D(map,vec2((uvf.x+idx)/count,uvf.y)).rgb; c=pow(im,vec3(1.15))*1.5+.012; }
          float edge=smoothstep(.006,.0,hole); c+=edge*.35; c*=gain*tint; gl_FragColor=vec4(c,1.); }` });
    const m = new THREE.Mesh(g, mat); m.renderOrder = 2; return { m, mat, L: L / (width * 1.42) };
  }
  function table(scene) {
    const top = new THREE.Mesh(new THREE.PlaneGeometry(60, 40), new THREE.ShaderMaterial({ vertexShader: `varying vec3 p; void main(){ p=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`, fragmentShader: `varying vec3 p; void main(){ float d=length(p.xy*vec2(.085,.14)); vec3 c=mix(vec3(1.32,1.24,1.1),vec3(.5,.4,.3),smoothstep(.1,1.1,d)); vec2 g=abs(fract(p.xy*.5)-.5); float l=smoothstep(.496,.4995,max(g.x,g.y)); c*=1.-l*.16; gl_FragColor=vec4(c,1.); }` }));
    top.rotation.x = -Math.PI / 2; scene.add(top);
    const key = areaLight(scene, { pos: [-5, 7, -4], target: [0, 0, 0], intensity: 160, size: 1, angle: 0.8, b1: 11, b2: 13 });
    const pencil = new THREE.Group(); const red = new THREE.MeshPhysicalMaterial({ color: 0xc73a22, roughness: 0.4, clearcoat: 0.6 }); const pc = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 2.6, 6), red); pencil.add(pc); const tip = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.26, 6), new THREE.MeshStandardMaterial({ color: 0xe2c79b, roughness: 0.8 })); tip.position.y = 1.43; pencil.add(tip); const lead = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.1, 12), red); lead.position.y = 1.52; pencil.add(lead); pencil.rotation.set(Math.PI / 2, 0, 0.9); scene.add(pencil);
    const loupe = new THREE.Group(); const blk = new THREE.MeshPhysicalMaterial({ color: 0x111214, roughness: 0.35, clearcoat: 0.6 }); const ring = new THREE.Mesh(new THREE.LatheGeometry([[0.5, 0], [0.56, 0.02], [0.52, 0.35], [0.6, 0.5], [0.66, 0.62], [0.66, 0.9], [0.58, 0.96], [0.52, 0.9], [0.5, 0.5], [0.44, 0.1]].map((p) => new THREE.Vector2(...p)), 72), blk); loupe.add(ring); const lens = new THREE.Mesh(new THREE.SphereGeometry(0.95, 48, 24, 0, Math.PI * 2, 0, 0.58), new THREE.MeshPhysicalMaterial({ color: 0x9fb4bd, roughness: 0.03, transparent: true, opacity: 0.22, clearcoat: 1 })); lens.position.y = 0.06; lens.renderOrder = 4; loupe.add(lens); scene.add(loupe);
    // contact shadows, since the glowing table does not receive any
    const blob = (x, z, w, h, rot = 0) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, vertexShader: `varying vec2 v; void main(){ v=uv*2.-1.; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`, fragmentShader: `varying vec2 v; void main(){ gl_FragColor=vec4(.12,.08,.05,.62*pow(max(0.,1.-dot(v,v)),1.4)); }` })); m.rotation.set(-Math.PI / 2, 0, rot); m.position.set(x, 0.006, z); m.renderOrder = 1; scene.add(m); };
    return { key, pencil, loupe, blob };
  }
  function sheet() { // contact sheet: six frames per look
    const mk = (id, n) => { const c = document.createElement("canvas"); c.width = 6 * 384; c.height = 288; const g = c.getContext("2d"), list = images.seq(id); return { c, g, list, n, load: async () => { for (let i = 0; i < 6; i++) { const im = await images.load(list[Math.min(list.length - 1, 8 + i * n)]); const sw = im.height * 384 / 288; g.drawImage(im, (im.width - sw) / 2, 0, sw, im.height, i * 384, 0, 384, 288); } } }; };
    return { harbor: mk("hook_slow", 30), kiln: mk("hook_cold", 11), linen: mk("body_b", 40) };
  }
  function forkScene(macro = false) {
    const scene = newScene(0.6), T = table(scene), sh = sheet();
    const stem = new THREE.CatmullRomCurve3([V(-9, 0, 0.35), V(-6, 0, 0.12), V(-3.4, 0, 0), V(-1.9, 0, 0)]);
    const br = [V(-1.9, 0, 0)]; const mk = (dz, bow) => new THREE.CatmullRomCurve3([...br, V(-0.6, 0, dz * 0.16), V(1.2, 0.02, dz * 0.72), V(3.2, 0.02, dz * 1.0 + bow), V(6, 0, dz * 1.06 + bow), V(10, 0, dz * 1.2)]);
    const S0 = strip(null, stem, { y: 0.05 }), B = [strip(null, mk(-1.9, 0.1), { y: 0.02 }), strip(null, mk(0, 0.05), { y: 0.034 }), strip(null, mk(1.9, -0.1), { y: 0.02 })];
    scene.add(S0.m, ...B.map((b) => b.m));
    const texs = {};
    const prepareOnce = async () => { if (texs.ok) return; for (const k of ["harbor", "kiln", "linen"]) { await sh[k].load(); const t = new THREE.CanvasTexture(sh[k].c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.generateMipmaps = true; texs[k] = t; } S0.mat.uniforms.map.value = texs.linen; B[0].mat.uniforms.map.value = texs.harbor; B[1].mat.uniforms.map.value = texs.linen; B[2].mat.uniforms.map.value = texs.kiln; texs.ok = true; };
    T.pencil.position.set(-3.0, 0.09, 1.75); T.blob(-3.0, 1.79, 3.4, 0.6, 0.9 - Math.PI / 2 + Math.PI); if (macro) scene.remove(T.loupe); else { T.loupe.position.set(-0.4, 0.0, -2.35); T.blob(-0.35, -2.25, 1.9, 1.9); }
    const forks = word("vo_fork", "forks", 3).start, own = [0, 1, 2].map((i) => word("vo_fork", "own_words", [4, 7, 11][i]).start);
    const update = (t) => { S0.mat.uniforms.off.value = -t * 0.32; B.forEach((b, i) => { const k = ease(forks - 0.15 + Math.abs(i - 1) * 0.1, forks + 1.25 + Math.abs(i - 1) * 0.12, t); b.mat.uniforms.reveal.value = i === 1 ? 99 : k * b.L; b.mat.uniforms.off.value = -t * 0.32 + S0.L; b.mat.uniforms.gain.value = 1 + 0.55 * ease(own[i] - 0.1, own[i] + 0.12, t) * (1 - ease(own[i] + 0.55, own[i] + 1.0, t)); }); };
    return { scene, lights: [T.key], prepare: prepareOnce, update, forks, own };
  }
  S.fork_wide = () => { const F = forkScene(); return { ...F, frames: timing.vo_fork.frames, grade: { exposure: 0.95, bloom: 0.15, sat: 1.05, vig: 0.42, tint: [1.02, 1, 0.96] },
    camera: (t) => { const k = ease(0, 8.2, t); return cam(V(mix(-1.5, 0.75, k), mix(5.2, 7.0, k), mix(4.0, 4.7, k)), V(mix(-1.1, 1.05, k), 0, mix(-0.05, 0.02, k)), 36, 0.05, {}); } }; };
  S.fork_macro = () => { const F = forkScene(true); return { ...F, frames: timing.vo_fork.frames, grade: { exposure: 0.98, bloom: 0.2, sat: 1.05, vig: 0.45, tint: [1.02, 1, 0.95] },
    camera: (t) => { const seg = t < F.own[0] - 0.25 ? 0 : t < F.own[1] - 0.12 ? 1 : t < F.own[2] - 0.12 ? 2 : 3, k = ease(0, 8.2, t);
      if (seg === 0) return cam(V(mix(-4.6, -1.5, k * 1.6), 1.7, 2.1), V(mix(-2.6, 0.9, k * 1.6), 0, -0.15), 30, 0.06, { focus: 3.2 });
      if (seg === 1) return cam(V(3.4 + k * 0.6, 1.5, -0.2), V(1.6 + k * 0.6, 0.05, -1.95), 27, 0.06, { focus: 2.95 });
      if (seg === 2) return cam(V(4.6 + k * 0.5, 1.45, 1.5), V(2.3 + k * 0.5, 0, 0.05), 27, 0.06, { focus: 3.1 });
      return cam(V(0.4 + k * 1.2, 1.5, 3.6), V(2.3 + k * 1.2, 0, 1.72), 29, 0.06, { focus: 3.05 }); } }; };

  function keycap(label) {
    const c = document.createElement("canvas"); c.width = c.height = 256; const g = c.getContext("2d"); g.fillStyle = "#e9e2d3"; g.fillRect(0, 0, 256, 256); g.fillStyle = "#1a1b1d"; g.font = "600 128px 'Instrument Sans','Helvetica Neue',sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(label, 128, 136);
    const e = document.createElement("canvas"); e.width = e.height = 256; const h = e.getContext("2d"); h.fillStyle = "#000"; h.fillRect(0, 0, 256, 256); h.fillStyle = "#fff"; h.font = g.font; h.textAlign = "center"; h.textBaseline = "middle"; h.fillText(label, 128, 136);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; const te = new THREE.CanvasTexture(e); te.anisotropy = 8;
    const G = new THREE.Group(); const side = new THREE.MeshPhysicalMaterial({ color: 0xe9e2d3, roughness: 0.5, clearcoat: 0.2 });
    const cap = new RoundedBoxGeometry(0.86, 0.5, 0.86, 8, 0.12); const p = cap.attributes.position; for (let i = 0; i < p.count; i++) { const k = p.getY(i) > 0 ? 0.86 : 1.04; p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); } cap.computeVertexNormals(); const body = new THREE.Mesh(cap, side); G.add(body);
    const top = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.62), new THREE.MeshPhysicalMaterial({ map: t, roughness: 0.5, emissive: 0xff5a2a, emissiveMap: te, emissiveIntensity: 0 })); top.rotation.x = -Math.PI / 2; top.position.y = 0.2515; G.add(top); return { G, top, body };
  }
  S.end_invite = () => {
    const take = "end_invite", scene = newScene(0.28), L = LOOK.harbor; cyc(scene, L.wall); const host = createHost({ knitColor: L.knit, accent: L.accent }); rig(host, scene, 0, -0.05, -0.4);
    const desk = new THREE.Mesh(new RoundedBoxGeometry(9, 0.2, 2.4, 6, 0.08), new THREE.MeshPhysicalMaterial({ color: 0x5b3522, roughness: 0.5, clearcoat: 0.25 })); desk.position.set(0, -0.62, 1.75); scene.add(shadow(desk));
    const plate = new THREE.Mesh(new RoundedBoxGeometry(3.3, 0.18, 1.14, 6, 0.08), new THREE.MeshPhysicalMaterial({ color: 0x1a1c1f, roughness: 0.45 })); plate.position.set(0, -0.45, 1.85); plate.rotation.x = 0.16; plate.scale.setScalar(0.8); scene.add(shadow(plate));
    const keys = [1, 2, 3].map((n, i) => { const k = keycap(String(n)); k.G.position.set((i - 1) * 1.02, 0.36, 0); plate.add(shadow(k.G)); return k; });
    const lights = [areaLight(scene, { pos: [-4.2, 5.0, 4.8], target: [0, 0.7, 0], color: L.key, intensity: 290, size: 1.2, angle: 0.42, penumbra: 0.9, b1: 11, b2: 13 }), areaLight(scene, { pos: [4.4, 4, -3], target: [0, 1.1, 0], color: L.rim, intensity: 190, size: 0.7, angle: 0.4, b1: 29, b2: 31 }), areaLight(scene, { pos: [-5.5, 5.5, 1], target: [-0.8, 1.5, -4.2], color: 0xbfe6f2, intensity: 120, size: 0.5, angle: 0.42, penumbra: 1, b1: 37, b2: 41 }), domeLight(scene, { color: 0xa9cfe0, intensity: 0.62 })];
    const v = voiceOf(take), at = [1, 2, 4].map((i) => word(take, "press", i).start);
    return { scene, lights, frames: timing[take].frames, grade: { exposure: 1.3, bloom: 0.2, sat: 1.0 },
      update: (t) => { let who = -1; keys.forEach((k, i) => { const d = ease(at[i] - 0.05, at[i] + 0.06, t) * (1 - ease(at[i] + 0.2, at[i] + 0.36, t)), on = ease(at[i], at[i] + 0.06, t); k.G.position.y = 0.36 - d * 0.17; k.top.material.emissiveIntensity = on * (1.1 + d * 2.2); if (t > at[i] - 0.3) who = i; });
        const lk = who < 0 ? 0 : (who - 1) * 0.2, up = ease(at[2] + 0.55, at[2] + 0.95, t), dn = ease(at[0] - 0.4, at[0] - 0.1, t) * (1 - up);
        const reach = (i) => { const d = ease(at[i] - 0.28, at[i] - 0.02, t) * (1 - ease(at[i] + 0.2, at[i] + 0.42, t)); return d; }; const l = reach(0), r = Math.max(reach(1), reach(2)), rx = t < (at[1] + at[2]) / 2 ? 0.1 : 0.95;
        host.pose(t, v, { seed: 17, energy: 1.0, lean: 0.05 + dn * 0.06, look: [lk * (1 - up), dn * 0.2], tilt: up * 0.09, brow: up * 0.7, blinkAt: [at[2] + 0.75], hands: [[mix(0.9, 0.95, l), mix(-0.28, -0.12, l), mix(1.05, 1.5, l)], [mix(0.9, rx, r), mix(-0.28, -0.1, r), mix(1.05, 1.5, r)]] }); },
      camera: (t) => { const k = ease(0, 5.2, t); return cam(V(mix(0.35, 0.05, k), mix(1.65, 1.45, k), mix(6.9, 6.3, k)), V(0, mix(0.62, 0.75, k), 0.2), 32, 0.05, { focus: mix(6.2, 5.9, k) }); } };
  };

  S.end_slam = () => {
    const take = "end_slam", scene = newScene(0.2), L = LOOK.kiln; const wall = cyc(scene, L.wall); const host = createHost({ knitColor: L.knit, accent: L.accent }); rig(host, scene);
    const lights = [areaLight(scene, { pos: [3.6, 3.4, 3.8], target: [0, 1.4, 0], color: L.key, intensity: 190, size: 0.8, angle: 0.42, penumbra: 0.8, b1: 11, b2: 13 }), areaLight(scene, { pos: [-4.2, 3, -2.2], target: [0, 1.4, 0], color: L.rim, intensity: 230, size: 0.5, angle: 0.4, b1: 29, b2: 31 }), domeLight(scene, { color: 0xffb896, intensity: 0.55 })];
    const base = lights.map((l) => l.light.intensity), v = voiceOf(take), off = word(take, "deleted", 2).end + 0.02;
    return { scene, lights, frames: timing[take].frames, grade: { exposure: 1.25, bloom: 0.3, sat: 1.08 },
      update: (t) => { const k = 1 - ease(off, off + 0.09, t); lights.forEach((l, i) => { l.light.intensity = base[i] * (i === 1 ? Math.max(k, 0.05) : k); }); scene.environmentIntensity = 0.2 * Math.max(k, 0.03);
        host.pose(t, v, { seed: 19, energy: 0.7, look: [0, 0.02], brow: 0.2, blinkAt: [off + 0.55], hands: [[0.4, -0.5, 0.6], [0.4, -0.5, 0.6]] }); },
      camera: (t) => { const k = ease(0, 2.8, t); return cam(V(-0.12, 1.5, mix(3.35, 3.0, k)), V(0, 1.57, 0.2), 26, 0.06, { focus: mix(2.75, 2.4, k) }); } };
  };

  // ---------- B-roll ----------
  S.broll_slate = () => {
    const scene = newScene(0.35), wall = cyc(scene, 0xffffff), host = createHost({}); rig(host, scene, 0, -0.1, -1.4);
    const G = new THREE.Group(); scene.add(G); G.position.set(0.05, 0.36, 1.7); const wood = new THREE.MeshPhysicalMaterial({ color: 0xf0ebe0, roughness: 0.5 });
    const c = document.createElement("canvas"); c.width = 1200; c.height = 860; const g = c.getContext("2d"), tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    let drawn = 0; const draw = (n) => { if (drawn === n) return; drawn = n; g.fillStyle = "#16181a"; g.fillRect(0, 0, 1200, 860); g.strokeStyle = "#f0ebe0"; g.fillStyle = "#f0ebe0"; g.lineWidth = 5; g.beginPath(); g.moveTo(50, 250); g.lineTo(1150, 250); g.moveTo(50, 640); g.lineTo(1150, 640); g.moveTo(430, 250); g.lineTo(430, 640); g.moveTo(790, 250); g.lineTo(790, 640); g.stroke(); g.font = "600 108px 'Instrument Sans','Helvetica Neue',sans-serif"; g.fillText("The Opening", 56, 172); const lab = (s, x, y) => { g.font = "500 38px 'Instrument Sans','Helvetica Neue',sans-serif"; g.globalAlpha = 0.62; g.fillText(s, x, y); g.globalAlpha = 1; }; lab("Roll", 60, 305); lab("Scene", 455, 305); lab("Take", 815, 305); g.font = "600 270px 'Instrument Sans','Helvetica Neue',sans-serif"; g.fillText("A", 110, 585); g.fillText("1", 540, 585); g.fillText(String(n), 880, 585); lab("24 fps", 60, 740); lab("sync sound", 455, 740); lab("keep all of them", 815, 740); tex.needsUpdate = true; };
    const board = new THREE.Mesh(new RoundedBoxGeometry(2.4, 1.72, 0.08, 4, 0.03), new THREE.MeshPhysicalMaterial({ color: 0x16181a, roughness: 0.6 })); G.add(board); const face = new THREE.Mesh(new THREE.PlaneGeometry(2.36, 1.69), new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.55 })); face.position.z = 0.0415; G.add(face);
    const stripes = document.createElement("canvas"); stripes.width = 1024; stripes.height = 110; const q = stripes.getContext("2d"); q.fillStyle = "#f0ebe0"; q.fillRect(0, 0, 1024, 110); q.fillStyle = "#16181a"; for (let i = -1; i < 9; i++) { q.beginPath(); q.moveTo(i * 146, 110); q.lineTo(i * 146 + 73, 110); q.lineTo(i * 146 + 133, 0); q.lineTo(i * 146 + 60, 0); q.fill(); } const st = new THREE.CanvasTexture(stripes); st.colorSpace = THREE.SRGBColorSpace; st.anisotropy = 8; const st2 = st.clone(); st2.wrapS = THREE.RepeatWrapping; st2.repeat.x = -1; st2.needsUpdate = true;
    const bar = (t) => { const o = new THREE.Group(), b = new THREE.Mesh(new RoundedBoxGeometry(2.4, 0.26, 0.09, 4, 0.02), wood), f = new THREE.Mesh(new THREE.PlaneGeometry(2.36, 0.245), new THREE.MeshPhysicalMaterial({ map: t, roughness: 0.5 })); b.position.x = f.position.x = 1.2; f.position.z = 0.0465; o.add(b, f); return o; };
    const lo = bar(st), hi = bar(st2); lo.position.set(-1.2, 1.0, 0); hi.position.set(-1.2, 1.265, 0); G.add(lo, hi); shadow(G);
    for (const s of [-1, 1]) { const h = new THREE.Mesh(new THREE.SphereGeometry(0.2, 32, 24), host.M.shell); h.scale.set(0.8, 1.2, 0.8); h.position.set(s * 1.24, -0.45, 0.04); G.add(shadow(h)); }
    const key = areaLight(scene, { pos: [-3.6, 4.2, 6], target: [0, 0.8, 0.5], intensity: 260, size: 1, angle: 0.5, penumbra: 0.9, b1: 11, b2: 13 }), rim = areaLight(scene, { pos: [4.6, 3.8, -3.6], target: [0, 1, 0], intensity: 190, size: 0.6, angle: 0.4, b1: 29, b2: 31 }), dome = domeLight(scene, { intensity: 0.7 });
    const looks = ["linen", "kiln", "harbor"], dur = 0.75;
    return { scene, lights: [key, rim, dome], hardCuts: true, frames: 54, grade: { exposure: 1.2, bloom: 0.2, sat: 1.0 },
      update: (t) => { const i = Math.min(2, Math.floor(t / dur + 1e-4)), u = t - i * dur, L = LOOK[looks[i]]; draw(i + 1); wall.material.color.set(L.wall); host.M.knit.color.set(L.knit); host.M.accent.color.set(L.accent); key.light.color.set(L.key); rim.light.color.set(L.rim); dome.light.color.set(L.wall).lerp(new THREE.Color(0xffffff), 0.55);
        const cl = u < 0.3 ? 1 - ease(0.12, 0.3, u) ** 2.2 : 0, hit = u >= 0.3 ? Math.exp(-(u - 0.3) * 16) : 0; hi.rotation.z = 0.44 * cl + 0.05 * hit * Math.abs(Math.sin((u - 0.3) * 40)); G.position.y = 0.36 - hit * 0.035; G.rotation.set(0, [0.08, -0.14, 0.05][i], [0.02, -0.035, 0.03][i]); host.pose(t, silent, { seed: 2 + i, look: [0, 0], blinkAt: [i * dur + 0.33] }); },
      camera: (t) => { const i = Math.min(2, Math.floor(t / dur + 1e-4)); return [cam(V(0.1, 0.95, 6.2), V(0.02, 0.92, 1.9), 34, 0.07), cam(V(-0.9, 0.7, 5.7), V(0.05, 0.86, 1.9), 34, 0.07), cam(V(0.6, 1.1, 5.4), V(0, 0.8, 1.9), 34, 0.07)][i]; } };
  };

  S.broll_quiet = () => {
    const scene = newScene(0.05); const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 40), new THREE.MeshPhysicalMaterial({ color: 0x23262b, roughness: 0.38 })); floor.rotation.x = -Math.PI / 2; floor.position.y = FLOOR; floor.receiveShadow = true; scene.add(floor);
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(60, 30), new THREE.MeshStandardMaterial({ color: 0x1c1f24, roughness: 1 })); wall.position.z = -5; wall.receiveShadow = true; scene.add(wall);
    const X = [-3.1, 0, 3.1], looks = ["harbor", "linen", "kiln"], hosts = X.map((x, i) => { const L = LOOK[looks[i]], h = createHost({ knitColor: L.knit, accent: L.accent }); rig(h, scene, x, 0, 0); stool(scene, x, 0); legs(scene, h, x, 0); return h; });
    const cols = [0x9fdcf2, 0xffe9c4, 0xff9a62]; const lights = X.map((x, i) => areaLight(scene, { pos: [x + 0.2, 8.4, 2.4], target: [x, 0, 0], color: cols[i], intensity: 420, size: 0.32, angle: 0.24, penumbra: 0.5, b1: [11, 29, 37][i], b2: [13, 31, 41][i] })); lights.push(domeLight(scene, { color: 0x6a7a92, intensity: 0.1 }));
    const pick = word("body", "quiet", 1).start, others = word("body", "quiet", 5).start - pick, quiet = word("body", "quiet", 7).start - pick, v = voiceOf("body");
    return { scene, lights, frames: 62, grade: { exposure: 1.15, bloom: 0.2, sat: 1.1, vig: 0.4 },
      update: (t) => { const off = [others, 99, quiet].map((a) => ease(a + 0.02, a + 0.14, t)); hosts.forEach((h, i) => { const k = off[i]; h.pose(t, i === 1 ? (x) => v(x + pick) : (x) => { const q = v(x + pick + (i ? 0.13 : -0.1)); return { open: q.open * (1 - k), bright: q.bright, energy: q.energy * (1 - k) }; }, { seed: 31 + i * 5, energy: 1, look: [0, k * 0.55], power: 1 - k * 0.985 }); lights[i].light.intensity = 420 * (1 - k * 0.985); }); },
      camera: (t) => { const k = t / 2.6; return cam(V(0, mix(0.7, 0.8, k), mix(11.4, 10.4, k)), V(0, -0.1, 0), 34, 0.05, {}); } };
  };
  return S;
}
