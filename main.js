/* ============================================================
   시안 D — QUARRY
   원석 하나가 스크롤을 따라 건물이 된다.

     01 원석 → 02 할석 → 03 마감 → 04 재단 → 05 포장 → 06 건축(조립)
     → (홀드) → 포천석 타일 다이브 → 석종 4장 전개 → 문의

   · 조각 변위는 절단면 가장자리까지 가중 적용(용접) — 겉면만 변위하면
     분리 시 절단면과 어긋나 금·구멍이 보인다 (7차 피드백)
   · 층(레이어) 단위 강체 변환 — 조각별 회전은 층 안에 금을 만든다
   · 카메라: 구간별 보간 (사용자 피드백 — 스플라인보다 매끄러움)
   · 파사드: pixelcity(skeeto) 창문 아틀라스 확장 — 면별 전용 텍스처
     (멀리언·유리 반사·블라인드) + 고전 파사드 문법
     (기단 → 기둥열 → 창턱 → 코니스 → 파라펫 → 옥탑)
   · 석종 공개: 3D 타일 4장이 포천석 뒤에서 옆으로 전개, 미세 회전
   · 물리엔진(rapier)은 검토 후 제외 — 판이 정확한 자리에 놓여야
     하는 건축 연출이라 결정적 키프레임이 맞다
   ============================================================ */

import * as THREE from 'three';
import { RoomEnvironment }   from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer }    from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass }        from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass }   from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass }        from 'three/addons/postprocessing/OutputPass.js';

const canvas  = document.getElementById('gl');
const stage   = document.getElementById('stage');
const loadEl  = document.getElementById('load');
const loadN   = document.getElementById('loadN');
const loadBar = document.getElementById('loadBar');
const railBar = document.getElementById('railBar');
const railLis = [...document.querySelectorAll('.rail li')];

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* 검증용 — ?p=0..1 전체 선형 매핑 (로더·스냅·감쇠 생략) */
const forcedP = (() => {
  const v = new URLSearchParams(location.search).get('p');
  return v === null ? null : Math.min(1, Math.max(0, parseFloat(v)));
})();

function can3D(){
  if (reduced) return false;
  const probe = document.createElement('canvas');   // ⚠️ 실제 캔버스로 검사하면 속성이 고정된다
  if (!probe.getContext('webgl2')) return false;
  const cores = navigator.hardwareConcurrency || 4;
  if (matchMedia('(pointer: coarse)').matches && cores < 6) return false;
  return true;
}

if (!can3D()){ canvas.remove(); loadEl.classList.add('is-done'); document.body.classList.add('hero-in'); }
else boot();

function boot(){

/* 디버그 플래그 — ?nobloom (블룸 없이 원본 렌더) */
const DBG = new URLSearchParams(location.search);

/* 저사양 티어 — can3D는 통과했지만 코어가 적은 터치 기기: 해상도·섀도만 낮춘다 */
const lowTier = matchMedia('(pointer: coarse)').matches && (navigator.hardwareConcurrency || 8) < 8;

/* ============ 결정적 노이즈 ============ */
function hash3(x,y,z){ const n = Math.sin(x*127.1 + y*311.7 + z*74.7)*43758.5453; return n - Math.floor(n); }
function noise3(x,y,z){
  const xi=Math.floor(x), yi=Math.floor(y), zi=Math.floor(z);
  const xf=x-xi, yf=y-yi, zf=z-zi;
  const u=xf*xf*(3-2*xf), v=yf*yf*(3-2*yf), w=zf*zf*(3-2*zf);
  const L=(a,b,t)=>a+(b-a)*t;
  return L(L(L(hash3(xi,yi,zi),hash3(xi+1,yi,zi),u), L(hash3(xi,yi+1,zi),hash3(xi+1,yi+1,zi),u), v),
           L(L(hash3(xi,yi,zi+1),hash3(xi+1,yi,zi+1),u), L(hash3(xi,yi+1,zi+1),hash3(xi+1,yi+1,zi+1),u), v), w);
}
function fbm(x,y,z){ let s=0,a=.5,f=1; for(let i=0;i<4;i++){ s+=a*noise3(x*f,y*f,z*f); f*=2.03; a*=.5; } return s; }

/* ============ 볼더 — 반평면 15장의 볼록 교집합 ============ */
const PLANES = (() => {
  const out = [];
  for (let i = 0; i < 15; i++){
    const y = 1 - (i / 14) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y*y));
    const th = i * 2.399963;
    const n = new THREE.Vector3(
      Math.cos(th)*r + (hash3(i,1,2)-.5)*.45,
      y             + (hash3(i,3,4)-.5)*.45,
      Math.sin(th)*r + (hash3(i,5,6)-.5)*.45
    ).normalize();
    out.push({ n, d: 1.34 + hash3(i,7,8)*0.62 });
  }
  return out;
})();

const _dir = new THREE.Vector3();
const _ts = new Float64Array(PLANES.length);
function hullRadius(dx, dy, dz){
  _dir.set(dx, dy, dz).normalize();
  let m = Infinity, n = 0;
  for (const pl of PLANES){
    const dot = pl.n.x*_dir.x + pl.n.y*_dir.y + pl.n.z*_dir.z;
    if (dot > 1e-4){ const t = pl.d / dot; _ts[n++] = t; if (t < m) m = t; }
  }
  if (m === Infinity) return 1.6;
  /* soft-min — hard min은 파셋 경계에 날카로운 골을 만들어
     조립 상태에서 금 간 것처럼 보인다. 모서리를 필렛 처리한다. */
  const K = .11;
  let s = 0;
  for (let i = 0; i < n; i++) s += Math.exp(-(_ts[i] - m) / K);
  return m - K * Math.log(s);
}

function displaceW(wx, wy, wz, out){
  const len = Math.hypot(wx, wy, wz) || 1e-5;
  const dx = wx/len, dy = wy/len, dz = wz/len;
  const R0 = hullRadius(dx, dy, dz);
  /* ⚠️ 노이즈는 반드시 "방향의 껍질 표면점"에서 샘플링한다.
     상자 정점 위치에서 샘플링하면 반경이 방향만의 함수가 아니게 되어
     광선이 비스듬한 모서리 근처에서 표면이 자기 위로 접히고(fold),
     접힌 밑면이 가로 띠(금·겹침)로 드러난다. 방향 기반이면 표면이
     엄밀히 별모양(star-shaped)이라 접힘·틈이 원천적으로 없다. */
  const sx = dx*R0, sy = dy*R0, sz = dz*R0;
  const R = R0 * (1
     + (fbm(sx*1.25+11, sy*1.25, sz*1.25) - .5) * .13
     + (fbm(sx*3.9 +31, sy*3.9,  sz*3.9)  - .5) * .05
     + (fbm(sx*9.5 +57, sy*9.5,  sz*9.5)  - .5) * .014);
  out[0] = dx*R; out[1] = dy*R; out[2] = dz*R;
}

/* ============ 화강석 텍스처 — 석종별 파라미터 ============ */
function granite({ base, blotch, light, pink, mid, dark, darkP }, size = 1024){
  const c = document.createElement('canvas'); c.width = c.height = size;
  const x = c.getContext('2d');
  x.fillStyle = base; x.fillRect(0,0,size,size);
  for (let i = 0; i < 240; i++){
    const r = 60 + Math.random()*170, px = Math.random()*size, py = Math.random()*size;
    const g = x.createRadialGradient(px,py,0,px,py,r);
    const v = blotch[0] + Math.random()*blotch[1];
    g.addColorStop(0, `rgba(${v},${v},${v-3},.13)`); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(0,0,size,size);
  }
  for (let i = 0; i < 26000; i++){
    const px = Math.random()*size, py = Math.random()*size, r = .6 + Math.random()*3.0, t = Math.random();
    if (t < .40){ const v = light[0]+Math.random()*light[1]; x.fillStyle = `rgba(${v},${v},${v-4},${.26+Math.random()*.44})`; }
    else if (t < .40 + pink){ x.fillStyle = `rgba(${210+Math.random()*34},${190+Math.random()*26},${184+Math.random()*24},${.18+Math.random()*.28})`; }
    else if (t < 1 - darkP){ const v = mid[0]+Math.random()*mid[1]; x.fillStyle = `rgba(${v},${v},${v+3},${.20+Math.random()*.34})`; }
    else { const v = dark[0]+Math.random()*dark[1]; x.fillStyle = `rgba(${v},${v},${v+4},${.26+Math.random()*.30})`; }
    x.beginPath(); x.ellipse(px,py,r,r*(.55+Math.random()*.9),Math.random()*Math.PI,0,Math.PI*2); x.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
/* 운모 스파클 roughnessMap — 화강석의 국소 저조도 반점.
   기저 ≈ .88(224), 점 = 낮은 조도(반짝임). material.roughness는 1.0으로 두고
   기저 거칠기를 맵에 인코딩한다 (roughness × map = 유효 거칠기). */
function sparkleTex(size = 512){
  const c = document.createElement('canvas'); c.width = c.height = size;
  const x = c.getContext('2d');
  x.fillStyle = '#ededed'; x.fillRect(0,0,size,size);
  for (let i = 0; i < 2600; i++){
    const px = Math.random()*size, py = Math.random()*size, r = .5 + Math.random()*1.1;
    const v = 40 + Math.random()*50;
    x.fillStyle = `rgba(${v},${v},${v},${.5 + Math.random()*.5})`;
    x.beginPath(); x.arc(px,py,r,0,Math.PI*2); x.fill();
  }
  for (let i = 0; i < 60; i++){
    const px = Math.random()*size, py = Math.random()*size, r = 8 + Math.random()*26;
    const g = x.createRadialGradient(px,py,0,px,py,r);
    g.addColorStop(0, 'rgba(150,150,150,.35)'); g.addColorStop(1, 'rgba(224,224,224,0)');
    x.fillStyle = g; x.beginPath(); x.arc(px,py,r,0,Math.PI*2); x.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/* 원석 디테일 노멀맵 — three.js는 normalMap이 있으면 bumpMap을 무시하므로
   (normal_fragment_maps의 #elif) 저주파 블롭 + 중간 주파 입자를 하나의
   하이트필드로 합성해 노멀맵 1장으로 굽는다.
   ⚠️ 고주파는 조명을 죽인다(§5.7) — 중간 주파까지만, 블러 후 변환. */
function stoneNormalTex(size = 512){
  const c = document.createElement('canvas'); c.width = c.height = size;
  const x = c.getContext('2d');
  x.fillStyle = '#808080'; x.fillRect(0,0,size,size);
  x.filter = 'blur(3px)';
  for (let i = 0; i < 140; i++){
    const r = 26 + Math.random()*82, px = Math.random()*size, py = Math.random()*size;
    const g = x.createRadialGradient(px,py,0,px,py,r);
    const v = Math.random() < .5 ? 40 : 210;
    g.addColorStop(0, `rgba(${v},${v},${v},.42)`); g.addColorStop(1, 'rgba(128,128,128,0)');
    x.fillStyle = g; x.beginPath(); x.arc(px,py,r,0,Math.PI*2); x.fill();
  }
  x.filter = 'blur(1px)';
  for (let i = 0; i < 2200; i++){
    const r = 2 + Math.random()*5, v = Math.random() < .5 ? 96 : 160;
    x.fillStyle = `rgba(${v},${v},${v},.30)`;
    x.beginPath(); x.arc(Math.random()*size, Math.random()*size, r, 0, Math.PI*2); x.fill();
  }
  x.filter = 'none';
  const img = x.getImageData(0,0,size,size);
  const nc = document.createElement('canvas'); nc.width = nc.height = size;
  const nctx = nc.getContext('2d');
  const outImg = nctx.createImageData(size,size);
  const hAt = (X,Y) => img.data[(((Y+size)%size)*size + ((X+size)%size))*4] / 255;
  const S = 2.2;
  for (let y = 0; y < size; y++){
    for (let px = 0; px < size; px++){
      const gx = (hAt(px+1,y) - hAt(px-1,y)) * S;
      const gy = (hAt(px,y+1) - hAt(px,y-1)) * S;
      const inv = 1/Math.hypot(gx,gy,1);
      const o = (y*size+px)*4;
      outImg.data[o]   = Math.round((-gx*inv*.5+.5)*255);
      outImg.data[o+1] = Math.round((-gy*inv*.5+.5)*255);
      outImg.data[o+2] = Math.round((inv*.5+.5)*255);
      outImg.data[o+3] = 255;
    }
  }
  nctx.putImageData(outImg,0,0);
  const t = new THREE.CanvasTexture(nc);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/* 범프는 저주파 전용 — 고주파를 물리면 노멀이 산란돼 조명이 죽는다
   (건물 석재·쇼케이스 타일용 — 원석 재질은 위의 노멀맵을 쓴다) */
function bumpTex(size = 512){
  const c = document.createElement('canvas'); c.width = c.height = size;
  const x = c.getContext('2d');
  x.fillStyle = '#808080'; x.fillRect(0,0,size,size);
  x.filter = 'blur(3px)';
  for (let i = 0; i < 140; i++){
    const r = 26 + Math.random()*82, px = Math.random()*size, py = Math.random()*size;
    const g = x.createRadialGradient(px,py,0,px,py,r);
    const v = Math.random() < .5 ? 40 : 210;
    g.addColorStop(0, `rgba(${v},${v},${v},.42)`); g.addColorStop(1, 'rgba(128,128,128,0)');
    x.fillStyle = g; x.beginPath(); x.arc(px,py,r,0,Math.PI*2); x.fill();
  }
  x.filter = 'none';
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
/* pixelcity 기법 확장 — 창 1칸 = 64px 고해상 셀.
   map(멀리언 프레임 + 유리 하늘반사)과 emissiveMap(점등 창)을 분리해
   불 꺼진 창도 유리로 읽히게 한다. 밴드·면마다 전용 텍스처라 반복이 없다. */
function windowMaps(cols, litRatio){
  const W = cols*64, H = 128;
  const cm = document.createElement('canvas'); cm.width = W; cm.height = H;
  const ce = document.createElement('canvas'); ce.width = W; ce.height = H;
  const m = cm.getContext('2d'), e = ce.getContext('2d');
  m.fillStyle = '#181b1f'; m.fillRect(0,0,W,H);
  e.fillStyle = '#000';    e.fillRect(0,0,W,H);
  for (let i = 0; i < cols; i++){
    const x0 = i*64;
    const g = m.createLinearGradient(0, 10, 0, 118);          // 유리 — 하늘 반사
    g.addColorStop(0, '#2b333e'); g.addColorStop(.55, '#161c24'); g.addColorStop(1, '#0f1319');
    m.fillStyle = g; m.fillRect(x0+5, 10, 54, 108);
    m.fillStyle = '#14171b'; m.fillRect(x0+30, 10, 4, 108);   // 세로 멀리언
    m.fillStyle = 'rgba(255,255,255,.09)'; m.fillRect(x0+5, 112, 54, 3);   // 하단 프레임 하이라이트
    if (Math.random() < litRatio){
      const warm = Math.random() < .84;
      const b = .45 + Math.random()*.55;
      const panes = Math.random() < .35 ? [Math.random() < .5 ? 0 : 1] : [0, 1];  // 반쪽 점등
      for (const pn of panes){
        const px = x0 + 6 + pn*29, pw = 24;
        const gg = e.createLinearGradient(0, 10, 0, 118);
        if (warm){ gg.addColorStop(0, `rgba(255,214,164,${b})`);   gg.addColorStop(1, `rgba(255,176,120,${b*.72})`); }
        else     { gg.addColorStop(0, `rgba(205,222,255,${b*.7})`); gg.addColorStop(1, `rgba(160,185,225,${b*.5})`); }
        e.fillStyle = gg; e.fillRect(px, 10, pw, 108);
        if (Math.random() < .55){                              // 블라인드·가구 실루엣
          const hh = 18 + Math.random()*34;
          e.fillStyle = 'rgba(0,0,0,.5)';
          e.fillRect(px, Math.random() < .5 ? 10 : 118 - hh, pw, hh);
        }
      }
    }
  }
  const mk = c => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
  return { map: mk(cm), emissive: mk(ce) };
}
function glassBandMat(cols, litRatio){
  const w = windowMaps(cols, litRatio);
  return new THREE.MeshStandardMaterial({
    map: w.map, color: 0xffffff, roughness: .14, metalness: .86, envMapIntensity: 1.25,
    emissive: 0xffffff, emissiveMap: w.emissive, emissiveIntensity: 0,
  });
}

/* 석종 4종 — 히어로에 필요한 포천석만 즉시 생성.
   나머지 3종(각 1024px, 타원 2.6만 회)은 첫 프레임 이후 idle 체인에서 생성해
   첫 페인트 전 메인 스레드 블로킹을 줄인다 (쇼케이스는 u≥8에서야 보인다). */
const albedo = granite({ base:'#bfc0bb', blotch:[164,64], light:[206,48], pink:.20, mid:[160,44], dark:[50,34], darkP:.13 });     // 포천석
const GAP_P = { base:'#c5c7c1', blotch:[172,56], light:[208,30], pink:.10, mid:[172,38], dark:[76,30], darkP:.07 };               // 가평석 — 뽀얀 회백 (블룸 한계 아래로)
const GOH_P = { base:'#6e7173', blotch:[104,44], light:[148,40], pink:0,   mid:[110,34], dark:[34,24], darkP:.22 };               // 고흥석
const MAC_P = { base:'#45464a', blotch:[70,30],  light:[118,34], pink:0,   mid:[74,26],  dark:[16,18], darkP:.30 };               // 마천석
const bumpM    = bumpTex();
const sparkleM = sparkleTex();
const stoneNrm = stoneNormalTex();

/* idle 지연 작업 큐 — 첫 프레임 후 하나씩 실행 */
const lazyTasks = [];
let lazyDone = false;
function runLazy(){
  const t = lazyTasks.shift();
  if (!t){ lazyDone = true; return; }
  t();
  /* rIC는 헤드리스·가상시간에서 발화하지 않을 수 있다 — 타이머로 간격만 준다 */
  setTimeout(runLazy, 32);
}

/* ============ 렌더러 · 씬 ============ */
const renderer = new THREE.WebGLRenderer({ canvas, antialias:true, alpha:false, powerPreference:'high-performance' });
renderer.setClearColor(0x070809, 1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x070809, 0.030);
const camera = new THREE.PerspectiveCamera(38, 1, .2, 150);   // near/far 조임 — 깊이 정밀도

{
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.40;
  pmrem.dispose();
}

/* ============ 조각 ============ */
const NX = 3, NY = 4, NZ = 3;
const PW = .80, PH = .54, PD = .80;
const GROUND = -1.58;

const COL   = 1.22;
const PITCH = 1.90;
const BASE  = GROUND + .62;
const FZ    = 2.14;
const SIDEX = 2.44;
const TOPY  = BASE + 5*PITCH + .60;

const group = new THREE.Group();
scene.add(group);

/* 원석·조각 공유 재질 — bumpMap 대신 노멀맵(저주파 블롭+중간 주파 입자 합성),
   운모 스파클은 roughnessMap으로 (기저 거칠기 .88을 맵에 인코딩, roughness=1) */
const material = new THREE.MeshStandardMaterial({
  map: albedo,
  normalMap: stoneNrm, normalScale: new THREE.Vector2(.55, .55),
  roughnessMap: sparkleM,
  color: 0xffffff, roughness: 1.0, metalness: 0, envMapIntensity: .55,
});

const pieces = [];
let idx = 0;

const _v = new THREE.Vector3(), _n = new THREE.Vector3();
const _p0 = [0,0,0], _pA = [0,0,0], _pB = [0,0,0];
const AXES = [new THREE.Vector3(1,0,0), new THREE.Vector3(0,1,0), new THREE.Vector3(0,0,1)];

for (let iy = 0; iy < NY; iy++){
  for (let ix = 0; ix < NX; ix++){
    for (let iz = 0; iz < NZ; iz++){

      const geo = new THREE.BoxGeometry(PW, PH, PD, 18, 13, 18);
      const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
      const count = pos.count;

      const ox = (ix - (NX-1)/2) * PW;
      const oy = (iy - (NY-1)/2) * PH;
      const oz = (iz - (NZ-1)/2) * PD;

      const onNX = ix === 0, onPX = ix === NX-1;
      const onNY = iy === 0, onPY = iy === NY-1;
      const onNZ = iz === 0, onPZ = iz === NZ-1;

      const mpDelta = new Float32Array(count * 3);
      const mnDelta = new Float32Array(count * 3);

      for (let i = 0; i < count; i++){
        _v.fromBufferAttribute(pos, i);
        _n.fromBufferAttribute(nor, i);
        const wx = _v.x + ox, wy = _v.y + oy, wz = _v.z + oz;

        const ax = Math.abs(_n.x) > .9 ? 0 : Math.abs(_n.y) > .9 ? 1 : 2;
        const S = .40;
        if (ax === 0)      uv.setXY(i, wz*S, wy*S);
        else if (ax === 1) uv.setXY(i, wx*S, wz*S);
        else               uv.setXY(i, wx*S, wy*S);

        let outward = false;
        if (_n.x < -.9 && onNX) outward = true;
        if (_n.x >  .9 && onPX) outward = true;
        if (_n.y < -.9 && onNY) outward = true;
        if (_n.y >  .9 && onPY) outward = true;
        if (_n.z < -.9 && onNZ) outward = true;
        if (_n.z >  .9 && onPZ) outward = true;

        /* 용접 가중치 — 노출면에서 절단면 안쪽으로 갈수록 변위를 줄인다.
           깊이는 조각 자기 좌표라 이웃 조각과 대칭 → 절단면끼리도 일치한다. */
        let w = 0;
        if (onNX) w = Math.max(w, 1 - (_v.x + PW/2) / PW);
        if (onPX) w = Math.max(w, 1 - (PW/2 - _v.x) / PW);
        if (onNY) w = Math.max(w, 1 - (_v.y + PH/2) / PH);
        if (onPY) w = Math.max(w, 1 - (PH/2 - _v.y) / PH);
        if (onNZ) w = Math.max(w, 1 - (_v.z + PD/2) / PD);
        if (onPZ) w = Math.max(w, 1 - (PD/2 - _v.z) / PD);
        w = w <= 0 ? 0 : w >= 1 ? 1 : w*w*(3-2*w);

        displaceW(wx, wy, wz, _p0);

        if (outward){
          mpDelta[i*3]   = _p0[0] - wx;
          mpDelta[i*3+1] = _p0[1] - wy;
          mpDelta[i*3+2] = _p0[2] - wz;
        } else {
          /* 절단면 용접 — 가장자리(w=1)가 겉면 변위를 따라가 조각이 분리돼도
             틈이 없다. 단 0.4% 인셋: 가장자리를 겉면과 "정확히 같은" 위치에 두면
             조립 상태에서 껍질 폴리라인 픽셀을 두고 깊이 경합이 일어나
             아래를 향한 절단면이 가는 금처럼 비친다. 6mm쯤 안쪽이면 경합이 없고,
             분리 상태에서는 식별 불가능한 차이다. */
          const lenV = Math.hypot(wx, wy, wz) || 1e-5;
          const kR   = Math.hypot(_p0[0], _p0[1], _p0[2]) / lenV;
          const c    = (1 + (kR - 1) * w) * (1 - .004 * w);
          mpDelta[i*3]   = wx * (c - 1);
          mpDelta[i*3+1] = wy * (c - 1);
          mpDelta[i*3+2] = wz * (c - 1);
          continue;   // 절단면은 평평한 노멀 유지 — 톱 단면답게
        }

        /* 접선 기저를 정점 "방향"에서 유도 — 상자 면 축 기반이면 같은 위치의
           정점이 소속 면에 따라 다른 노멀을 받아, 면 경계마다 어두운 띠(금)가 생긴다.
           방향 기반이면 노멀이 월드 위치만의 함수라 어떤 면 경계에서도 이음이 없다. */
        const lv = Math.hypot(wx, wy, wz) || 1e-5;
        const dx = wx/lv, dy = wy/lv, dz = wz/lv;
        let ux = 0, uy = 1, uz = 0;
        if (Math.abs(dy) > .9){ ux = 1; uy = 0; }
        let t1x = uy*dz - uz*dy, t1y = uz*dx - ux*dz, t1z = ux*dy - uy*dx;
        const t1l = Math.hypot(t1x,t1y,t1z) || 1e-6;
        t1x/=t1l; t1y/=t1l; t1z/=t1l;
        const t2x = dy*t1z - dz*t1y, t2y = dz*t1x - dx*t1z, t2z = dx*t1y - dy*t1x;
        const e = .035;
        displaceW(wx + t1x*e, wy + t1y*e, wz + t1z*e, _pA);
        displaceW(wx + t2x*e, wy + t2y*e, wz + t2z*e, _pB);
        let nx = (_pA[1]-_p0[1])*(_pB[2]-_p0[2]) - (_pA[2]-_p0[2])*(_pB[1]-_p0[1]);
        let ny = (_pA[2]-_p0[2])*(_pB[0]-_p0[0]) - (_pA[0]-_p0[0])*(_pB[2]-_p0[2]);
        let nz = (_pA[0]-_p0[0])*(_pB[1]-_p0[1]) - (_pA[1]-_p0[1])*(_pB[0]-_p0[0]);
        const nl = Math.hypot(nx,ny,nz) || 1e-6;
        nx/=nl; ny/=nl; nz/=nl;
        if (nx*dx + ny*dy + nz*dz < 0){ nx=-nx; ny=-ny; nz=-nz; }
        mnDelta[i*3]   = nx - _n.x;
        mnDelta[i*3+1] = ny - _n.y;
        mnDelta[i*3+2] = nz - _n.z;
      }
      uv.needsUpdate = true;

      geo.morphAttributes.position = [ new THREE.BufferAttribute(mpDelta, 3) ];
      geo.morphAttributes.normal   = [ new THREE.BufferAttribute(mnDelta, 3) ];
      geo.morphTargetsRelative = true;   // ⚠️ 필수

      const mesh = new THREE.Mesh(geo, material);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.morphTargetInfluences = [1];
      group.add(mesh);

      const ONE = [1,1,1], THIN = [1.5,.19,1.5], SLAB = [1.5,.13,1.5];
      const LY = iy - (NY-1)/2;

      /* 할석 — 층 단위 강체 변환. 회전 중심을 층 중심에 맞춰
         조각별 회전으로 층 안이 벌어지는 것을 막는다 */
      const th1 = (hash3(iy,5,1) - .5) * .05;
      const th2 = (hash3(iy,5,1) - .5) * .17;
      const sx2 = (hash3(iy,9,9) - .5) * .58, sz2 = (hash3(iy,17,3) - .5) * .38;
      const rotL = th => [ ox*Math.cos(th) - oz*Math.sin(th), ox*Math.sin(th) + oz*Math.cos(th) ];
      const [x1, z1] = rotL(th1), [x2, z2] = rotL(th2);

      const S0 = { p:[ox, oy, oz], r:[0,0,0], s:ONE };
      const S1 = { p:[x1, oy*1.55, z1], r:[0,th1,0], s:ONE };
      const S2 = { p:[x2 + sx2, oy*2.55 + LY*.08, z2 + sz2], r:[0,th2,0], s:ONE };
      /* 마감 — 6종 × 6장, 바닥에 완전 정렬 */
      const g6 = Math.floor(idx / 6), j6 = idx % 6;
      const S3 = { p:[(g6-2.5)*1.34, GROUND + .06, (j6-2.5)*1.38], r:[0,0,0], s:THIN };
      /* 재단 — 큰 규격부터 작은 규격까지 열 단위 정렬 (앞줄이 가장 크다) */
      const f = 1.22 - g6*.11;
      const S4 = { p:[(j6-2.5)*(1.2*f + .18), GROUND + .04, (2.5-g6)*1.42], r:[0,0,0], s:[1.5*f, .13, 1.5*f] };
      /* 포장 — 4열 보도 */
      const lane = (idx % 4) - 1.5, step = Math.floor(idx / 4) - 4;
      const S5 = { p:[lane*1.25, GROUND + .05, step*1.25], r:[0,0,0], s:SLAB };
      /* 건축 — 정면 4×6 + 측면 2×6 외장 패널 */
      let S6;
      if (idx < 24){
        const bc = idx % 4, br = Math.floor(idx / 4);
        S6 = { p:[(bc-1.5)*COL, BASE + br*PITCH, FZ], r:[-Math.PI/2,0,0], s:SLAB };
      } else {
        const k = idx - 24, bc = k % 2, br = Math.floor(k / 2);
        S6 = { p:[SIDEX, BASE + br*PITCH, FZ - COL*.5 - bc*COL], r:[0,0,-Math.PI/2], s:SLAB };
      }

      pieces.push({ mesh, S0,S1,S2,S3,S4,S5,S6, delay:(idx*37 % 36)/36 });
      idx++;
    }
  }
}

/* ---------- 조립 상태 전용 원석 메시 ----------
   조각 36개의 상자 6면 매개변수화는 면 이미지가 만나는 고리에서
   코드-새그(chord sag) 차이로 단차가 생겨 가는 금·겹침으로 보인다.
   조립 상태(히어로)에서는 이음 고리가 없는 균일 구면 그리드로
   같은 필드를 그대로 그리고, 분리가 시작되는 순간 조각으로 교대한다.
   UV는 조각과 동일한 월드 투영이라 교대 시 무늬가 튀지 않는다. */
const core = (() => {
  const g = new THREE.SphereGeometry(1, 128, 88);
  const pos = g.attributes.position, uv = g.attributes.uv, out = [0,0,0];
  for (let i = 0; i < pos.count; i++){
    displaceW(pos.getX(i), pos.getY(i), pos.getZ(i), out);
    pos.setXYZ(i, out[0], out[1], out[2]);
    const axx = Math.abs(out[0]), axy = Math.abs(out[1]), axz = Math.abs(out[2]);
    const S = .40;
    if (axx >= axy && axx >= axz) uv.setXY(i, out[2]*S, out[1]*S);
    else if (axy >= axz)          uv.setXY(i, out[0]*S, out[2]*S);
    else                          uv.setXY(i, out[0]*S, out[1]*S);
  }
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, material);
  m.castShadow = m.receiveShadow = true;
  group.add(m);
  return m;
})();

/* ============ 건물 본체 — 석재 타워 ============
   하부 6단 = 조각 36장이 도킹하는 피처 존(전면 4×6 · 측면 2×6).
   상부 4단 = 같은 문법의 타워 연장 — 조각이 낮은 상가가 아니라
   고층 타워의 기단부 외장이 된다. 크라운(코브 라이트·금속 두겁·마스트)과
   파사드 상향등이 완성 장면을 만든다. 모든 평면 0.01+ 이격. */
const arch = new THREE.Group();
scene.add(arch);

const stoneMat = new THREE.MeshStandardMaterial({
  map: albedo, bumpMap: bumpM, bumpScale: .02,
  color: 0xe8e8e4, roughness: .5, metalness: 0, envMapIntensity: .8,
});
const stoneMatA = stoneMat.clone(); stoneMatA.color.set(0xdededa);   // 층별 미세 톤 변화
const glassCap = new THREE.MeshStandardMaterial({ color: 0x101318, roughness: .5, metalness: .3 });
const coreMat  = new THREE.MeshStandardMaterial({ color: 0x14171b, roughness: .6, metalness: .1 });
const metalMat = new THREE.MeshStandardMaterial({ color: 0x161a20, roughness: .34, metalness: .85, envMapIntensity: 1.1 });

const UPN  = 4;                          // 상부 층수
const TOP2 = TOPY + UPN*PITCH;           // 타워 정점 (크라운 하단)

const riseParts = [];
const glowParts = [];
function rise(mesh, h, d0, d1, mat){
  mesh.castShadow = true;
  arch.add(mesh);
  riseParts.push({ mesh, baseY: mesh.position.y, h, d0, d1 });
}
function box(w,h,d, x,y,z, mat){ const m = new THREE.Mesh(new THREE.BoxGeometry(w,h,d), mat); m.position.set(x,y,z); return m; }

/* 유리 밴드 — 밴드 메시에 3D 멀리언(인스턴스)을 자식으로 붙여 입체감을 준다 */
function glassBand(y, litBase, withSideMul){
  const front = glassBandMat(15, litBase);
  const back  = glassBandMat(15, .48);
  const sideL = glassBandMat(8,  .46);
  const sideR = glassBandMat(8,  litBase + .05);
  const band = new THREE.Mesh(
    new THREE.BoxGeometry(4.84, .68, 2.42),
    [sideR, sideL, glassCap, glassCap, front, back]   // +x −x +y −y +z −z
  );
  band.position.set(0, y, .92);
  const nF = 16, nS = withSideMul ? 9 : 0;
  const im = new THREE.InstancedMesh(new THREE.BoxGeometry(.055, .66, .10), metalMat, nF + nS);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < nF; i++){
    m4.makeTranslation(-2.42 + i*(4.84/15), 0, 1.20);
    im.setMatrixAt(i, m4);
  }
  for (let i = 0; i < nS; i++){
    m4.makeRotationY(Math.PI/2);
    m4.setPosition(2.40, 0, -1.21 + i*(2.42/8));
    im.setMatrixAt(nF + i, m4);
  }
  im.instanceMatrix.needsUpdate = true;
  band.add(im);
  return band;
}
function bandGlow(band, max, d0){
  const mats = band.material;
  const d1 = Math.min(1, d0 + .12);
  for (const mt of [mats[4], mats[5], mats[0], mats[1]]) glowParts.push({ mat: mt, max, d0, d1 });
}

/* 코어 */
{
  const h = TOP2 - GROUND;
  rise(box(4.78, h, 2.36, 0, GROUND + h/2, FZ - .04 - 1.18, coreMat), h + .6, 0, .40);
}
/* 하부 유리 커튼월 5단 — 피처 존(조각 도킹 자리) 사이 */
for (let i = 0; i < 5; i++){
  const band = glassBand(BASE + i*PITCH + .95, .40 + i*.05, false);
  rise(band, 2.4, .30 + i*.04, .54 + i*.04);
  bandGlow(band, 1.6, .58 + i*.05);
}
/* 상부 4단 — 석재 밴드 + 유리 밴드가 같은 리듬으로 연장 */
for (let i = 0; i < UPN; i++){
  rise(box(4.84, 1.2, 2.42, 0, BASE + (6 + i)*PITCH, .92, i % 2 ? stoneMatA : stoneMat),
       2.6, .50 + i*.07, .72 + i*.07);
  const band = glassBand(BASE + (5 + i)*PITCH + .95, .34 + i*.05, true);
  rise(band, 2.5, .48 + i*.07, .70 + i*.07);
  bandGlow(band, 1.5, .70 + i*.06);
}
/* 창턱 — 전 층 */
for (let i = 0; i < 5 + UPN; i++){
  const y = BASE + i*PITCH + .55;
  for (const sx of [-1.83, -.61, .61, 1.83])
    rise(box(1.02, .07, .12, sx, y, 2.20, stoneMat), 2.2, .32 + i*.03, .54 + i*.03);
}
/* 필라스터 — 정면 3열 + 모서리 2열, 기단부터 크라운까지 한 호흡 */
{
  const h = TOP2 - (BASE - .60);
  for (const px of [-1.22, 0, 1.22])
    rise(box(.16, h, .10, px, BASE - .60 + h/2, FZ + .06, stoneMat), h + .8, .28, .60);
  for (const px of [-2.36, 2.36])
    rise(box(.24, h, .16, px, BASE - .60 + h/2, FZ + .04, stoneMat), h + .8, .32, .64);
}
/* 기단 — 2단 스텝 */
rise(box(5.14, .62, 2.56, 0, GROUND + .31, .93, stoneMat), 1.2, 0, .26);
rise(box(5.34, .16, 2.74, 0, GROUND + .08, .93, stoneMat), 1.0, 0, .20);
/* 입구 — 깊은 리세스 + 양측 잼 + 유리 로비 + 캐노피(하부 발광) */
{
  rise(box(2.9, 1.15, .30, 0, GROUND + .55, FZ - .18, coreMat), 1.5, .52, .78);
  rise(box(.20, 1.1, .18, -1.38, GROUND + .55, FZ + .10, stoneMat), 1.4, .55, .82);
  rise(box(.20, 1.1, .18,  1.38, GROUND + .55, FZ + .10, stoneMat), 1.4, .55, .82);
  const lobbyMat = glassBandMat(6, .95);
  const door = box(2.5, 1.0, .07, 0, GROUND + .50, FZ + .02, lobbyMat);
  rise(door, 1.3, .58, .84);
  glowParts.push({ mat: lobbyMat, max: 2.4, d0: .80, d1: 1 });
  rise(box(3.2, .10, .84, 0, GROUND + 1.16, FZ + .26, stoneMat), 1.5, .62, .88);
  const canGlow = new THREE.MeshStandardMaterial({ color: 0x0c0d0f, emissive: 0xffdfae, emissiveIntensity: 0 });
  rise(box(3.0, .03, .70, 0, GROUND + 1.10, FZ + .26, canGlow), 1.5, .64, .90);
  glowParts.push({ mat: canGlow, max: 1.1, d0: .82, d1: 1 });
}
/* 크라운 — 코브 라이트 + 코니스 + 파라펫 + 금속 두겁 + 셋백 옥탑 + 마스트 */
{
  const coveMat = new THREE.MeshStandardMaterial({ color: 0x0c0d0f, emissive: 0xffe2b8, emissiveIntensity: 0 });
  rise(box(4.96, .06, 2.50, 0, TOP2 + .03, .92, coveMat), 1.4, .84, .97);
  glowParts.push({ mat: coveMat, max: .8, d0: .88, d1: 1 });
  rise(box(5.30, .18, 2.70, 0, TOP2 + .14, .92, stoneMat), 1.4, .82, .95);
  rise(box(4.90, .52, 2.40, 0, TOP2 + .50, .92, stoneMat), 1.5, .86, .97);
  rise(box(5.04, .10, 2.54, 0, TOP2 + .81, .92, metalMat), 1.6, .88, .98);
  rise(box(2.6, .72, 1.5, -.6, TOP2 + 1.22, .55, coreMat), 1.8, .90, 1);
  rise(box(.08, .74, .08, 1.6, TOP2 + 1.23, .30, metalMat), 2.0, .92, 1);
}
/* 파사드 상향등 — 기단에서 석재를 스치며 올라가는 웜 라이트 (조명색만 허용) */
const upLights = [];
for (const sx of [-1.7, 1.7]){
  /* 파사드에 바짝 붙여 수직으로 쏘는 그레이징 광 — 석재 요철이 살고 하부가 밝다 */
  const sp = new THREE.SpotLight(0xffe9c9, 0, 34, .30, .70, 1.35);
  sp.position.set(sx, GROUND + .05, FZ + 1.05);
  sp.target.position.set(sx * .92, TOP2, FZ + .2);
  arch.add(sp); arch.add(sp.target);
  upLights.push(sp);
}

/* ============ 석종 쇼케이스 — 어둠 속 별도 무대 ============ */
const SHOW_Y = 40;
const show = new THREE.Group();
show.position.set(0, SHOW_Y, 0);
show.visible = false;
scene.add(show);

const showTiles = [];
const SLOTX = [-2.85, -.95, .95, 2.85];
/* 포천석(albedo)만 즉시, 나머지 3종은 idle 큐에서 생성해 교체 (u≥8 전까지 안 보임) */
[ () => albedo, () => granite(GAP_P), () => granite(GOH_P), () => granite(MAC_P) ].forEach((mkTex, i) => {
  const mat = new THREE.MeshStandardMaterial({ map: albedo, color: 0xc2c2c2, bumpMap: bumpM, bumpScale: .006,
      roughness: .52, metalness: 0, envMapIntensity: .35 });
    /* color < 1 — 전역 key·rim·fill 디렉셔널이 쇼케이스까지 닿아 합산 휘도가
       블룸 임계값을 넘는 것을 막는다 (가평석 백화 현상) */
  if (i > 0) lazyTasks.push(() => { mat.map = mkTex(); mat.needsUpdate = true; });
  const m = new THREE.Mesh(new THREE.BoxGeometry(1.28, 1.28, .07), mat);
  m.position.set(0, 0, .60 - i*.18);      // 포천석이 맨 앞 — 다이브 연속성
  show.add(m);
  showTiles.push({ mesh: m, slot: SLOTX[i], z0: .60 - i*.18, i });
});
/* 쇼케이스 전용 조명 — 거리 감쇠 없는 균일 정면광 (중앙 타일 과노출 방지) */
const showKey = new THREE.DirectionalLight(0xfff4e4, 0);
showKey.position.set(0, SHOW_Y + 2.2, 7);
showKey.target.position.set(0, SHOW_Y, 0);
scene.add(showKey, showKey.target);

/* ---------- 조명 ---------- */
const key = new THREE.DirectionalLight(0xfff2df, 4.6);
key.position.set(-5.0, 7.2, 5.6);
key.castShadow = true;
key.shadow.mapSize.set(lowTier ? 512 : 1024, lowTier ? 512 : 1024);
key.shadow.camera.near = 1; key.shadow.camera.far = 80;
key.shadow.camera.left = -12; key.shadow.camera.right = 12;
key.shadow.camera.top = 22;   key.shadow.camera.bottom = -8;
key.shadow.bias = -0.0012;
key.shadow.normalBias = 0.03;   // 변위 지오메트리 이음선의 섀도 아크네 방지
scene.add(key);

const rim = new THREE.DirectionalLight(0xbdd0e4, 2.3);
rim.position.set(6.4, 2.6, -5.2); scene.add(rim);
const fill = new THREE.DirectionalLight(0xffffff, .5);
fill.position.set(3.0, -1.0, 4.4); scene.add(fill);
scene.add(new THREE.AmbientLight(0xffffff, .15));

const reveal = new THREE.PointLight(0xffe6c4, 20, 14, 2.0);
reveal.position.set(0, 1.4, 3.6); scene.add(reveal);

const finale = new THREE.DirectionalLight(0xcfd9e6, 0);
finale.position.set(10, 4.5, 9);
scene.add(finale);

/* ============ 포스트 ============ */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1,1), 0.32, 0.75, 0.95);
composer.addPass(bloom);
composer.addPass(new OutputPass());

/* ============ 스크롤 ============ */
let sections = [], offs = [];
function measure(){
  sections = [...document.querySelectorAll('main .ch')];
  offs = sections.map(el => el.offsetTop);
}
measure();

let pointerX = 0, pointerY = 0, lastInput = 0, snapArmed = false;
addEventListener('pointermove', e => {
  pointerX = (e.clientX / innerWidth  - .5) * 2;
  pointerY = (e.clientY / innerHeight - .5) * 2;
}, { passive:true });
['wheel','touchstart','touchmove','keydown'].forEach(ev =>
  addEventListener(ev, () => { lastInput = performance.now(); snapArmed = true; }, { passive:true }));

/* u — 히어로 -1..0 · 챕터 0..6 · 홀드 6..7 · 다이브 7..8 · 전개 8..9 · 문의 9..10 */
function getU(){
  if (forcedP !== null) return forcedP * 10;
  const y = scrollY;
  let i = offs.length - 1;
  for (let k = 0; k < offs.length; k++){ if (y < offs[k]){ i = k - 1; break; } }
  i = Math.max(0, i);
  const a = offs[i];
  const b = i+1 < offs.length ? offs[i+1] : a + innerHeight;
  return i - 1 + Math.min(1, Math.max(0, (y - a) / Math.max(1, b - a)));
}

let lenis = null;
if (!reduced && forcedP === null){
  import('./shared/vendor/lenis.min.js').then(() => {
    const L = window.Lenis;
    if (!L) return;
    lenis = new L({ duration: 1.0, smoothWheel:true, wheelMultiplier:.9, touchMultiplier:1.6 });
  }).catch(() => {});
}

function resize(){
  const w = stage.clientWidth, h = stage.clientHeight;
  const dpr = Math.min(devicePixelRatio, lowTier ? 1.35 : 1.75);
  renderer.setPixelRatio(dpr); renderer.setSize(w, h, false);
  composer.setPixelRatio(dpr); composer.setSize(w, h); bloom.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  measure();
}
resize();
addEventListener('resize', resize);

/* ============ 이징 — 이전(4차) 방식 복원 ============ */
const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
const mix = (a,b,t) => a + (b-a)*t;
const smooth = t => t*t*(3-2*t);

const easeInOutCubic = t => t < .5 ? 4*t*t*t : 1 - Math.pow(-2*t+2,3)/2;
const easeInOutQuart = t => t < .5 ? 8*t*t*t*t : 1 - Math.pow(-2*t+2,4)/2;
const easeOutSettle  = t => {
  if (t >= 1) return 1;
  return (1 - Math.pow(2, -11*t)) - Math.sin(t*Math.PI*3) * Math.pow(1-t, 2.2) * .085;
};
const easeOutSnapB   = t => {
  const c = .9;
  return 1 + (c+1)*Math.pow(t-1,3) + c*Math.pow(t-1,2);
};
const SEG_EASE = [easeInOutCubic, easeInOutCubic, easeInOutQuart, easeOutSettle, easeInOutCubic, easeOutSnapB];
const STAGGER  = [.30, .34, .46, .50, .44, .60];
const plateau  = f => clamp01((f - .35) / .60);

const KEYS = ['S0','S1','S2','S3','S4','S5','S6'];
const TILE = new THREE.Vector3((2-1.5)*COL, BASE + 3*PITCH, FZ + .035);   // 다이브 목표 (포천석)
const _cp = new THREE.Vector3(), _la = new THREE.Vector3(), _tv = new THREE.Vector3();

let visible = true;
new IntersectionObserver(([e]) => { visible = e.isIntersecting; }, { threshold:0 }).observe(stage);

/* ============ 루프 ============ */
/* 초기 자전을 목표(-0.54)에서 살짝 벗어나게 — 로드 직후 미세한 도킹 회전.
   ?p 검증 모드에서는 0(기존과 동일)으로 두어 스크린샷 비교를 깨지 않는다. */
const cur = { px:0, py:0, spin: forcedP !== null ? 0 : -0.40 };
let last = -1, shown = false, prevY = 0, lastDir = 1;
function damp(a,b,l,dt){ return b + (a-b) * Math.exp(-l*dt); }

/* 로더 — 실제 마일스톤(폰트·지연 텍스처) 기반 진행률 + 원석 도착 연출 */
let loadE = 0, bootAt = -1, fontsReady = false;
document.fonts.ready.then(() => { fontsReady = true; });
let arriveAt = forcedP !== null ? -1 : 0;   // -1 = 즉시 완료 · 0 = 대기 · >0 = 시작 시각
function easeArrive(){
  if (arriveAt < 0) return 1;
  if (!arriveAt) return 0;
  const t = clamp01((last - arriveAt) / 1400);
  return 1 - Math.pow(1 - t, 3);
}

function frame(now){
  requestAnimationFrame(frame);
  if (lenis) lenis.raf(now);
  if (!visible) return;

  const dt = last < 0 ? 0 : Math.max(0, Math.min(.05, (now - last)/1000));  // ⚠️ 음수 금지
  last = now;

  cur.px = damp(cur.px, pointerX, 4.0, dt);
  cur.py = damp(cur.py, pointerY, 4.0, dt);

  /* ---- 진행도 ---- */
  const u  = getU();
  const uc = Math.min(6, Math.max(0, u));
  const si = Math.min(5, Math.floor(uc));
  const fr = clamp01(uc - si);
  const base   = plateau(fr);
  const tSeg   = SEG_EASE[si](base);
  const stageF = si + tSeg;
  const heroT   = clamp01(u + 1);            // 히어로 스크롤 진행 (u -1..0) — 첫 휠부터 반응
  const diveK   = smooth(clamp01(u - 7));
  const spreadK = smooth(clamp01(u - 8));
  const drift   = clamp01(u - 6) * (1 - diveK);

  /* ---- 스냅 — 입력이 멎으면 진행 방향 쪽 섹션으로 "확정" 도킹 ----
     이전(가까운 곳에, 저속일 때만)은 섹션 중간에 어정쩡하게 서는 일이 잦았다.
     지금은 모든 제스처가 반드시 한 섹션 경계에서 끝난다:
     내려가던 중엔 14%만 넘겨도 다음 섹션, 올라가던 중엔 이전 섹션. */
  const dy = scrollY - prevY;
  if (Math.abs(dy) > .8) lastDir = dy > 0 ? 1 : -1;
  const vel = dt > 0 ? Math.abs(dy) / dt : 0;
  prevY = scrollY;
  if (lenis && snapArmed && now - lastInput > 240 && vel < 320){
    let i = 0;
    for (let k = 0; k < offs.length; k++) if (scrollY >= offs[k]) i = k;
    const a = offs[i], b = i + 1 < offs.length ? offs[i+1] : a;
    const frac = b > a ? (scrollY - a) / (b - a) : 0;
    const target = lastDir > 0 ? (frac > .14 ? b : a) : (frac < .86 ? a : b);
    /* 마지막 섹션(문의·푸터) 안에서는 자유 스크롤 — 시작점으로 끌어올리지 않는다 */
    const inLast = i === offs.length - 1 && target === a && scrollY > a + 6;
    if (!inLast && Math.abs(scrollY - target) > 6)
      lenis.scrollTo(target, { duration:.75, easing: t => 1 - Math.pow(1-t,4), lock:false });
    snapArmed = false;
  }

  /* ---- 조각 ---- */
  /* 조립 상태 = 단일 원석 메시. 교대는 데드존 초입(uc .02) — 분리가 시작되는
     프레임(u≈.35)에 교대하면 혹시 있을 1프레임 셰이딩 차이가 움직임과 겹쳐
     눈에 띈다. 정지·밀착 상태에서 미리 바꿔치기한다. */
  core.visible = uc <= 0.02;
  const A = KEYS[si], B = KEYS[si+1];
  const sg = STAGGER[si];
  for (const pc of pieces){
    pc.mesh.visible = !core.visible;
    const t = SEG_EASE[si](clamp01((base - pc.delay*sg) / (1 - sg)));
    const a = pc[A], b = pc[B];
    pc.mesh.position.set(mix(a.p[0],b.p[0],t), mix(a.p[1],b.p[1],t), mix(a.p[2],b.p[2],t));
    pc.mesh.rotation.set(mix(a.r[0],b.r[0],t), mix(a.r[1],b.r[1],t), mix(a.r[2],b.r[2],t));
    pc.mesh.scale.set   (mix(a.s[0],b.s[0],t), mix(a.s[1],b.s[1],t), mix(a.s[2],b.s[2],t));
    pc.mesh.morphTargetInfluences[0] = si < 2 ? 1 : si === 2 ? 1 - t : 0;
  }

  /* ---- 표면 ---- */
  const fin = clamp01((stageF - 1) / 1.5);
  material.roughness       = mix(1.0, .33, fin);    // × 스파클맵 기저 .93 ≈ 유효 .93→.31
  material.normalScale.setScalar(mix(.55, .06, fin));
  material.envMapIntensity = mix(.55, 1.15, fin);

  /* 유휴 모션 — 시간 기반 결정적. 마우스가 없어도 원석이 숨을 쉰다. */
  const spinAmt = 1 - clamp01(stageF / 2.6);
  const idleSpin = Math.sin(now*.00035) * .045;              // 주기 ~18s, ±2.6°
  cur.spin = damp(cur.spin,
    (-0.54 - .08*heroT + stageF*.32)*spinAmt + (cur.px*.30 + idleSpin)*spinAmt, 2.6, dt);
  group.rotation.y = cur.spin;
  const bobAmt = 1 - clamp01(stageF / 1.2);                  // 마감 정렬 전에 소멸
  group.position.y = Math.sin(now*.00022) * .04 * bobAmt;
  group.scale.setScalar(mix(.965, 1, easeArrive()));         // 로더 완료 후 도착 연출

  /* ---- 건물 조립 ---- */
  const bk = clamp01(stageF - 5);
  for (const rp of riseParts){
    const e = easeInOutCubic(clamp01((bk - rp.d0) / Math.max(.01, rp.d1 - rp.d0)));
    rp.mesh.position.y = rp.baseY - rp.h * (1 - e);
    rp.mesh.visible = e > .001;
  }
  for (const gp of glowParts){
    gp.mat.emissiveIntensity = gp.max * easeInOutCubic(clamp01((bk - gp.d0) / Math.max(.01, gp.d1 - gp.d0)));
  }
  scene.fog.density = mix(.030, .011, bk);
  finale.intensity  = bk * 1.25;
  for (const sp of upLights) sp.intensity = bk * 110;   // 파사드 상향등 — 완성과 함께 점등
  rim.intensity     = mix(2.8, 2.3, clamp01(stageF));   // 히어로 — 윤곽광을 키워 배경과 분리

  /* ---- 석종 쇼케이스 ---- */
  show.visible = u > 7.96;
  showKey.intensity = spreadK * 2.2;
  if (show.visible){
    for (const st of showTiles){
      const t = smooth(clamp01((spreadK - st.i*.07) / .72));
      st.mesh.position.x = st.slot * t;
      st.mesh.position.z = st.z0 * (1 - t);
      /* 아주 살짝씩 계속 회전 */
      st.mesh.rotation.y = (Math.sin(now*.0004 + st.i*1.7)*.06 + (st.i-1.5)*.02) * t;
      st.mesh.rotation.x =  Math.sin(now*.00031 + st.i)*.03 * t;
    }
  }

  /* ---- 카메라 — 구간별 보간 (이전 방식) ---- */
  if (stageF < 3){
    /* 히어로 돌리-인(u -1..0, 첫 휠부터 반응) → 원석 → 할석 → 마감 정렬 그리드 */
    const hIn = 1 - Math.pow(1 - heroT, 2);
    const k = stageF / 3;
    _cp.set(mix(.3,0,k), mix(mix(.95,.7,hIn),3.6,k), mix(mix(12.3,11.2,hIn),8.6,k));
    _la.set(mix(-1.7,0,k), mix(.15,.1,k), 0);
  } else if (stageF < 4){
    /* 재단 야적장 — 큰 규격이 앞줄이라 시야를 넓게 든다 */
    const k = stageF - 3;
    _cp.set(0, mix(3.6,4.6,k), mix(8.6,10.0,k));
    _la.set(0, mix(.1,-.9,k), mix(0,-.6,k));
  } else if (stageF < 5){
    /* 보도 포장 — 낮게 내려가 길을 따라 본다 */
    const k = stageF - 4;
    _cp.set(0, mix(4.6,1.1,k), mix(10.0,5.6,k));
    _la.set(0, mix(-.9,-1.4,k), mix(-.6,-2.6,k));
  } else {
    /* 건물 조립 — 물러나며 살짝 아래에서 타워 전체를 올려다본다 */
    const k = stageF - 5;
    _cp.set(mix(0,9.0,k), mix(1.1,.2,k), mix(5.6,30.5,k));
    _la.set(0, mix(-1.4,8.8,k), mix(-2.6,.8,k));
  }

  if (drift > 0){
    const ang = drift * .14;
    const dx = _cp.x - _la.x, dz = _cp.z - _la.z;
    _cp.set(_la.x + dx*Math.cos(ang) - dz*Math.sin(ang), _cp.y + drift*.5,
            _la.z + dx*Math.sin(ang) + dz*Math.cos(ang));
  }
  if (diveK > 0 && spreadK <= 0){
    _tv.set(TILE.x, TILE.y, TILE.z + .35 + (1-diveK)*3.4);
    _cp.lerp(_tv, diveK);
    _la.lerp(TILE, diveK);
  }
  if (spreadK > 0){
    /* 쇼케이스 무대 — 다이브 종점도 쇼케이스 시작도 화면 가득 석재면이라 이음이 보이지 않는다 */
    /* 전개 완료 시 시선을 살짝 내려 타일이 화면 위쪽에 앉는다 — 아래는 캡션 자리 */
    _cp.set(0, SHOW_Y + .02 + spreadK*.13, mix(2.35, 7.1, spreadK));
    _la.set(0, SHOW_Y - .5*spreadK, 0);
  }
  const par = (1 - diveK) * (1 - spreadK);
  _cp.x += cur.px * .55 * par;
  _cp.y -= cur.py * .35 * par;
  camera.position.copy(_cp);
  camera.lookAt(_la);

  /* 작업등 — 마우스 추종 + 유휴 리사주 드리프트 (입력이 없어도 하이라이트가 파셋을 순회) */
  reveal.position.set(cur.px*4.4 + Math.sin(now*.0007)*1.2,
                      1.2 - cur.py*2.8 + Math.cos(now*.0005)*.6, 3.8);
  reveal.intensity = mix(20, 5, clamp01(stageF/3.2));

  if (DBG.has('nobloom')) renderer.render(scene, camera);
  else composer.render();

  /* ---- 진행 표시 ---- */
  const maxScroll = document.documentElement.scrollHeight - innerHeight;
  const scrollP = forcedP !== null ? forcedP : (maxScroll > 0 ? clamp01(scrollY / maxScroll) : 0);
  if (railBar) railBar.style.height = (scrollP*100).toFixed(1) + '%';
  const chapter = Math.min(6, Math.max(1, Math.floor(u) + 1));
  railLis.forEach(li => li.classList.toggle('is-on', +li.dataset.c === chapter));

  /* ---- 로더 ---- */
  if (!shown){
    shown = true; canvas.classList.add('is-ready'); stage.classList.add('gl-live');
    setTimeout(runLazy, 60);   // 첫 프레임 이후 지연 텍스처 생성 시작
  }
  if (loadEl.isConnected){
    if (forcedP !== null){
      loadEl.remove();
      document.body.classList.add('hero-in');
      const poster = stage.querySelector('.stage__poster');   // ⚠️ 포스터를 안 지우면 캔버스 위에 유령상이 겹친다
      if (poster) poster.remove();
    }
    else {
      /* 진행률 = 실제 마일스톤(첫 프레임 40% · 폰트 35% · 지연 텍스처 25%).
         경과시간 기반 상승(초당 120%)이 최소 표시 시간을 겸한다 — 프레임 누적이
         아니라 벽시계 기준이라 저FPS·헤드리스에서도 멈추지 않는다. 3s 강제 완료. */
      if (bootAt < 0) bootAt = now;
      const elapsed = (now - bootAt) / 1000;
      let goal = .4 + (fontsReady ? .35 : 0) + (lazyDone ? .25 : 0);
      if (elapsed > 3) goal = 1;
      loadE = Math.max(loadE, Math.min(goal, elapsed * 1.2));
      if (loadN)   loadN.textContent = Math.round(loadE*100);
      if (loadBar) loadBar.style.width = (loadE*100) + '%';
      if ((loadE >= .995 || elapsed > 3.2) && !loadEl.classList.contains('is-done')){
        loadEl.classList.add('is-done');
        document.body.classList.add('hero-in');   // 타이포 스태거 리빌 시작
        arriveAt = now;                           // 원석 도착 연출(스케일 도킹) 시작
        setTimeout(() => loadEl.remove(), 1100);
        const poster = stage.querySelector('.stage__poster');
        if (poster) setTimeout(() => poster.remove(), 900);
      }
    }
  }
}
requestAnimationFrame(frame);

}
