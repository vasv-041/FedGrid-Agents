import {
  AnimationMixer, Box3, Color, DirectionalLight, Group, HemisphereLight,
  OrthographicCamera, Scene, Vector3, WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

if (!import.meta.env.DEV) {
  document.body.textContent = 'The character review is available in development only.';
} else {
  startReview();
}

function startReview() {
  const stage = document.querySelector('#stage');
  const status = document.querySelector('#status');
  const empty = document.querySelector('#empty');
  const pick = document.querySelector('#asset');
  const seated = document.querySelector('#seated');
  const walking = document.querySelector('#walking');
  const forward = document.querySelector('#forward');
  const buttons = [...document.querySelectorAll('[data-view], [data-pose]')];
  const angles = { front: 0, side: Math.PI / 2, back: Math.PI, 'three-quarter': Math.PI / 4 };
  const root = new Group();
  const scene = new Scene();
  scene.background = new Color('#303832');
  scene.add(root);
  scene.add(new HemisphereLight('#fff3de', '#84968d', 2.25));
  for (const [x, y, z, color, intensity] of [[3, 5, 4, '#fff0d9', 2.4], [-4, 2, 2, '#cbdff7', 1.2], [-1, 4, -4, '#fff6e6', 1.65]]) {
    const light = new DirectionalLight(color, intensity);
    light.position.set(x, y, z);
    scene.add(light);
  }

  let renderer;
  try {
    renderer = new WebGLRenderer({ antialias: true });
  } catch {
    status.textContent = 'This browser could not initialize WebGL.';
    pick.disabled = true;
    return;
  }
  stage.prepend(renderer.domElement);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
  const manager = new GLTFLoader().manager;
  manager.setURLModifier((source) => /^(blob:|data:)/i.test(source) ? source : 'data:,');
  const loader = new GLTFLoader(manager);
  const center = new Vector3();
  let radius = 2;
  let view = 'front';
  let candidate;
  let mixer;
  let action;
  let previousTime;
  let frames = 0;
  let revision = 0;

  function frame() {
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    renderer.setSize(width, height, false);
    const aspect = width / height;
    const halfHeight = radius * 0.277 / Math.min(1, aspect);
    camera.left = -halfHeight * aspect;
    camera.right = halfHeight * aspect;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    const theta = angles[view];
    const distance = radius;
    camera.position.set(center.x + Math.sin(theta) * distance, center.y, center.z + Math.cos(theta) * distance);
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  }

  function stopPose() {
    cancelAnimationFrame(frames);
    action?.stop();
    action = null;
    previousTime = undefined;
  }

  function animate(now) {
    if (previousTime !== undefined) mixer.update(Math.min((now - previousTime) / 1000, .05));
    previousTime = now;
    renderer.render(scene, camera);
    frames = requestAnimationFrame(animate);
  }

  function select(button) {
    buttons.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
    stopPose();
    if (button.dataset.view) {
      view = button.dataset.view;
      frame();
      return;
    }

    view = 'three-quarter';
    const mode = button.dataset.pose;
    const clip = candidate.animations.find(({ name }) => name === (mode === 'seated' ? seated.value : walking.value));
    if (!clip) return;
    action = mixer.clipAction(clip).reset().play();
    if (mode === 'seated') {
      action.time = Math.max(0, clip.duration - .001);
      mixer.update(0);
    } else {
      frames = requestAnimationFrame(animate);
    }
    frame();
  }

  function choices(list, names, match) {
    list.replaceChildren(new Option('Choose an embedded clip', ''));
    names.forEach((name) => list.add(new Option(name, name)));
    list.value = names.find((name) => match.test(name)) ?? '';
    list.disabled = !names.length;
  }

  function updatePoses() {
    for (const list of [seated, walking]) {
      const button = document.querySelector(`[data-pose="${list.id}"]`);
      button.disabled = !list.value;
      if (button.getAttribute('aria-pressed') === 'true') {
        select(list.value ? button : document.querySelector('[data-view="three-quarter"]'));
      }
    }
  }

  function dispose(model) {
    const resources = new Set();
    model.scene.traverse((object) => {
      if (!object.isMesh) return;
      resources.add(object.geometry);
      if (object.isSkinnedMesh) resources.add(object.skeleton);
      for (const material of [].concat(object.material)) {
        resources.add(material);
        Object.values(material).filter((value) => value?.isTexture).forEach((texture) => resources.add(texture));
      }
    });
    resources.forEach((resource) => resource?.dispose());
  }

  async function loadCandidate(name, read) {
    const request = ++revision;
    status.textContent = 'Opening character…';
    let loaded;
    try {
      if (!name.toLowerCase().endsWith('.glb')) throw new Error('Choose a self-contained .glb file.');
      loaded = await loader.parseAsync(await read(), '');
      if (request !== revision) { dispose(loaded); return; }

      let skins = 0;
      loaded.scene.traverse((object) => {
        if (object.isSkinnedMesh && object.skeleton?.bones.length) skins++;
      });
      if (!skins) throw new Error('This GLB has no skinned meshes with a skeleton.');
      const bounds = new Box3().setFromObject(loaded.scene, true);
      if (bounds.isEmpty()) throw new Error('This GLB has no measurable character geometry.');
      const size = bounds.getSize(new Vector3());

      stopPose();
      if (candidate) {
        mixer.uncacheRoot(candidate.scene);
        root.remove(candidate.scene);
        dispose(candidate);
      }
      candidate = loaded;
      radius = Math.max(size.y * 1.96, size.x * 1.88, size.z * 1.88);
      const modelCenter = bounds.getCenter(new Vector3());
      loaded.scene.position.sub(new Vector3(modelCenter.x, bounds.min.y, modelCenter.z));
      center.set(0, size.y * .5, 0);
      root.rotation.y = 0;
      forward.value = '0';
      root.add(candidate.scene);
      mixer = new AnimationMixer(candidate.scene);

      const clips = candidate.animations.map(({ name }) => name);
      choices(seated, clips, /driv|sit|seat/i);
      choices(walking, clips, /walk/i);
      buttons.forEach((button) => { button.disabled = false; });
      forward.disabled = false;
      empty.hidden = true;
      updatePoses();
      select(document.querySelector('[data-view="front"]'));
      status.textContent = `${name} · ${skins} skinned meshes · ${clips.length} embedded clips. Seated or walking review requires a matching clip.`;
    } catch (error) {
      if (loaded && loaded !== candidate) dispose(loaded);
      if (request === revision) status.textContent = error instanceof Error ? error.message : 'Could not load the character.';
    }
  }

  pick.addEventListener('change', () => {
    const file = pick.files[0];
    if (file) loadCandidate(file.name, () => file.arrayBuffer());
  });
  const previewPath = '/design-references/intro/review-assets/fedgrid-mascot.glb';
  loadCandidate('FedGrid mascot preview.glb', async () => {
    const response = await fetch(previewPath);
    if (!response.ok) throw new Error(`Default preview asset failed to load (HTTP ${response.status}).`);
    return response.arrayBuffer();
  });

  buttons.forEach((button) => button.addEventListener('click', () => select(button)));
  for (const list of [seated, walking]) list.addEventListener('change', updatePoses);
  forward.addEventListener('change', () => {
    root.rotation.y = Number(forward.value);
    frame();
  });
  const observer = new ResizeObserver(frame);
  observer.observe(stage);
  window.addEventListener('pagehide', () => {
    stopPose();
    observer.disconnect();
    if (candidate) dispose(candidate);
    renderer.dispose();
  }, { once: true });
  frame();
}
