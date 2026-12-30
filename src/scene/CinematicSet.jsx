import React, { useEffect, useMemo } from 'react';
import { Environment, Lightformer, Sky } from '@react-three/drei';
import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from 'three';
import SceneModel from './SceneModel';
import { getSolarTexture } from './proceduralTextures';

const BUILDINGS = [
  [-21, -30, 'building-skyscraper-a', 20, 8],
  [-14, -24, 'building-i', 9, 8],
  [20, -22, 'building-skyscraper-a', 22, 8],
  [29, -29, 'building-i', 12, 10],
  [11, -31, 'building-skyscraper-a', 19, 7],
  [-19, -7, 'building-a', 5, 8],
  [-21, 10, 'building-skyscraper-a', 15, 7],
  [26, 3, 'building-a', 8, 10],
  [19, 14, 'building-i', 9, 10],
  [-14, 22, 'building-i', 10, 9],
  [-6, 31, 'building-skyscraper-a', 21, 9],
  [5, 28, 'building-a', 8, 10],
  [14, 37, 'building-skyscraper-a', 23, 11],
  [-22, 34, 'building-skyscraper-a', 18, 11],
];

const TREES = [
  [-8.9, -22, 1.1], [-8.9, -12, 1], [-9.5, 1, 1.15], [-10, 12, 1],
  [11.7, -20, 1.4], [11.7, -10, 1], [11.7, 4, 1.2], [11.7, 14, 1.3],
  [2, -16, 0.85], [8, 11, 0.7], [16, -7, 1.2],
  [-6, 20, 1.15], [2, 21, 1.25], [8, 21, 1.1],
];

function Surface({ x = 0, z = 0, y = 0, width, depth, color, map }) {
  return (
    <mesh position={[x, y, z]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <planeGeometry args={[width, depth]} />
      <meshStandardMaterial color={color} map={map} roughness={0.88} />
    </mesh>
  );
}

function Solid({ position, size, color, roughness = 0.8 }) {
  return (
    <mesh position={position} castShadow receiveShadow>
      <boxGeometry args={size} />
      <meshStandardMaterial color={color} roughness={roughness} />
    </mesh>
  );
}

function makeAsphalt() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const pixels = ctx.createImageData(128, 128);
  let seed = 97;
  for (let i = 0; i < pixels.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const grain = 62 + (seed >>> 27);
    pixels.data.set([grain, grain + 2, grain + 3, 255], i);
  }
  ctx.putImageData(pixels, 0, 0);
  const texture = new CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.repeat.set(15, 44);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function Tree({ x, z, size }) {
  return (
    <group position={[x, 0, z]} scale={size}>
      <mesh castShadow position={[0, 1.05, 0]} rotation={[0, 0, -0.09]}>
        <cylinderGeometry args={[0.07, 0.15, 2.1, 7]} />
        <meshStandardMaterial color="#534b39" />
      </mesh>
      {[[0, 2.58, 0], [-0.47, 2.18, 0.2], [0.47, 2.22, -0.14]].map((position, index) => (
        <mesh key={index} castShadow receiveShadow position={position} scale={index === 0 ? [1, 1.2, 0.9] : [0.75, 0.85, 0.7]}>
          <icosahedronGeometry args={[0.98, 2]} />
          <meshStandardMaterial color={['#47694d', '#557957', '#345945'][index]} roughness={0.92} flatShading />
        </mesh>
      ))}
    </group>
  );
}

function Streetlight({ x, z }) {
  return (
    <group position={[x, 0, z]}>
      <Solid position={[0, 2.35, 0]} size={[0.12, 4.7, 0.12]} color="#303f42" />
      <Solid position={[0.48, 4.66, 0]} size={[1.02, 0.12, 0.15]} color="#303f42" />
      <mesh position={[0.83, 4.58, 0]}>
        <boxGeometry args={[0.48, 0.075, 0.24]} />
        <meshStandardMaterial color="#fff0cc" emissive="#ffc882" emissiveIntensity={1.5} />
      </mesh>
    </group>
  );
}

function Canopy() {
  return (
    <group position={[5.8, 0, 5.75]}>
      {[-2.1, 2.1].map((x) => <Solid key={x} position={[x, 1.76, 2.2]} size={[0.2, 3.52, 0.26]} color="#3b5050" />)}
      <Solid position={[0, 3.56, 0]} size={[5.7, 0.24, 5]} color="#36474b" roughness={0.45} />
      <mesh position={[0, 3.69, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[5.32, 4.6]} />
        <meshStandardMaterial map={getSolarTexture()} roughness={0.36} metalness={0.25} />
      </mesh>
      {[-1.4, 1.4].map((z) => (
        <mesh key={z} position={[0, 3.43, z]}>
          <boxGeometry args={[5.2, 0.035, 0.06]} />
          <meshStandardMaterial color="#d5e8de" emissive="#a8e6d4" emissiveIntensity={1.3} />
        </mesh>
      ))}
    </group>
  );
}

export default function CinematicSet() {
  const asphalt = useMemo(makeAsphalt, []);
  useEffect(() => () => asphalt.dispose(), [asphalt]);

  return (
    <>
      <Sky distance={150} sunPosition={[-34, 14, -19]} turbidity={4} rayleigh={1.9} mieCoefficient={0.012} mieDirectionalG={0.76} />
      <fog attach="fog" args={['#a6bac5', 30, 77]} />
      <hemisphereLight args={['#c3e1f6', '#827259', 1.65]} />
      <directionalLight
        position={[-16, 20, -10]} color="#ffd0a1" intensity={2.55} castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-22} shadow-camera-right={22}
        shadow-camera-top={26} shadow-camera-bottom={-26}
        shadow-camera-far={80} shadow-normalBias={0.045}
        shadow-radius={3}
      />
      <Environment resolution={128} frames={1} environmentIntensity={0.82}>
        <Lightformer intensity={3.1} color="#e1f5ff" position={[0, 9, 0]} rotation={[Math.PI / 2, 0, 0]} scale={[18, 14, 1]} />
        <Lightformer intensity={2.6} color="#ffbe85" position={[-8, 3, -4]} rotation={[0, Math.PI / 2, 0]} scale={[12, 4, 1]} />
        <Lightformer intensity={1.3} color="#77c1e8" position={[9, 2, 4]} rotation={[0, -Math.PI / 2, 0]} scale={[10, 4, 1]} />
      </Environment>

      <Surface y={-0.055} width={180} depth={180} color="#687e61" />
      <Surface z={-12} width={21} depth={63} color="#a9afb0" map={asphalt} />
      <Surface x={5} z={5} y={0.012} width={9} depth={10} color="#404e52" />
      <Solid position={[-10.05, 0.04, -12]} size={[1.8, 0.14, 63]} color="#b6bab0" />
      <Solid position={[10.6, 0.04, -12]} size={[1.2, 0.14, 63]} color="#b6bab0" />
      <Solid position={[7, 0.08, 8]} size={[7.8, 0.2, 1.25]} color="#b9bfb2" />
      {Array.from({ length: 10 }, (_, index) => (
        <Surface key={index} x={-5.7} z={index * 5 - 33} y={0.015} width={0.11} depth={2.6} color="#d7cfad" />
      ))}
      <Surface x={-8.5} z={-13} y={0.015} width={0.12} depth={57} color="#e3ddc7" />
      <Surface x={8.7} z={-17} y={0.015} width={0.12} depth={42} color="#e3ddc7" />

      {[2.2, 5.55].map((z) => <Surface key={z} x={4.5} z={z} y={0.028} width={6.1} depth={0.12} color="#e1e6d6" />)}
      <Surface x={7.55} z={3.875} y={0.028} width={0.12} depth={3.4} color="#86beba" />
      <Surface x={7.1} z={3.875} y={0.026} width={0.7} depth={2.8} color="#416e6a" />
      <Solid position={[6.55, 0.06, 3.875]} size={[0.17, 0.12, 1.85]} color="#8c9882" />
      <Canopy />
      {TREES.map(([x, z, size]) => <Tree key={x + ':' + z} x={x} z={z} size={size} />)}
      {[-23, -10, 4, 16].map((z) => <Streetlight key={z} x={-9.6} z={z} />)}
      <Streetlight x={10.5} z={-8} />
      {BUILDINGS.map(([x, z, name, height, width]) => (
        <group key={x + ':' + z} position={[x, 0, z]} rotation={[0, x > 0 ? -0.17 : 0.14, 0]}>
          <Solid position={[0, 0.015, 0]} size={[width + 1.6, 0.17, width + 1.4]} color="#a8afa4" />
          <SceneModel url={`/assets/models/buildings/commercial/${name}.glb`} width={width} depth={width} height={height} lift={0.1} />
        </group>
      ))}
    </>
  );
}
