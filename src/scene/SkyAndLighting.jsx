import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const _skyColor = new THREE.Color();
const _morningSky = new THREE.Color('#dde7f0');
const _daySky = new THREE.Color('#e6ecf2');
const _sunsetSky = new THREE.Color('#e8d9cb');
const _nightSky = new THREE.Color('#1f2a3a');

const _sunColor = new THREE.Color();
const _morningSun = new THREE.Color('#fff5e4');
const _daySun = new THREE.Color('#fffaf0');
const _sunsetSun = new THREE.Color('#fdba74');
const _nightMoon = new THREE.Color('#93c5fd');

/**
 * Architectural miniature lighting & 4-stage time-of-day sky
 * with procedural RoomEnvironment IBL for realistic PBR metals, solar panels, and car glass.
 */
export default function SkyAndLighting({
  timestamp,
  manualHour = null,
  simplified = false,
}) {
  const { scene, gl } = useThree();
  const dirLightRef = useRef(null);
  const hemiLightRef = useRef(null);

  // Zero-404 procedural RoomEnvironment IBL map
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.65;
    pmrem.dispose();
    return () => {
      if (scene.environment === envTex) {
        scene.environment = null;
      }
      envTex.dispose();
    };
  }, [gl, scene]);

  const hourFloat = useMemo(() => {
    if (manualHour !== null && Number.isFinite(manualHour)) {
      return manualHour;
    }
    if (!timestamp) return 11;
    const parsed = new Date(timestamp);
    if (Number.isNaN(parsed.getTime())) return 11;
    return parsed.getUTCHours() + parsed.getUTCMinutes() / 60;
  }, [timestamp, manualHour]);

  const phaseFactors = useMemo(() => {
    const rad = ((hourFloat - 6) / 24) * Math.PI * 2;
    const daylight = THREE.MathUtils.clamp(Math.sin(rad) * 0.5 + 0.5, 0, 1);
    const morning = Math.exp(-((hourFloat - 7.5) ** 2) / 3.2);
    const sunset = Math.exp(-((hourFloat - 18.2) ** 2) / 2.6);
    return { daylight, morning, sunset };
  }, [hourFloat]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const { daylight, morning, sunset } = phaseFactors;

    _skyColor.copy(_nightSky).lerp(_daySky, daylight);
    if (morning > 0.05) _skyColor.lerp(_morningSky, morning * 0.65);
    if (sunset > 0.05) _skyColor.lerp(_sunsetSky, sunset * 0.72);

    if (!scene.background || !scene.background.isColor) {
      scene.background = _skyColor.clone();
    } else {
      scene.background.lerp(_skyColor, 1 - Math.exp(-4 * dt));
    }

    if (scene.fog) {
      scene.fog.color.copy(scene.background);
    }

    if (dirLightRef.current) {
      const sunAngle = ((hourFloat - 6) / 24) * Math.PI * 2;
      const targetX = Math.cos(sunAngle) * 32;
      const targetY = Math.max(14, Math.abs(Math.sin(sunAngle)) * 28 + 10);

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
      dirLightRef.current.position.z = 22;

      _sunColor.copy(_nightMoon).lerp(_daySun, daylight);
      if (morning > 0.05) _sunColor.lerp(_morningSun, morning * 0.45);
      if (sunset > 0.05) _sunColor.lerp(_sunsetSun, sunset * 0.75);

      dirLightRef.current.color.lerp(_sunColor, 1 - Math.exp(-4 * dt));
      dirLightRef.current.intensity = THREE.MathUtils.damp(
        dirLightRef.current.intensity,
        0.65 + daylight * 1.45,
        4,
        dt
      );
    }

    if (hemiLightRef.current) {
      hemiLightRef.current.intensity = THREE.MathUtils.damp(
        hemiLightRef.current.intensity,
        0.48 + daylight * 0.52,
        4,
        dt
      );
    }
  });

  return (
    <>
      <fogExp2 attach="fog" args={['#e6ecf2', 0.0068]} />
      <hemisphereLight
        ref={hemiLightRef}
        args={['#eff6ff', '#cbd5e1', 0.85]}
      />
      <directionalLight
        ref={dirLightRef}
        position={[24, 30, 22]}
        intensity={1.85}
        castShadow={!simplified}
        shadow-mapSize-width={simplified ? 512 : 2048}
        shadow-mapSize-height={simplified ? 512 : 2048}
        shadow-camera-near={4}
        shadow-camera-far={95}
        shadow-camera-left={-30}
        shadow-camera-right={30}
        shadow-camera-top={30}
        shadow-camera-bottom={-30}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
      />
      <directionalLight position={[-22, 16, -20]} intensity={0.42} color="#dbeafe" />
    </>
  );
}
