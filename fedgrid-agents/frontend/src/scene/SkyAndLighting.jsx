import React, { useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

const _skyColor = new THREE.Color();
const _daySky = new THREE.Color('#13294b');
const _dawnSky = new THREE.Color('#2d223b');
const _nightSky = new THREE.Color('#050811');

const _sunColor = new THREE.Color();
const _daySun = new THREE.Color('#fff5e4');
const _goldenSun = new THREE.Color('#fb923c');
const _moonLight = new THREE.Color('#60a5fa');

/**
 * Dynamic day/night cycle driven by the active dataset timestamp hour.
 * Smoothly blends sky color, horizon fog, sun/moon arc, and hemisphere fill.
 */
export default function SkyAndLighting({ timestamp }) {
  const { scene } = useThree();
  const dirLightRef = useRef(null);
  const hemiLightRef = useRef(null);

  const hourFloat = useMemo(() => {
    if (!timestamp) return 14;
    const parsed = new Date(timestamp);
    if (Number.isNaN(parsed.getTime())) return 14;
    return parsed.getHours() + parsed.getMinutes() / 60;
  }, [timestamp]);

  // Normalized daylight factor [0 = deep night, 1 = bright noon]
  const daylight = useMemo(() => {
    const rad = ((hourFloat - 6) / 24) * Math.PI * 2;
    return THREE.MathUtils.clamp(Math.sin(rad) * 0.5 + 0.5, 0, 1);
  }, [hourFloat]);

  const twilight = useMemo(() => {
    // Peaks around 6:00 and 18:00
    const morning = Math.exp(-((hourFloat - 6.2) ** 2) / 2.2);
    const evening = Math.exp(-((hourFloat - 18.2) ** 2) / 2.5);
    return Math.min(1, morning + evening);
  }, [hourFloat]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);

    // Blend sky color smoothly: night -> twilight -> day
    _skyColor.copy(_nightSky).lerp(_daySky, daylight);
    if (twilight > 0.05) {
      _skyColor.lerp(_dawnSky, twilight * 0.65);
    }

    if (!scene.background || !scene.background.isColor) {
      scene.background = _skyColor.clone();
    } else {
      scene.background.lerp(_skyColor, 1 - Math.exp(-3.5 * dt));
    }

    if (scene.fog) {
      scene.fog.color.copy(scene.background);
    }

    if (dirLightRef.current) {
      const sunAngle = ((hourFloat - 6) / 24) * Math.PI * 2;
      const targetX = Math.cos(sunAngle) * 34;
      const targetY = Math.max(8, Math.abs(Math.sin(sunAngle)) * 32 + 6);
      const targetZ = 18;

      dirLightRef.current.position.x = THREE.MathUtils.damp(
        dirLightRef.current.position.x,
        targetX,
        4,
        dt
      );
      dirLightRef.current.position.y = THREE.MathUtils.damp(
        dirLightRef.current.position.y,
        targetY,
        4,
        dt
      );
      dirLightRef.current.position.z = targetZ;

      _sunColor.copy(_moonLight).lerp(_daySun, daylight);
      if (twilight > 0.05) {
        _sunColor.lerp(_goldenSun, twilight * 0.7);
      }
      dirLightRef.current.color.lerp(_sunColor, 1 - Math.exp(-4 * dt));
      dirLightRef.current.intensity = THREE.MathUtils.damp(
        dirLightRef.current.intensity,
        0.55 + daylight * 1.45,
        4,
        dt
      );
    }

    if (hemiLightRef.current) {
      hemiLightRef.current.intensity = THREE.MathUtils.damp(
        hemiLightRef.current.intensity,
        0.42 + daylight * 0.58,
        4,
        dt
      );
    }
  });

  return (
    <>
      <fogExp2 attach="fog" args={['#050811', 0.011]} />
      <hemisphereLight
        ref={hemiLightRef}
        args={['#38bdf8', '#09111e', 0.65]}
      />
      <directionalLight
        ref={dirLightRef}
        position={[24, 28, 18]}
        intensity={1.2}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-near={2}
        shadow-camera-far={90}
        shadow-camera-left={-32}
        shadow-camera-right={32}
        shadow-camera-top={32}
        shadow-camera-bottom={-32}
        shadow-bias={-0.0005}
      />
      <pointLight position={[0, 12, 0]} intensity={0.8} distance={48} color="#22d3ee" />
    </>
  );
}
