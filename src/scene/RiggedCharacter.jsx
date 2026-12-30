import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import { AnimationMixer, Box3, LoopOnce, LoopRepeat, Vector3 } from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

export const CHARACTER_URL = '/assets/models/characters/casual-character.glb';

export default function RiggedCharacter({ clip = 'Walk', height = 1.7, speed = 1, phase = 0 }) {
  const { scene, animations } = useGLTF(CHARACTER_URL);
  const { model, mixer, scale } = useMemo(() => {
    const model = clone(scene);
    const bounds = new Box3().setFromObject(model);
    const center = bounds.getCenter(new Vector3());
    model.position.set(-center.x, -bounds.min.y, -center.z);
    model.traverse((object) => {
      if (object.isMesh) object.castShadow = true;
    });
    return { model, mixer: new AnimationMixer(model), scale: height / (bounds.max.y - bounds.min.y) };
  }, [scene, height]);
  const currentAction = useRef(null);

  useEffect(() => {
    const selected = animations.find(({ name }) => name === clip);
    if (!selected) return;
    const action = mixer.clipAction(selected).reset();
    const loop = clip === 'Walk' || clip === 'Idle';
    action.setLoop(loop ? LoopRepeat : LoopOnce, loop ? Infinity : 1);
    action.clampWhenFinished = !loop;
    if (loop) action.time = phase % selected.duration;
    action.play();
    if (currentAction.current && currentAction.current !== action) {
      action.crossFadeFrom(currentAction.current, 0.12, false);
    }
    currentAction.current = action;
  }, [animations, clip, mixer, phase]);

  useEffect(() => () => mixer.stopAllAction(), [mixer]);
  useFrame((_, delta) => mixer.update(Math.min(delta, 0.05) * speed));

  return <group scale={scale}><primitive object={model} /></group>;
}
