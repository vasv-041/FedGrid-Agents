import { Group, Mesh } from 'three';

// The source GLB batches its body parts by material. Recover disconnected
// pieces using welded positions so split normals do not divide a door panel.
function splitParts(geometry, selects) {
  const position = geometry.attributes.position;
  const index = geometry.index;
  if (!index) return null;
  const parent = Array.from({ length: position.count }, (_, i) => i);
  function root(i) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  function link(a, b) { parent[root(a)] = root(b); }
  const welded = new Map();
  for (let i = 0; i < position.count; i++) {
    const key = [position.getX(i), position.getY(i), position.getZ(i)].map((n) => Math.round(n * 1e5)).join(',');
    if (welded.has(key)) link(i, welded.get(key));
    else welded.set(key, i);
  }
  for (let i = 0; i < index.count; i += 3) {
    link(index.getX(i), index.getX(i + 1));
    link(index.getX(i), index.getX(i + 2));
  }
  const bounds = new Map();
  for (let i = 0; i < position.count; i++) {
    const id = root(i);
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const part = bounds.get(id) ?? { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
    part.minX = Math.min(part.minX, x);
    part.maxX = Math.max(part.maxX, x);
    part.minY = Math.min(part.minY, y);
    part.maxY = Math.max(part.maxY, y);
    part.minZ = Math.min(part.minZ, z);
    part.maxZ = Math.max(part.maxZ, z);
    bounds.set(id, part);
  }
  const moving = [];
  const fixed = [];
  for (let i = 0; i < index.count; i += 3) {
    const first = index.getX(i);
    const target = selects(bounds.get(root(first))) ? moving : fixed;
    target.push(first, index.getX(i + 1), index.getX(i + 2));
  }
  return moving.length ? { moving, fixed } : null;
}

function extract(group, pivot, selectByMaterial) {
  const meshes = [];
  group.traverse((object) => {
    if (object.isMesh && selectByMaterial[object.material.name]) meshes.push(object);
  });
  const geometries = [];
  for (const mesh of meshes) {
    const split = splitParts(mesh.geometry, selectByMaterial[mesh.material.name]);
    if (!split) continue;
    const fixed = mesh.geometry.clone().setIndex(split.fixed);
    const moving = mesh.geometry.clone().setIndex(split.moving);
    geometries.push(fixed, moving);
    mesh.geometry = fixed;
    const piece = new Mesh(moving, mesh.material);
    piece.position.copy(pivot.position).negate();
    piece.castShadow = true;
    pivot.add(piece);
  }
  group.add(pivot);
  return () => geometries.forEach((geometry) => geometry.dispose());
}

export function articulateDriverDoor(car) {
  const hinge = new Group();
  hinge.position.set(0.76, 0.68, 0.61);
  const window = (b) => b.minX > 0.54 && b.minZ > -0.24 && b.maxZ < 0.64 && b.minY > 0.9;
  const trim = (b) => b.minX > 0.68 && b.minZ > -0.25 && b.maxZ < 0.64;
  const dispose = extract(car, hinge, {
    Paint_Glacier: (b) => b.minX > 0.55 && b.minZ > -0.25 && b.maxZ < 0.89,
    Glass: window,
    Seal: window,
    Gap: (b) => b.minX > 0.58 && b.minZ > -0.29 && b.maxZ < 0.1,
    Piano: (b) => window(b) || trim(b),
    Mirror: trim,
    Lamp_Amber: trim,
    Trim: trim,
    Speaker: trim,
    Skin: trim,
  });
  return { hinge, dispose };
}

export function articulateConnector(charger) {
  const plug = new Group();
  // The kiosk faces -Z. Use its negative local X plug for the driver interaction.
  plug.position.set(-0.48, 1.04, 0.13);
  const left = (bounds) => bounds.maxX < -0.25;
  const discard = new Group();
  const disposePlug = extract(charger, plug, { Plug_Grey: left, Plug_Pin: left });
  const disposeCable = extract(charger, discard, { Cable: left });
  discard.visible = false;
  charger.remove(plug);
  return { plug, dispose: () => { disposePlug(); disposeCable(); } };
}
