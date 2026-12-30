import React, { Suspense, useEffect, useMemo } from 'react';
import { useGLTF } from '@react-three/drei';
import { Box3, Vector3 } from 'three';

import AssetBoundary from '../components/AssetBoundary';

export { AssetBoundary };

function ModelInstance({ url, width, height, depth, lift, wheelRefs }) {
  const { scene } = useGLTF(url);
  const { model, fit, wheels } = useMemo(() => {
    const model = scene.clone(true);
    const bounds = new Box3().setFromObject(model);
    const size = bounds.getSize(new Vector3());
    const center = bounds.getCenter(new Vector3());
    if (bounds.isEmpty() || Math.min(size.x, size.y, size.z) <= 0) {
      throw new Error(`Model has no usable 3D bounds: ${url}`);
    }

    const fit = Math.min(width / size.x, height / size.y, depth / size.z);
    model.position.set(-center.x, -bounds.min.y, -center.z);
    const wheels = [];
    model.traverse((object) => {
      if (object.isMesh) {
        object.castShadow = true;
        object.receiveShadow = true;
      }
      if (/^wheel-(front|back)-(left|right)$/.test(object.name)) wheels.push(object);
    });
    return { model, fit, wheels };
  }, [scene, url, width, height, depth]);

  useEffect(() => {
    if (!wheelRefs) return;
    wheelRefs.current = wheels;
    return () => {
      if (wheelRefs.current === wheels) wheelRefs.current = [];
    };
  }, [wheelRefs, wheels]);

  return (
    <group position={[0, lift, 0]} scale={fit}>
      <primitive object={model} />
    </group>
  );
}

export default function SceneModel({ fallback = null, lift = 0, ...props }) {
  return (
    <AssetBoundary key={props.url} fallback={fallback}>
      <Suspense fallback={fallback}>
        <ModelInstance {...props} lift={lift} />
      </Suspense>
    </AssetBoundary>
  );
}
