import React, { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import * as THREE from 'three';

const HUB_TOP = new THREE.Vector3(0, 3.4, 0);
const HUB_BASE = new THREE.Vector3(0, 0.4, 0);
const _tempVec = new THREE.Vector3();
const _dummy = new THREE.Object3D();

const POLICY_COLORS = {
  cost_first: '#22d3ee',
  green_first: '#00e5a0',
  battery_preserving: '#f59e0b',
};

/**
 * Renders animated energy conduits between buildings and the central grid hub,
 * plus burst animations during Federated Learning rounds and Multi-Agent Negotiations.
 */
export default function NetworkFlows({
  nodes,
  currentLoads,
  flPulseActive,
  negPulseActive,
  negSignals = [],
  reducedMotion = false,
}) {
  const energyPulsesRef = useRef(null);
  const flPulsesRef = useRef(null);
  const negPulsesRef = useRef(null);

  const nodeMap = useMemo(() => {
    const map = {};
    nodes.forEach((n) => {
      map[n.id] = n;
    });
    return map;
  }, [nodes]);

  const energyCurves = useMemo(() => {
    return nodes.map((node) => {
      const start = new THREE.Vector3(node.position.x, 0.4, node.position.z);
      const mid = new THREE.Vector3(
        node.position.x * 0.5,
        1.8,
        node.position.z * 0.5
      );
      const curve = new THREE.QuadraticBezierCurve3(start, mid, HUB_BASE);
      return {
        nodeId: node.id,
        curve,
        points: curve.getPoints(20),
      };
    });
  }, [nodes]);

  const flCurves = useMemo(() => {
    return nodes.map((node) => {
      const start = new THREE.Vector3(node.position.x, 3.2, node.position.z);
      const mid = new THREE.Vector3(
        node.position.x * 0.48,
        6.4,
        node.position.z * 0.48
      );
      return new THREE.QuadraticBezierCurve3(start, mid, HUB_TOP);
    });
  }, [nodes]);

  const negArcs = useMemo(() => {
    if (!negSignals.length) {
      return nodes.map((node) => {
        const start = new THREE.Vector3(node.position.x, 2.5, node.position.z);
        const mid = new THREE.Vector3(node.position.x * 0.5, 5.2, node.position.z * 0.5);
        return {
          curve: new THREE.QuadraticBezierCurve3(start, mid, HUB_TOP),
          colorObj: new THREE.Color(POLICY_COLORS[node.policy] || '#00e5a0'),
        };
      });
    }

    return negSignals
      .filter((s) => nodeMap[s.from_node] || nodeMap[s.to_node])
      .slice(0, 20)
      .map((sig) => {
        const fromPos =
          sig.from_node === 'COORDINATOR'
            ? HUB_TOP
            : new THREE.Vector3(
                nodeMap[sig.from_node].position.x,
                2.6,
                nodeMap[sig.from_node].position.z
              );
        const toPos =
          sig.to_node === 'COORDINATOR'
            ? HUB_TOP
            : new THREE.Vector3(
                nodeMap[sig.to_node].position.x,
                2.6,
                nodeMap[sig.to_node].position.z
              );
        const mid = new THREE.Vector3()
          .addVectors(fromPos, toPos)
          .multiplyScalar(0.5);
        mid.y += 2.6;
        return {
          curve: new THREE.QuadraticBezierCurve3(fromPos, mid, toPos),
          colorObj: new THREE.Color(POLICY_COLORS[sig.policy] || '#00e5a0'),
        };
      });
  }, [negSignals, nodes, nodeMap]);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();

    // 1. Continuous energy flow pulses along grid conduits
    if (energyPulsesRef.current && energyCurves.length > 0) {
      energyCurves.forEach((item, idx) => {
        const kwh = currentLoads?.[item.nodeId] ?? 30;
        const rate = reducedMotion ? 0.15 : 0.25 + Math.min(kwh / 160, 0.85);
        const u = (t * rate + idx * 0.21) % 1;
        item.curve.getPoint(u, _tempVec);
        _dummy.position.copy(_tempVec);
        _dummy.scale.setScalar(1);
        _dummy.updateMatrix();
        energyPulsesRef.current.setMatrixAt(idx, _dummy.matrix);
      });
      energyPulsesRef.current.instanceMatrix.needsUpdate = true;
    }

    // 2. FL model update packets flowing upward into the aggregator tower
    if (flPulsesRef.current && flCurves.length > 0) {
      flCurves.forEach((curve, idx) => {
        if (!flPulseActive) {
          _dummy.scale.setScalar(0.0001);
          _dummy.updateMatrix();
          flPulsesRef.current.setMatrixAt(idx, _dummy.matrix);
          return;
        }
        const u = (t * 0.75 + idx * 0.13) % 1;
        curve.getPoint(u, _tempVec);
        _dummy.position.copy(_tempVec);
        _dummy.scale.setScalar(1.35);
        _dummy.updateMatrix();
        flPulsesRef.current.setMatrixAt(idx, _dummy.matrix);
      });
      flPulsesRef.current.instanceMatrix.needsUpdate = true;
    }

    // 3. Negotiation bid & decision signal packets arcing between nodes & coordinator
    if (negPulsesRef.current && negArcs.length > 0) {
      negArcs.forEach((arc, idx) => {
        if (!negPulseActive) {
          _dummy.scale.setScalar(0.0001);
          _dummy.updateMatrix();
          negPulsesRef.current.setMatrixAt(idx, _dummy.matrix);
          return;
        }
        const u = (t * 0.95 + idx * 0.11) % 1;
        arc.curve.getPoint(u, _tempVec);
        _dummy.position.copy(_tempVec);
        _dummy.scale.setScalar(1.25);
        _dummy.updateMatrix();
        negPulsesRef.current.setMatrixAt(idx, _dummy.matrix);
        negPulsesRef.current.setColorAt(idx, arc.colorObj);
      });
      negPulsesRef.current.instanceMatrix.needsUpdate = true;
      if (negPulsesRef.current.instanceColor) {
        negPulsesRef.current.instanceColor.needsUpdate = true;
      }
    }
  });

  return (
    <group>
      {/* Static grid conduit lines */}
      {energyCurves.map((item) => (
        <Line
          key={`conduit-${item.nodeId}`}
          points={item.points}
          color="#1e4d6b"
          lineWidth={1.4}
          transparent
          opacity={0.65}
        />
      ))}

      {/* Live energy flow packets */}
      {energyCurves.length > 0 && (
        <instancedMesh
          ref={energyPulsesRef}
          args={[null, null, energyCurves.length]}
          frustumCulled={false}
        >
          <sphereGeometry args={[0.17, 10, 10]} />
          <meshBasicMaterial color="#00e5a0" />
        </instancedMesh>
      )}

      {/* FL round model update packets */}
      {flCurves.length > 0 && (
        <instancedMesh
          ref={flPulsesRef}
          args={[null, null, flCurves.length]}
          frustumCulled={false}
        >
          <octahedronGeometry args={[0.26, 0]} />
          <meshBasicMaterial color="#22d3ee" />
        </instancedMesh>
      )}

      {/* Agent negotiation signal packets */}
      {negArcs.length > 0 && (
        <instancedMesh
          ref={negPulsesRef}
          args={[null, null, negArcs.length]}
          frustumCulled={false}
        >
          <sphereGeometry args={[0.22, 10, 10]} />
          <meshBasicMaterial color="#ffffff" />
        </instancedMesh>
      )}
    </group>
  );
}
