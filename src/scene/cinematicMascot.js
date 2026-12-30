import {
  CatmullRomCurve3, CylinderGeometry, ExtrudeGeometry, Group,
  Mesh, MeshStandardMaterial, Shape, SphereGeometry, TubeGeometry, Vector3,
} from 'three';

const PALETTE = {
  orange: '#fa7416', shadow: '#b7410e', cuff: '#e85a10', pants: '#202027',
  pocket: '#34343c', pack: '#292732', tape: '#222127', white: '#fff1d8',
  yellow: '#ffc72c', skin: '#efab7b', blush: '#e9846d', hair: '#2c1915',
  hairLight: '#503127', lashes: '#281718', iris: '#673a23', dark: '#17121c',
  mouth: '#63271f', tongue: '#f78568',
};

function starShape() {
  const shape = new Shape();
  for (let i = 0; i < 10; i++) {
    const angle = Math.PI / 2 + i * Math.PI / 5;
    const radius = i % 2 ? 0.43 : 1;
    const pt = [Math.cos(angle) * radius, Math.sin(angle) * radius];
    if (i === 0) shape.moveTo(...pt);
    else shape.lineTo(...pt);
  }
  shape.closePath();
  return shape;
}

export default function buildMascot(rig) {
  const materials = Object.fromEntries(Object.entries(PALETTE).map(([key, color]) =>
    [key, new MeshStandardMaterial({ color, roughness: key === 'iris' ? 0.34 : 0.72 })]));
  const geometries = new Set();
  const find = (name) => rig.getObjectByName(name);
  rig.traverse((object) => {
    if (!object.isMesh) return;
    object.castShadow = true;
    object.frustumCulled = false;
    const name = object.material.name;
    if (name === 'Face' || name === 'Hair') object.visible = false;
    else object.material = materials[{ Skin: 'skin', Shirt: 'orange', Pants: 'pants', Belt: 'pants' }[name]] ?? object.material;
  });

  function mesh(parent, geometry, material, position, rotation = [0, 0, 0]) {
    geometries.add(geometry);
    const piece = new Mesh(geometry, materials[material]);
    piece.position.set(...position);
    piece.rotation.set(...rotation);
    parent.add(piece);
    return piece;
  }

  const ball = new SphereGeometry(1, 24, 16);
  function form(parent, material, position, scale, rotation) {
    const piece = mesh(parent, ball, material, position, rotation);
    piece.scale.set(...scale);
    return piece;
  }

  function path(parent, material, points, radius) {
    const curve = new CatmullRomCurve3(points.map((p) => new Vector3(...p)));
    return mesh(parent, new TubeGeometry(curve, 13, radius, 7, false), material, [0, 0, 0]);
  }

  function disc(parent, material, position, radius, thickness, rotation) {
    return mesh(parent, new CylinderGeometry(radius, radius, thickness, 28), material, position, rotation);
  }

  function joint(parent, position = [0, 0, 0]) {
    const group = new Group();
    group.position.set(...position);
    parent.add(group);
    return group;
  }

  // The imported armature uses a rest scale below one. Costume dimensions
  // are authored in scene units, so cancel that scale at each bone mount.
  rig.updateMatrixWorld(true);
  function mount(name) {
    const bone = find(name);
    const scale = bone.getWorldScale(new Vector3());
    const layer = joint(bone);
    layer.scale.set(1 / scale.x, 1 / scale.y, 1 / scale.z);
    return layer;
  }

  const head = mount('Head');
  const torso = mount('Torso');
  const abdomen = mount('Abdomen');
  const headset = joint(head);
  const bun = joint(head, [0.065, 0.53, -0.22]);
  const fringe = joint(head);
  const pack = joint(torso, [0, 0.1, -0.2]);
  const hood = joint(torso, [0, 0.26, -0.12]);

  // Sculpted crown and overlapping, swept locks. The bun and loose locks
  // have independent motion controls in the cinematic.
  form(head, 'hair', [0, 0.395, -0.075], [0.304, 0.282, 0.274]);
  form(head, 'hair', [0, 0.265, -0.163], [0.269, 0.25, 0.19]);
  form(bun, 'hair', [0, 0.075, -0.07], [0.213, 0.181, 0.18], [0.1, 0, -0.27]);
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    const x = Math.cos(a) * 0.122;
    const z = Math.sin(a) * 0.099;
    form(bun, i % 3 ? 'hair' : 'hairLight', [x, 0.085 + z * 0.3, z - 0.07], [0.106, 0.126, 0.085], [a, 0.2, a]);
  }
  for (let i = 0; i < 6; i++) {
    const x = -0.19 + i * 0.067;
    const y = 0.25 + Math.abs(x) * 0.53;
    form(fringe, i % 3 === 0 ? 'hairLight' : 'hair', [x, 0.42, 0.205], [0.07, 0.19, 0.075], [0.38, -x, -0.24 + i * 0.08]);
    path(fringe, 'hair', [[x - 0.04, 0.52, 0.19], [x + 0.013, 0.39, 0.298], [x + 0.035, y, 0.285]], 0.025);
  }
  for (const side of [-1, 1]) {
    form(fringe, 'hair', [side * 0.246, 0.236, 0.041], [0.075, 0.24, 0.119], [0.25, 0, side * 0.19]);
    path(fringe, 'hair', [[side * 0.233, 0.364, 0.15], [side * 0.274, 0.196, 0.157], [side * 0.22, 0.08, 0.17]], 0.028);
  }

  // Headband follows the crown. Stars are beveled mesh emblems on both cups.
  const arc = Array.from({ length: 11 }, (_, i) => {
    const a = i * Math.PI / 10;
    return [Math.cos(a) * 0.297, 0.245 + Math.sin(a) * 0.37, -0.01];
  });
  path(headset, 'white', arc, 0.031);
  path(headset, 'orange', arc.map(([x, y, z]) => [x * 1.02, y + 0.017, z + 0.025]), 0.023);
  const star = new ExtrudeGeometry(starShape(), { depth: 0.10, bevelEnabled: true, bevelSize: 0.035, bevelSegments: 1, bevelThickness: 0.025 });
  for (const side of [-1, 1]) {
    const rotateCup = [0, 0, -side * Math.PI / 2];
    disc(headset, 'tape', [side * 0.294, 0.238, -0.018], 0.133, 0.078, rotateCup);
    disc(headset, 'white', [side * 0.338, 0.238, -0.018], 0.128, 0.041, rotateCup);
    disc(headset, 'orange', [side * 0.362, 0.238, -0.018], 0.106, 0.025, rotateCup);
    const emblem = mesh(headset, star, 'yellow', [side * 0.379, 0.238, -0.018], [0, side * Math.PI / 2, 0]);
    emblem.scale.setScalar(0.073);
  }

  // Expressive mesh eyes, brows and switchable mouth poses sit on the base face.
  const eyes = [];
  const brows = [];
  for (const side of [-1, 1]) {
    const eye = joint(head, [side * 0.118, 0.226, 0.283]);
    eye.rotation.y = side * 0.19;
    form(eye, 'lashes', [0, 0, 0], [0.094, 0.082, 0.027]);
    form(eye, 'white', [0, -0.006, 0.012], [0.081, 0.067, 0.027]);
    form(eye, 'iris', [0.009, -0.003, 0.034], [0.044, 0.061, 0.021]);
    form(eye, 'dark', [0.013, -0.002, 0.051], [0.025, 0.04, 0.012]);
    form(eye, 'white', [-0.005, 0.022, 0.064], [0.016, 0.018, 0.005]);
    form(eye, 'white', [0.026, -0.018, 0.063], [0.008, 0.008, 0.004]);
    eyes.push(eye);
    const brow = joint(head, [side * 0.117, 0.332, 0.282]);
    path(brow, 'hair', [[-0.065, -0.001, -0.01], [0, 0.019, 0.003], [0.063, 0.007, -0.01]], 0.012);
    brows.push(brow);
    form(head, 'blush', [side * 0.172, 0.131, 0.268], [0.041, 0.022, 0.008], [0, side * 0.29, 0]);
  }
  const smile = joint(head, [0, 0.092, 0.283]);
  path(smile, 'mouth', [[-0.061, 0.013, -0.005], [0, -0.015, 0.014], [0.061, 0.014, -0.005]], 0.011);
  const grin = joint(head, [0, 0.087, 0.283]);
  form(grin, 'mouth', [0, 0, 0], [0.078, 0.045, 0.027]);
  form(grin, 'white', [0, 0.02, 0.018], [0.064, 0.016, 0.012]);
  form(grin, 'tongue', [0, -0.022, 0.022], [0.046, 0.015, 0.012]);
  const surprised = joint(head, [0, 0.086, 0.292]);
  form(surprised, 'mouth', [0, 0, 0], [0.038, 0.055, 0.018]);
  form(surprised, 'tongue', [0, -0.021, 0.013], [0.028, 0.016, 0.008]);

  // Oversized hoodie, folded hood, kangaroo pocket, drawstrings and cuffs.
  form(abdomen, 'orange', [0, 0.067, -0.008], [0.304, 0.225, 0.192]);
  form(torso, 'orange', [0, 0.14, -0.002], [0.323, 0.21, 0.179]);
  form(abdomen, 'cuff', [0, -0.047, 0], [0.285, 0.067, 0.181]);
  form(hood, 'shadow', [0, 0, 0], [0.264, 0.122, 0.166], [0.33, 0, 0]);
  form(hood, 'orange', [0, -0.035, -0.035], [0.254, 0.139, 0.151], [0.33, 0, 0]);
  const pocket = form(abdomen, 'cuff', [0, -0.004, 0.164], [0.18, 0.08, 0.04]);
  for (const side of [-1, 1]) {
    path(torso, 'tape', [[side * 0.05, 0.244, 0.13], [side * 0.077, 0.15, 0.18], [side * 0.09, 0.055, 0.172]], 0.009);
    form(torso, 'yellow', [side * 0.09, 0.045, 0.174], [0.009, 0.023, 0.009]);
  }

  // Accessory is bone-parented, with separate sway and compression controls.
  form(pack, 'pack', [0, -0.035, -0.073], [0.253, 0.34, 0.15]);
  form(pack, 'pocket', [0, -0.160, -0.17], [0.215, 0.135, 0.075]);
  path(pack, 'orange', [[-0.145, 0.156, -0.168], [0, 0.181, -0.207], [0.145, 0.156, -0.168]], 0.01);
  disc(pack, 'tape', [0.077, -0.134, -0.243], 0.071, 0.015, [Math.PI / 2, 0, 0]);
  disc(pack, 'yellow', [0.077, -0.134, -0.254], 0.063, 0.012, [Math.PI / 2, 0, 0]);
  for (const d of [-0.019, 0.019]) {
    form(pack, 'dark', [0.077 + d, -0.111, -0.262], [0.007, 0.011, 0.004]);
    path(torso, 'pack', [[d * 10, 0.286, -0.05], [d * 12, 0.19, 0.132], [d * 11, 0.025, 0.161]], 0.022);
  }
  path(pack, 'dark', [[0.044, -0.143, -0.266], [0.077, -0.164, -0.266], [0.11, -0.143, -0.266]], 0.005);

  for (const side of ['L', 'R']) {
    const upperArm = mount('UpperArm' + side);
    const forearm = mount('LowerArm' + side);
    const thigh = mount('UpperLeg' + side);
    const shin = mount('LowerLeg' + side);
    const foot = mount('Foot' + side);
    form(upperArm, 'orange', [0, 0.135, 0], [0.118, 0.20, 0.111]);
    form(forearm, 'orange', [0, 0.105, 0], [0.102, 0.148, 0.098]);
    disc(forearm, 'cuff', [0, 0.218, 0], 0.081, 0.049);
    form(thigh, 'pants', [0, 0.118, 0], [0.125, 0.182, 0.129]);
    form(shin, 'pants', [0, 0.126, 0], [0.105, 0.168, 0.098]);
    const cargo = form(thigh, 'pocket', [(side === 'L' ? 1 : -1) * 0.101, 0.143, -0.027], [0.049, 0.071, 0.076]);
    cargo.rotation.z = 0.1;
    const shoe = joint(foot);
    shoe.rotation.set(-Math.PI / 2, 0, Math.PI);
    form(shoe, 'white', [0, 0.024, 0.104], [0.1, 0.036, 0.194]);
    form(shoe, 'orange', [0, 0.061, 0.094], [0.096, 0.065, 0.182]);
    form(shoe, 'white', [0, 0.057, 0.231], [0.088, 0.047, 0.065]);
    for (let i = 0; i < 3; i++) path(shoe, 'white', [[-0.038, 0.105, 0.083 + i * 0.026], [0.038, 0.105, 0.092 + i * 0.026]], 0.008);
  }

  const pointer = mount('FistR');
  const finger = form(pointer, 'skin', [0, 0.056, 0], [0.022, 0.069, 0.022]);
  finger.visible = false;

  return {
    headset, bun, fringe, pack, hood, pocket, eyes, brows, smile, grin, surprised, pointer, finger,
    dispose: () => {
      geometries.forEach((geometry) => geometry.dispose());
      Object.values(materials).forEach((material) => material.dispose());
    },
  };
}
