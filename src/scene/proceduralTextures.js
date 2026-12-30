import * as THREE from 'three';

const textureCache = new Map();

/**
 * Clean daytime architectural facade window textures (no neon glow).
 */
export function getWindowTexture(variant = 'apartment') {
  const key = `day_arch_windows_${variant}`;
  if (textureCache.has(key)) {
    return textureCache.get(key);
  }

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  const wallColors = {
    apartment: '#eceae4',
    office: '#dce4ec',
    mall: '#e7e5df',
    charging_station: '#e2e8f0',
  };
  ctx.fillStyle = wallColors[variant] || '#e5e7eb';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const cols = variant === 'mall' ? 6 : variant === 'office' ? 8 : 5;
  const rows = variant === 'mall' ? 4 : variant === 'office' ? 14 : 10;
  const padX = variant === 'office' ? 6 : 12;
  const padY = variant === 'office' ? 8 : 13;
  const cellW = (canvas.width - padX * (cols + 1)) / cols;
  const cellH = (canvas.height - padY * (rows + 1)) / rows;

  let seed = variant.split('').reduce((acc, ch) => acc + ch.charCodeAt(0) * 17, 53);
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const x = padX + c * (cellW + padX);
      const y = padY + r * (cellH + padY);
      const roll = nextRand();

      if (variant === 'office') {
        ctx.fillStyle = roll > 0.5 ? '#5b7c99' : '#6c8dab';
      } else if (variant === 'apartment') {
        ctx.fillStyle = roll > 0.72 ? '#cbd5e1' : '#475569';
      } else {
        ctx.fillStyle = '#64748b';
      }

      ctx.fillRect(x, y, cellW, cellH);

      // Subtle architectural window sill & glass reflection
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.fillRect(x, y, cellW, 2.5);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  texture.needsUpdate = true;

  textureCache.set(key, texture);
  return texture;
}

/**
 * Photovoltaic solar array texture for canopy & office rooftops.
 */
export function getSolarTexture() {
  const key = 'solar_day_v1';
  if (textureCache.has(key)) {
    return textureCache.get(key);
  }

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#1e3a5f';
  ctx.fillRect(0, 0, 256, 256);

  ctx.fillStyle = '#254a77';
  for (let y = 4; y < 256; y += 32) {
    for (let x = 4; x < 256; x += 32) {
      ctx.fillRect(x, y, 26, 26);
    }
  }

  ctx.strokeStyle = 'rgba(203, 213, 225, 0.45)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i <= 256; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(256, i);
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;

  textureCache.set(key, texture);
  return texture;
}

/**
 * Dashed centerline marking texture for roads.
 */
export function getRoadMarkingTexture() {
  const key = 'road_dash_day_v1';
  if (textureCache.has(key)) {
    return textureCache.get(key);
  }

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 32;
  const ctx = canvas.getContext('2d');

  ctx.clearRect(0, 0, 512, 32);
  ctx.fillStyle = 'rgba(241, 245, 249, 0.78)';
  for (let x = 14; x < 512; x += 48) {
    ctx.fillRect(x, 12, 24, 8);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.repeat.set(3, 1);
  texture.anisotropy = 4;
  texture.needsUpdate = true;

  textureCache.set(key, texture);
  return texture;
}

/**
 * Numbered parking bay surface decal texture ("BAY 01", "EV" mark).
 */
export function getBayNumberTexture(bayNumber, status = 'available') {
  const key = `bay_decal_${bayNumber}_${status}`;
  if (textureCache.has(key)) {
    return textureCache.get(key);
  }

  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 0, 192, 256);

  const borderColor =
    status === 'occupied'
      ? '#2563eb'
      : status === 'unavailable'
        ? '#dc2626'
        : '#16a34a';

  // Crisp painted stall boundary lines
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 176, 240);

  // Inner subtle status accent stripe near entry
  ctx.fillStyle = borderColor;
  ctx.fillRect(16, 224, 160, 14);

  // Bay number stencil
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 44px JetBrains Mono, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(bayNumber, 96, 130);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '600 18px Plus Jakarta Sans, sans-serif';
  ctx.fillText('EV BAY', 96, 164);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;

  textureCache.set(key, texture);
  return texture;
}
