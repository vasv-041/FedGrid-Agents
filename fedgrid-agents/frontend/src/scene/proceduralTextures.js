import * as THREE from 'three';

const textureCache = new Map();

/**
 * Generate a cached procedural window facade texture for buildings.
 * Bright lit window cells respond well to emissiveIntensity scaling at night/peak load.
 */
export function getWindowTexture(variant = 'apartment') {
  const key = `windows_${variant}`;
  if (textureCache.has(key)) {
    return textureCache.get(key);
  }

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Dark architectural facade base
  const baseColors = {
    apartment: '#162033',
    office: '#0f1c2e',
    mall: '#172334',
    charging_station: '#0f1f24',
  };
  ctx.fillStyle = baseColors[variant] || '#162033';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const cols = variant === 'mall' ? 8 : 6;
  const rows = variant === 'mall' ? 6 : 14;
  const padX = 8;
  const padY = 10;
  const cellW = (canvas.width - padX * (cols + 1)) / cols;
  const cellH = (canvas.height - padY * (rows + 1)) / rows;

  // Deterministic pseudo-random pattern so facades look organic
  let seed = variant.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 17);
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = padX + c * (cellW + padX);
      const y = padY + r * (cellH + padY);
      const lit = nextRand() > 0.28;

      if (!lit) {
        ctx.fillStyle = '#0a101b';
      } else if (variant === 'apartment') {
        ctx.fillStyle = nextRand() > 0.5 ? '#fde68a' : '#7dd3fc';
      } else if (variant === 'office') {
        ctx.fillStyle = nextRand() > 0.35 ? '#38bdf8' : '#a7f3d0';
      } else if (variant === 'mall') {
        ctx.fillStyle = nextRand() > 0.4 ? '#34d399' : '#67e8f9';
      } else {
        ctx.fillStyle = '#00e5a0';
      }

      ctx.fillRect(x, y, cellW, cellH);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;

  textureCache.set(key, texture);
  return texture;
}

/**
 * Generate a cached solar panel grid texture for building rooftops & EV canopies.
 */
export function getSolarTexture() {
  const key = 'solar_grid';
  if (textureCache.has(key)) {
    return textureCache.get(key);
  }

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#0c1f3f';
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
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
  texture.needsUpdate = true;

  textureCache.set(key, texture);
  return texture;
}
