// Offline accumulation renderer. Every output frame averages many cheap passes,
// each with a different point on the area lights, sky direction, lens position,
// sub-pixel offset and shutter time. That gives soft shadows, ambient occlusion,
// depth of field, anti-aliasing and motion blur from a plain rasterizer.
import * as THREE from "three";

export const W = 1280, H = 720;

const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
const disc = (u, v) => { const r = Math.sqrt(u), a = v * Math.PI * 2; return [r * Math.cos(a), r * Math.sin(a)]; };

const quadVert = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }`;

export function createEngine() {
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.BasicShadowMap;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.getContext().getExtension("EXT_float_blend");
  document.body.appendChild(renderer.domElement);

  const rt = (w, h, type = THREE.FloatType) => new THREE.WebGLRenderTarget(w, h, { type, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
  const beauty = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType });
  const accum = rt(W, H);
  const b1 = rt(W / 4, H / 4, THREE.HalfFloatType), b2 = rt(W / 4, H / 4, THREE.HalfFloatType);
  const out = new THREE.WebGLRenderTarget(W, H, { type: THREE.UnsignedByteType, depthBuffer: false });

  const qScene = new THREE.Scene();
  const qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  qScene.add(quad);
  const mat = (frag, uniforms, extra = {}) => new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader: `varying vec2 vUv; ${frag}`, uniforms, depthTest: false, depthWrite: false, toneMapped: false, ...extra });
  const addMat = mat(`uniform sampler2D t; uniform float k; void main(){ gl_FragColor=vec4(min(texture2D(t,vUv).rgb,vec3(24.))*k,1.); }`,
    { t: { value: beauty.texture }, k: { value: 1 } }, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation });
  const brightMat = mat(`uniform sampler2D t; void main(){ vec3 c=vec3(0.); for(int x=0;x<4;x++)for(int y=0;y<4;y++){ c+=texture2D(t,vUv+(vec2(x,y)-1.5)/vec2(${W}.,${H}.)).rgb; } c/=16.; gl_FragColor=vec4(max(c-1.1,0.),1.); }`, { t: { value: accum.texture } });
  const blurMat = mat(`uniform sampler2D t; uniform vec2 d; void main(){ vec3 c=vec3(0.); float s=0.; for(int i=-14;i<=14;i++){ float w=exp(-float(i*i)/70.); c+=texture2D(t,vUv+d*float(i)).rgb*w; s+=w; } gl_FragColor=vec4(c/s,1.); }`, { t: { value: null }, d: { value: new THREE.Vector2() } });
  const gradeMat = mat(`
    uniform sampler2D t, b; uniform float exposure, bloom, sat, vig, lift; uniform vec3 tint;
    float h(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
    vec3 agx(vec3 v){
      const mat3 m=mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104);
      const mat3 mi=mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116);
      v=m*v; v=clamp(log2(max(v,1e-10)),-12.47393,4.026069); v=(v+12.47393)/16.5;
      vec3 x2=v*v,x4=x2*x2; v=15.5*x4*x2-40.14*x4*v+31.96*x4-6.868*x2*v+.4298*x2+.1191*v-.00232;
      float l=dot(v,vec3(.2126,.7152,.0722)); v=pow(max(v,0.),vec3(1.22)); v=l+(v-l)*1.22; v=mi*v; return clamp(v,0.,1.); }
    void main(){
      vec3 c=texture2D(t,vUv).rgb+texture2D(b,vUv).rgb*bloom; c*=exposure*tint;
      vec2 q=(vUv-.5)*vec2(1.12,1.); c*=1.-vig*smoothstep(.18,.86,dot(q,q)*2.2);
      c=agx(c); float l=dot(c,vec3(.2126,.7152,.0722)); c=l+(c-l)*sat; c=lift+c*(1.-lift);
      c+=(h(gl_FragCoord.xy)+h(gl_FragCoord.yx+7.)-1.)/255.; gl_FragColor=vec4(c,1.); }`,
    { t: { value: accum.texture }, b: { value: b1.texture }, exposure: { value: 1 }, bloom: { value: 0.5 }, sat: { value: 1 }, vig: { value: 0.35 }, lift: { value: 0.012 }, tint: { value: new THREE.Vector3(1, 1, 1) } });
  const pass = (m, target) => { quad.material = m; renderer.setRenderTarget(target); renderer.render(qScene, qCam); };

  const cam = new THREE.PerspectiveCamera(30, W / H, 0.1, 80);
  const right = new THREE.Vector3(), up = new THREE.Vector3(), fwd = new THREE.Vector3(), v = new THREE.Vector3();

  /** Render one finished frame of `shot` at time `t`. */
  function frame(shot, t, samples, shutter) {
    const { scene, lights } = shot;
    renderer.autoClear = true;
    renderer.setRenderTarget(accum); renderer.setClearColor(0x000000, 0); renderer.clear();
    addMat.uniforms.k.value = 1 / samples;
    for (let s = 0; s < samples; s++) {
      const u = (b) => halton(s + 1, b);
      shot.update(Math.max(0, t + (u(23) - 0.5) * shutter));
      for (const L of lights) {
        if (L.dome) {
          const z = 0.12 + 0.88 * u(5), a = u(7) * Math.PI * 2, r = Math.sqrt(1 - z * z);
          L.light.position.copy(L.center).add(v.set(r * Math.cos(a), z, r * Math.sin(a)).multiplyScalar(14));
          L.light.target.position.copy(L.center);
        } else {
          const [dx, dy] = disc(u(L.b1 ?? 11), u(L.b2 ?? 13));
          fwd.copy(L.target).sub(L.pos).normalize(); right.crossVectors(fwd, THREE.Object3D.DEFAULT_UP).normalize(); up.crossVectors(right, fwd);
          L.light.position.copy(L.pos).addScaledVector(right, dx * L.size).addScaledVector(up, dy * L.size);
          L.light.target.position.copy(L.target);
        }
        L.light.target.updateMatrixWorld();
      }
      const c = shot.camera(t + (u(23) - 0.5) * shutter);
      cam.fov = c.fov; cam.position.copy(c.pos); cam.up.set(c.roll ?? 0, 1, 0); cam.lookAt(c.target); cam.updateMatrixWorld();
      cam.matrixWorld.extractBasis(right, up, fwd);
      const dist = c.focus ?? c.pos.distanceTo(c.target);
      const [lx, ly] = disc(u(2), u(3)); const ax = lx * c.aperture, ay = ly * c.aperture;
      cam.position.addScaledVector(right, ax).addScaledVector(up, ay);
      cam.updateMatrixWorld(); cam.updateProjectionMatrix();
      const e = cam.projectionMatrix.elements;
      e[8] += -e[0] * ax / dist + ((u(17) - 0.5) * 2) / W; e[9] += -e[5] * ay / dist + ((u(19) - 0.5) * 2) / H;
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      renderer.setRenderTarget(beauty); renderer.render(scene, cam);
      renderer.autoClear = false; pass(addMat, accum); renderer.autoClear = true;
    }
    pass(brightMat, b1);
    for (const r of [1, 2.2]) {
      blurMat.uniforms.t.value = b1.texture; blurMat.uniforms.d.value.set(r * 4 / W, 0); pass(blurMat, b2);
      blurMat.uniforms.t.value = b2.texture; blurMat.uniforms.d.value.set(0, r * 4 / H); pass(blurMat, b1);
    }
    const g = { exposure: 1, bloom: 0.5, sat: 1.05, vig: 0.35, lift: 0.012, tint: [1, 1, 1], ...(typeof shot.grade === "function" ? shot.grade(t) : shot.grade) };
    for (const k of ["exposure", "bloom", "sat", "vig", "lift"]) gradeMat.uniforms[k].value = g[k];
    gradeMat.uniforms.tint.value.set(...g.tint);
    pass(gradeMat, out);
    pass(gradeMat, null);
  }
  const buf = new Uint8Array(W * H * 4);
  const read = () => { renderer.readRenderTargetPixels(out, 0, 0, W, H, buf); return buf; };
  return { renderer, frame, read };
}

export function areaLight(scene, { pos, target, color = 0xffffff, intensity = 60, size = 1, angle = 0.6, penumbra = 0.6, shadow = 1024, b1, b2, far = 30 }) {
  const light = new THREE.SpotLight(color, intensity, 0, angle, penumbra, 2);
  light.castShadow = true; light.shadow.mapSize.set(shadow, shadow); light.shadow.camera.near = 0.5; light.shadow.camera.far = far;
  light.shadow.bias = -0.0006; light.shadow.normalBias = 0.02;
  scene.add(light, light.target);
  return { light, pos: new THREE.Vector3(...pos), target: new THREE.Vector3(...target), size, b1, b2 };
}
export function domeLight(scene, { color = 0xffffff, intensity = 1, center = [0, 1.6, 0], span = 6 }) {
  const light = new THREE.DirectionalLight(color, intensity);
  light.castShadow = true; light.shadow.mapSize.set(1024, 1024);
  Object.assign(light.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 1, far: 34 });
  light.shadow.bias = -0.0008; light.shadow.normalBias = 0.03;
  scene.add(light, light.target);
  return { light, dome: true, center: new THREE.Vector3(...center) };
}
