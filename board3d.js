// board3d.js — чистая 3D-сцена стола на Three.js (Этап 1: база, свет, тени, разметка).
// 3D-объекты (SRA, колода, папка сброса, кнопка конца хода) добавятся на следующих шагах.

import * as THREE from 'three';

let scene = null;
let camera = null;
let renderer = null;
let tableGroup = null;
let animId = null;

/**
 * Создаёт процедурную текстуру тёмного индустриального металла/бетона
 * без внешних картинок — быстро грузится и не требует CORS.
 */
function createTableTexture() {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // Базовый тёмно-стальной градиент
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.1, size / 2, size / 2, size * 0.72);
  grad.addColorStop(0, '#1c242e');
  grad.addColorStop(0.65, '#12171e');
  grad.addColorStop(1, '#0a0d12');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Лёгкая зернистость (царапины и потёртость металла)
  for (let i = 0; i < 6500; i += 1) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const alpha = Math.random() * 0.04;
    ctx.fillStyle = Math.random() > 0.5 ? `rgba(255,255,255,${alpha})` : `rgba(0,0,0,${alpha * 1.4})`;
    ctx.fillRect(x, y, 2, 2);
  }

  // Тонкая сетка технических плит
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
  ctx.lineWidth = 2;
  const step = size / 4;
  for (let p = step; p < size; p += step) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Заклёпки по углам плит
  ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
  for (let gx = 0; gx < size; gx += step) {
    for (let gy = 0; gy < size; gy += step) {
      const pad = 16;
      const pts = [
        [gx + pad, gy + pad],
        [gx + step - pad, gy + pad],
        [gx + pad, gy + step - pad],
        [gx + step - pad, gy + step - pad]
      ];
      for (const [rx, ry] of pts) {
        ctx.beginPath();
        ctx.arc(rx, ry, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Создаёт индустриальную плоскость стола с бортиками, разметкой и центральной линией.
 */
function buildEmptyTable() {
  const group = new THREE.Group();

  // Основная плита стола (16:9 пропорции в мировых единицах)
  const tableW = 19.2;
  const tableD = 10.8;
  const tableTex = createTableTexture();

  const surfaceGeo = new THREE.BoxGeometry(tableW, 0.4, tableD);
  const surfaceMat = new THREE.MeshStandardMaterial({
    map: tableTex,
    roughness: 0.72,
    metalness: 0.35
  });
  const surface = new THREE.Mesh(surfaceGeo, surfaceMat);
  surface.position.y = -0.2;
  surface.receiveShadow = true;
  group.add(surface);

  // Внутренняя игровая зона (лёгкий углублённый контур)
  const playW = 12.6;
  const playD = 5.4;
  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x26313f,
    roughness: 0.55,
    metalness: 0.65
  });

  // 4 тонких бортика вокруг игровой зоны
  const borderT = 0.14;
  const borderH = 0.06;
  const topBar = new THREE.Mesh(new THREE.BoxGeometry(playW + borderT * 2, borderH, borderT), frameMat);
  topBar.position.set(0, borderH / 2, -playD / 2 - borderT / 2);
  topBar.castShadow = true;
  topBar.receiveShadow = true;
  group.add(topBar);

  const botBar = topBar.clone();
  botBar.position.z = playD / 2 + borderT / 2;
  group.add(botBar);

  const leftBar = new THREE.Mesh(new THREE.BoxGeometry(borderT, borderH, playD), frameMat);
  leftBar.position.set(-playW / 2 - borderT / 2, borderH / 2, 0);
  leftBar.castShadow = true;
  leftBar.receiveShadow = true;
  group.add(leftBar);

  const rightBar = leftBar.clone();
  rightBar.position.x = playW / 2 + borderT / 2;
  group.add(rightBar);

  // Центральная светящаяся линия (разделение Сдерживания и Прорыва)
  const dividerGeo = new THREE.BoxGeometry(0.08, 0.03, playD);
  const dividerMat = new THREE.MeshStandardMaterial({
    color: 0x48b8ff,
    emissive: 0x2d8fd9,
    emissiveIntensity: 1.6,
    roughness: 0.25,
    metalness: 0.1
  });
  const divider = new THREE.Mesh(dividerGeo, dividerMat);
  divider.position.set(0, 0.015, 0);
  group.add(divider);

  // Горизонтальная линия между стороной ИИ и игрока
  const midLineGeo = new THREE.BoxGeometry(playW, 0.018, 0.04);
  const midLineMat = new THREE.MeshStandardMaterial({
    color: 0xe0a82e,
    emissive: 0x8a6110,
    emissiveIntensity: 0.85,
    roughness: 0.4,
    metalness: 0.5
  });
  const midLine = new THREE.Mesh(midLineGeo, midLineMat);
  midLine.position.set(0, 0.009, 0);
  group.add(midLine);

  // Угловые акценты-маркеры игровой зоны (янтарь слева, синий справа)
  const amberMat = new THREE.MeshStandardMaterial({
    color: 0xe0a82e,
    emissive: 0xc28718,
    emissiveIntensity: 1.1,
    roughness: 0.3
  });
  const blueMat = new THREE.MeshStandardMaterial({
    color: 0x48b8ff,
    emissive: 0x1c78c0,
    emissiveIntensity: 1.1,
    roughness: 0.3
  });

  const stripGeo = new THREE.BoxGeometry(0.08, 0.04, 1.4);
  const leftStrip = new THREE.Mesh(stripGeo, amberMat);
  leftStrip.position.set(-playW / 2 - borderT / 2, 0.06, 0);
  group.add(leftStrip);

  const rightStrip = new THREE.Mesh(stripGeo, blueMat);
  rightStrip.position.set(playW / 2 + borderT / 2, 0.06, 0);
  group.add(rightStrip);

  // Площадка слева под будущий 3D-прибор SRA
  const padGeo = new THREE.BoxGeometry(2.2, 0.05, 3.6);
  const padMat = new THREE.MeshStandardMaterial({
    color: 0x1b232d,
    roughness: 0.6,
    metalness: 0.55
  });
  const sraPad = new THREE.Mesh(padGeo, padMat);
  sraPad.position.set(-7.9, 0.025, 0.2);
  sraPad.receiveShadow = true;
  group.add(sraPad);

  return group;
}

function handleResize(canvas) {
  if (!renderer || !camera || !canvas) return;
  const parent = canvas.parentElement;
  const w = parent ? parent.clientWidth : window.innerWidth;
  const h = parent ? parent.clientHeight : window.innerHeight;
  if (w === 0 || h === 0) return;

  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}

export function initBoard3D() {
  const canvas = document.getElementById('board3d');
  if (!canvas) return null;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x080b10);
  scene.fog = new THREE.Fog(0x080b10, 14, 28);

  // Камера строго сверху с лёгким игровым наклоном (как в TES: Legends)
  camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 60);
  camera.position.set(0, 14.2, 2.1);
  camera.lookAt(0, 0, 0);

  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance'
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  // Общее освещение сцены
  const ambient = new THREE.HemisphereLight(0x6b8eb8, 0x151920, 0.65);
  scene.add(ambient);

  // Основной направленный свет сверху-слева (даёт единое направление теней)
  const keyLight = new THREE.DirectionalLight(0xfff1dc, 1.35);
  keyLight.position.set(-7, 14, 6);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 2;
  keyLight.shadow.camera.far = 32;
  keyLight.shadow.camera.left = -12;
  keyLight.shadow.camera.right = 12;
  keyLight.shadow.camera.top = 9;
  keyLight.shadow.camera.bottom = -9;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  // Холодная подсветка справа для объёма
  const rimLight = new THREE.PointLight(0x48b8ff, 18, 22, 1.8);
  rimLight.position.set(6.5, 4.5, -1);
  scene.add(rimLight);

  // Тёплая подсветка над зоной SRA слева
  const sraGlow = new THREE.PointLight(0xe0a82e, 14, 14, 2);
  sraGlow.position.set(-7.9, 2.8, 0.2);
  scene.add(sraGlow);

  // Пустой стол
  tableGroup = buildEmptyTable();
  scene.add(tableGroup);

  handleResize(canvas);
  window.addEventListener('resize', () => handleResize(canvas));

  const animate = () => {
    animId = requestAnimationFrame(animate);
    renderer.render(scene, camera);
  };
  animate();

  return { scene, camera, renderer, tableGroup };
}

export function disposeBoard3D() {
  if (animId) cancelAnimationFrame(animId);
  if (renderer) renderer.dispose();
}
