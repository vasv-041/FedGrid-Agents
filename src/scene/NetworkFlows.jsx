import React, { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { SUBSTATION_POS } from './cityLayout';

const HUB_TOP = new THREE.Vector3(SUBSTATION_POS.x, 1.55, SUBSTATION_POS.z);
const HUB_BASE = new THREE.Vector3(SUBSTATION_POS.x, 0.35, SUBSTATION_POS.z);
const _tempVec = new THREE.Vector3();
const _dummy = new THREE.Object3D();

const POLICY_COLORS = {
  cost_first: '#2563eb',
  green_first: '#15803d',
  battery_preserving: '#b45309',
};

/**
 * Restrained grid feeder conduits linking surrounding site parcels to the East Grid Substation,
 * temporary agent coordination arcs during negotiation, and FL model-update packets.
 */
export default function NetworkFlows({
  nodes = [],
  currentLoads = {},
  flPhase = 'idle',
  flParticipants = [],
  negPulseActive = false,
  negSignals = [],
  showEnergyFlows = true,
  showAgentComms = true,
  showModelUpdates = true,
  isPlaying = true,
  reducedMotion = false,
}) {
  const energyPulsesRef = useRef(null);
  const flPulsesRef = useRef(null);
  const negPulsesRef = useRef(null);
  const animClockRef = useRef(0);

  const nodeMap = useMemo(() => {
    const map = {};
    nodes.forEach((n) => {
      map[n.id] = n;
    });
    return map;
  }, [nodes]);

  const getParcelPos = (node, y) => {
    const px = node?.parcel?.x ?? node?.position?.x ?? 0;
    const pz = node?.parcel?.z ?? node?.position?.z ?? 0;
    return new THREE.Vector3(px, y, pz);
  };

  const energyCurves = useMemo(() => {
    return nodes.map((node) => {
      const start = getParcelPos(node, 0.25);
      const mid = new THREE.Vector3(
        (start.x + HUB_BASE.x) * 0.5,
        0.55,
        (start.z + HUB_BASE.z) * 0.5
      );
      const curve = new THREE.QuadraticBezierCurve3(start, mid, HUB_BASE);
      return {
        nodeId: node.id,
        curve,
        points: curve.getPoints(18),
        colorObj: new THREE.Color(node.policy === 'battery_preserving' ? '#b45309' : '#15803d'),
      };
    });
  }, [nodes]);

  const flCurves = useMemo(() => {
    const activeNodes =
      flParticipants && flParticipants.length > 0
        ? nodes.filter((n) => flParticipants.includes(n.id))
        : nodes;
    return activeNodes.map((node) => {
      const start = getParcelPos(node, 2.6);
      const mid = new THREE.Vector3(
        (start.x + HUB_TOP.x) * 0.5,
        4.6,
        (start.z + HUB_TOP.z) * 0.5
      );
      return new THREE.QuadraticBezierCurve3(start, mid, HUB_TOP);
    });
  }, [nodes, flParticipants]);

  const negArcs = useMemo(() => {
    if (!negPulseActive || !showAgentComms || !negSignals.length) return [];

    return negSignals
      .filter((s) => nodeMap[s.from_node] || nodeMap[s.to_node])
      .slice(0, 18)
      .map((sig) => {
        const fromPos =
          sig.from_node === 'COORDINATOR' || sig.from_node === 'aggregator_hub'
            ? HUB_TOP
            : getParcelPos(nodeMap[sig.from_node], 2.2);
        const toPos =
          sig.to_node === 'COORDINATOR' || sig.to_node === 'aggregator_hub'
            ? HUB_TOP
            : getParcelPos(nodeMap[sig.to_node], 2.2);
        const mid = new THREE.Vector3().addVectors(fromPos, toPos).multiplyScalar(0.5);
        mid.y += 2.1;
        const curve = new THREE.QuadraticBezierCurve3(fromPos, mid, toPos);
        return {
          curve,
          points: curve.getPoints(18),
          color: POLICY_COLORS[sig.policy] || '#2563eb',
          colorObj: new THREE.Color(POLICY_COLORS[sig.policy] || '#2563eb'),
        };
      });
  }, [negPulseActive, showAgentComms, negSignals, nodeMap]);

  const flActive =
    showModelUpdates && (flPhase === 'transmitting' || flPhase === 'aggregating' || flPhase === 'local_training');

  useFrame((_, delta) => {
    if (isPlaying && !reducedMotion) {
      animClockRef.current += Math.min(delta, 0.05);
    }
    const t = animClockRef.current;

    if (energyPulsesRef.current && energyCurves.length > 0) {
      energyCurves.forEach((item, idx) => {
        if (!showEnergyFlows) {
          _dummy.scale.setScalar(0.0001);
          _dummy.updateMatrix();
          energyPulsesRef.current.setMatrixAt(idx, _dummy.matrix);
          return;
        }
        const kwh = currentLoads?.[item.nodeId] ?? 30;
        const rate = reducedMotion ? 0.12 : 0.2 + Math.min(kwh / 170, 0.65);
        const u = (t * rate + idx * 0.21) % 1;
        item.curve.getPoint(u, _tempVec);
        _dummy.position.copy(_tempVec);
        _dummy.scale.setScalar(0.72 + Math.min(kwh / 240, 0.45));
        _dummy.updateMatrix();
        energyPulsesRef.current.setMatrixAt(idx, _dummy.matrix);
        energyPulsesRef.current.setColorAt(idx, item.colorObj);
      });
      energyPulsesRef.current.instanceMatrix.needsUpdate = true;
      if (energyPulsesRef.current.instanceColor) {
        energyPulsesRef.current.instanceColor.needsUpdate = true;
      }
    }

    if (flPulsesRef.current && flCurves.length > 0) {
      flCurves.forEach((curve, idx) => {
        if (!flActive) {
          _dummy.scale.setScalar(0.0001);
          _dummy.updateMatrix();
          flPulsesRef.current.setMatrixAt(idx, _dummy.matrix);
          return;
        }
        const u = flPhase === 'local_training' ? 0.08 : (t * 0.72 + idx * 0.14) % 1;
        curve.getPoint(u, _tempVec);
        _dummy.position.copy(_tempVec);
        _dummy.scale.setScalar(flPhase === 'aggregating' ? 1.25 : 1.0);
        _dummy.updateMatrix();
        flPulsesRef.current.setMatrixAt(idx, _dummy.matrix);
      });
      flPulsesRef.current.instanceMatrix.needsUpdate = true;
    }

    if (negPulsesRef.current && negArcs.length > 0) {
      negArcs.forEach((arc, idx) => {
        const u = (t * 0.85 + idx * 0.11) % 1;
        arc.curve.getPoint(u, _tempVec);
        _dummy.position.copy(_tempVec);
        _dummy.scale.setScalar(1.05);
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
      {/* Subtle architectural feeder conduits */}
      {showEnergyFlows &&
        energyCurves.map((item) => (
          <Line
            key={`conduit_${item.nodeId}`}
            points={item.points}
            color="#64748b"
            lineWidth={1.1}
            transparent
            opacity={0.35}
          />
        ))}

      {/* Restrained energy flow markers */}
      {energyCurves.length > 0 && (
        <instancedMesh
          ref={energyPulsesRef}
          args={[null, null, energyCurves.length]}
          frustumCulled={false}
        >
          <sphereGeometry args={[0.12, 8, 8]} />
          <meshBasicMaterial color="#ffffff" />
        </instancedMesh>
      )}

      {/* FL model-update packets */}
      {flCurves.length > 0 && (
        <instancedMesh
          ref={flPulsesRef}
          args={[null, null, flCurves.length]}
          frustumCulled={false}
        >
          <octahedronGeometry args={[0.2, 0]} />
          <meshBasicMaterial color="#2563eb" />
        </instancedMesh>
      )}

      {/* Temporary coordination arcs (only during negotiation event) */}
      {negArcs.map((arc, idx) => (
        <Line
          key={`neg_arc_${idx}`}
          points={arc.points}
          color={arc.color}
          lineWidth={1.5}
          transparent
          opacity={0.62}
        />
      ))}

      {negArcs.length > 0 && (
        <instancedMesh
          ref={negPulsesRef}
          args={[null, null, negArcs.length]}
          frustumCulled={false}
        >
          <sphereGeometry args={[0.15, 8, 8]} />
          <meshBasicMaterial color="#ffffff" />
        </instancedMesh>
      )}
    </group>
  );
}
