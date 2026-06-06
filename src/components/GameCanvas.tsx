/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState, useMemo } from 'react';
import { socket } from '../services/socket';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { PerspectiveCamera, Environment, Text } from '@react-three/drei';
import * as THREE from 'three';
import { motion, AnimatePresence } from 'motion/react';
import { Player, PowerUp, Obstacle } from '../types';
import { 
  Zap, 
  Award, 
  Activity, 
  Wifi, 
  Users, 
  RotateCcw, 
  AlertTriangle, 
  Flame, 
  Sparkle,
  MonitorOff
} from 'lucide-react';

const TRACK_WIDTH = 1200;
const TRACK_HEIGHT = 850;

// Physics coefficients (Redesigned for rapid, floating hovercraft feel)
const ACCELERATION = 0.082;
const MAX_SPEED = 3.6;
const NITRO_SPEED = 5.4;
const NITRO_ACCEL = 0.16;
const FRICTION = 0.98;
const TURN_SPEED = 0.045;

// Tracks Segments Geometry (coordinates forming a closed loop circuit)
const TRACK_RADIUS = 50;
const TRACK_SEGMENTS = [
    { start: {x: 150, y: 500}, end: {x: 450, y: 500}, angle: 0 },
    { start: {x: 450, y: 500}, end: {x: 450, y: 300}, angle: -Math.PI/2 },
    { start: {x: 450, y: 300}, end: {x: 300, y: 300}, angle: Math.PI },
    { start: {x: 300, y: 300}, end: {x: 300, y: 100}, angle: -Math.PI/2 },
    { start: {x: 300, y: 100}, end: {x: 750, y: 100}, angle: 0 },
    { start: {x: 750, y: 100}, end: {x: 750, y: 400}, angle: Math.PI/2 },
    { start: {x: 750, y: 400}, end: {x: 600, y: 400}, angle: Math.PI },
    { start: {x: 600, y: 400}, end: {x: 600, y: 600}, angle: Math.PI/2 },
    { start: {x: 600, y: 600}, end: {x: 950, y: 600}, angle: 0 },
    { start: {x: 950, y: 600}, end: {x: 950, y: 150}, angle: -Math.PI/2 },
    { start: {x: 950, y: 150}, end: {x: 1100, y: 150}, angle: 0 },
    { start: {x: 1100, y: 150}, end: {x: 1100, y: 750}, angle: Math.PI/2 },
    { start: {x: 1100, y: 750}, end: {x: 150, y: 750}, angle: Math.PI },
    { start: {x: 150, y: 750}, end: {x: 150, y: 500}, angle: -Math.PI/2 }
];

// Structural decoration helpers
function getClosestPointOnSegment(p: {x: number, y: number}, v: {x: number, y: number}, w: {x: number, y: number}) {
  const l2 = (v.x - w.x)**2 + (v.y - w.y)**2;
  if (l2 === 0) return v;
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return { x: v.x + t * (w.x - v.x), y: v.y + t * (w.y - v.y) };
}

function distToSegment(p: {x: number, y: number}, v: {x: number, y: number}, w: {x: number, y: number}) {
  const pt = getClosestPointOnSegment(p, v, w);
  return Math.sqrt((pt.x - p.x)**2 + (pt.y - p.y)**2);
}

const isPointOnTrackMath = (x: number, y: number, buffer: number = 0): boolean => {
  const p = {x, y};
  let minDist = Infinity;
  for (const seg of TRACK_SEGMENTS) {
    const d = distToSegment(p, seg.start, seg.end);
    if (d < minDist) minDist = d;
  }
  return minDist <= (TRACK_RADIUS + buffer);
};

// Calculate linear absolute distance traveled along the closed-circuit track
const getPlayerTrackDistance = (x: number, y: number, pLaps: number): number => {
  let minDistance = Infinity;
  let closestSegIdx = 0;
  let projectionDist = 0;

  TRACK_SEGMENTS.forEach((seg, idx) => {
    const pt = getClosestPointOnSegment({ x, y }, seg.start, seg.end);
    const dist = Math.sqrt((pt.x - x)**2 + (pt.y - y)**2);
    if (dist < minDistance) {
      minDistance = dist;
      closestSegIdx = idx;
      
      const segDx = seg.end.x - seg.start.x;
      const segDy = seg.end.y - seg.start.y;
      const segLen = Math.sqrt(segDx * segDx + segDy * segDy);
      if (segLen > 0) {
        const pDx = pt.x - seg.start.x;
        const pDy = pt.y - seg.start.y;
        projectionDist = Math.sqrt(pDx * pDx + pDy * pDy);
      }
    }
  });

  let totalTrackDist = 0;
  for (let i = 0; i < closestSegIdx; i++) {
    const seg = TRACK_SEGMENTS[i];
    const segDx = seg.end.x - seg.start.x;
    const segDy = seg.end.y - seg.start.y;
    totalTrackDist += Math.sqrt(segDx * segDx + segDy * segDy);
  }
  totalTrackDist += projectionDist;

  const fullLapDist = TRACK_SEGMENTS.reduce((sum, seg) => {
    const dx = seg.end.x - seg.start.x;
    const dy = seg.end.y - seg.start.y;
    return sum + Math.sqrt(dx * dx + dy * dy);
  }, 0);

  return pLaps * fullLapDist + totalTrackDist;
};

// Animated 3D holographic windshield speed line filaments that stream around camera view based on velocity
const SpeedLines = ({ playerSpeed }: { playerSpeed: number }) => {
  const count = 45;
  const linesRef = useRef<THREE.Group>(null);

  const particles = useMemo(() => {
    const list = [];
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = 6 + Math.random() * 24; // Outer margins of camera field of view
      const x = Math.cos(angle) * radius;
      const y = (Math.random() - 0.5) * 14;
      const z = -65 + Math.random() * 80;
      const length = 4 + Math.random() * 12;
      list.push({ x, y, z, length, speedFactor: 1.6 + Math.random() * 2.8 });
    }
    return list;
  }, []);

  useFrame((state, delta) => {
    if (linesRef.current) {
      const relSpeed = Math.max(0, playerSpeed / NITRO_SPEED); // scale with top speed to give headroom
      const speedMultiplier = relSpeed * 75 * Math.min(0.1, delta);

      linesRef.current.children.forEach((mesh: any, idx) => {
        const p = particles[idx];
        mesh.position.z += p.speedFactor * speedMultiplier;
        
        // Loop back when passing camera
        if (mesh.position.z > 15) {
          mesh.position.z = -70;
        }

        // Modulate opacity so speed lines are only visible at fast velocities
        if (mesh.material) {
          mesh.material.opacity = Math.max(0, (relSpeed - 0.3) * 0.7);
        }
      });
    }
  });

  return (
    <group ref={linesRef}>
      {particles.map((p, i) => (
        <mesh key={i} position={[p.x, p.y, p.z]}>
          <boxGeometry args={[0.07, 0.07, p.length]} />
          <meshBasicMaterial 
            color={i % 2 === 0 ? "#00f6ff" : "#ff00d0"} 
            transparent 
            opacity={0} 
            blending={THREE.AdditiveBlending} 
          />
        </mesh>
      ))}
    </group>
  );
};

// --- Futuristic 3D Render Models ---

// Floating Synthwave Hovercraft Model (fully stylized energy pod with stabilizer wings & reactor exhaust flux)
const HovercraftModel = ({ color, isLocal, drifting, speed = 0, isStunned = false }: { color: string, isLocal?: boolean, drifting?: boolean, speed?: number, isStunned?: boolean }) => {
  const groupRef = useRef<THREE.Group>(null);
  const coreRef = useRef<THREE.Mesh>(null);

  useFrame((state) => {
    if (groupRef.current) {
      const elapsed = state.clock.getElapsedTime();
      
      // Counter-gravational idle levitating hover bob
      groupRef.current.position.y = isStunned 
        ? Math.sin(elapsed * 18) * 0.15 + 0.5 // shaky glitch fall
        : Math.sin(elapsed * 3.5 + (isLocal ? 0 : 1)) * 0.22 + 1.15; // smooth bob
      
      // Dynamic banking/lean based on velocity steering
      if (!isLocal && Math.abs(speed) > 0.1) {
        groupRef.current.rotation.z = Math.sin(elapsed * 6) * 0.08;
      }
    }
    
    if (coreRef.current) {
      coreRef.current.rotation.y = state.clock.getElapsedTime() * 1.5;
    }
  });

  // Hot dynamic emission flame length based on speeds
  const thrusterScaleY = Math.max(0.4, (speed / MAX_SPEED) * 2.2);

  return (
    <group ref={groupRef}>
      {/* Sleek Chrome Fuselage Shape (diamond wedge capsule) */}
      <mesh position={[0, 0.9, 0]} rotation={[Math.PI / 2, 0, 0]} castShadow receiveShadow>
        <coneGeometry args={[1.6, 4.2, 5]} />
        <meshStandardMaterial 
          color={isStunned ? "#ff3333" : color} 
          metalness={0.9} 
          roughness={0.15} 
          emissive={isStunned ? "#ff0000" : color} 
          emissiveIntensity={isStunned ? 1.0 : 0.1}
        />
      </mesh>

      {/* Holographic Driver Cockpit Canopier Dome */}
      <mesh position={[0, 1.35, 0.4]} castShadow>
        <sphereGeometry args={[0.95, 16, 16, 0, Math.PI * 2, 0, Math.PI / 2]} />
        <meshStandardMaterial color="#0c0420" transparent opacity={0.65} metalness={0.95} roughness={0.05} />
      </mesh>

      {/* Aerodynamic Hyper Stabilizer Outer Wings */}
      <mesh position={[1.4, 0.8, -0.6]} rotation={[0, -0.2, -0.15]} castShadow>
        <boxGeometry args={[1.5, 0.18, 1.6]} />
        <meshStandardMaterial color={color} metalness={0.85} roughness={0.2} />
      </mesh>
      <mesh position={[-1.4, 0.8, -0.6]} rotation={[0, 0.2, 0.15]} castShadow>
        <boxGeometry args={[1.5, 0.18, 1.6]} />
        <meshStandardMaterial color={color} metalness={0.85} roughness={0.2} />
      </mesh>

      {/* Wingtip Beacon lights (energy flashes) */}
      <mesh position={[2.1, 0.55, -1.2]}>
        <sphereGeometry args={[0.18, 8, 8]} />
        <meshBasicMaterial color={isStunned ? "red" : "#00ffff"} />
      </mesh>
      <mesh position={[-2.1, 0.55, -1.2]}>
        <sphereGeometry args={[0.18, 8, 8]} />
        <meshBasicMaterial color={isStunned ? "red" : "#00ffff"} />
      </mesh>

      {/* Rear Quantum Fusion Thrust Port */}
      <mesh position={[0, 0.9, -2.15]} rotation={[Math.PI/2, 0, 0]}>
        <cylinderGeometry args={[0.65, 0.65, 0.3, 16]} />
        <meshStandardMaterial color="#2d2845" metalness={0.9} />
      </mesh>
      <mesh ref={coreRef} position={[0, 0.9, -2.35]}>
        <octahedronGeometry args={[0.4]} />
        <meshBasicMaterial color={isStunned ? "#ff3300" : "#ff0099"} />
      </mesh>

      {/* Animated Ion Plasma Flame Exhaust beam */}
      {!isStunned && (
        <mesh position={[0, 0.9, -2.4 - (thrusterScaleY * 0.8)]} scale={[1, thrusterScaleY, 1]} rotation={[Math.PI/2, 0, 0]}>
          <coneGeometry args={[0.48, 1.6, 12]} />
          <meshBasicMaterial color="#00ffff" transparent opacity={0.65} />
        </mesh>
      )}

      {/* Levitation Counter-Grav Magnetic Rings (Replacing boring rubber wheels!) */}
      <mesh position={[0.9, 0.2, 0.8]} rotation={[Math.PI/2, 0, 0]}>
        <torusGeometry args={[0.48, 0.12, 8, 18]} />
        <meshStandardMaterial color="#1a1236" emissive={color} emissiveIntensity={1.5} />
      </mesh>
      <mesh position={[-0.9, 0.2, 0.8]} rotation={[Math.PI/2, 0, 0]}>
        <torusGeometry args={[0.48, 0.12, 8, 18]} />
        <meshStandardMaterial color="#1a1236" emissive={color} emissiveIntensity={1.5} />
      </mesh>
      <mesh position={[0.9, 0.2, -1.0]} rotation={[Math.PI/2, 0, 0]}>
        <torusGeometry args={[0.48, 0.12, 8, 18]} />
        <meshStandardMaterial color="#1a1236" emissive={color} emissiveIntensity={1.5} />
      </mesh>
      <mesh position={[-0.9, 0.2, -1.0]} rotation={[Math.PI/2, 0, 0]}>
        <torusGeometry args={[0.48, 0.12, 8, 18]} />
        <meshStandardMaterial color="#1a1236" emissive={color} emissiveIntensity={1.5} />
      </mesh>

      {/* Downward counter-gravity energy lifting field beams */}
      <mesh position={[0, 0.05, 0]}>
        <cylinderGeometry args={[1.3, 1.5, 0.25, 12]} />
        <meshBasicMaterial color="#00ffcc" transparent opacity={0.09} />
      </mesh>

      {/* Plasma sparks while drifting */}
      {drifting && (
        <mesh position={[0, 0.45, -1.4]} rotation={[0, 0, Math.PI/4]}>
          <boxGeometry args={[2.8, 0.08, 0.08]} />
          <meshBasicMaterial color="#ff00ff" />
        </mesh>
      )}

      {isLocal && (
        <pointLight position={[0, 3, 1.5]} intensity={14} distance={22} color="#00ffcc" />
      )}
    </group>
  );
};

// Spinning Holographic Quantum Crystal (Stylized environment replacements for trees)
const CyberCrystal = ({ position, scale = 1, color = '#ff00ff' }: { position: [number, number, number], scale?: number, color?: string }) => {
  const crystalRef = useRef<THREE.Mesh>(null);
  useFrame((state) => {
    if (crystalRef.current) {
      crystalRef.current.rotation.y = state.clock.getElapsedTime() * 0.75 + position[0];
      crystalRef.current.position.y = position[1] + Math.sin(state.clock.getElapsedTime() * 2 + position[0]) * 0.6;
    }
  });

  return (
    <mesh ref={crystalRef} position={position} scale={[scale, scale * 1.5, scale]} castShadow>
      <octahedronGeometry args={[1.8, 0]} />
      <meshStandardMaterial color="#0d041a" roughness={0.05} metalness={0.95} emissive={color} emissiveIntensity={1.6} />
    </mesh>
  );
};

// Holographic Monolith Spire (Stylized environment replacements for rocks)
const CyberMonolith = ({ position, scale = 1, color = '#00ffff' }: { position: [number, number, number], scale?: number, color?: string }) => {
  const monolithRef = useRef<THREE.Mesh>(null);
  useFrame((state) => {
    if (monolithRef.current) {
      const elapsed = state.clock.getElapsedTime();
      monolithRef.current.scale.y = scale * (1.0 + Math.sin(elapsed * 1.8 + position[2]) * 0.08);
    }
  });

  return (
    <mesh ref={monolithRef} position={position} scale={[1, scale * 8, 1]} castShadow receiveShadow>
      <boxGeometry args={[1.8, 2.0, 1.8]} />
      <meshStandardMaterial color="#09051c" roughness={0.10} metalness={0.9} emissive={color} emissiveIntensity={1.1} />
    </mesh>
  );
};

// Energy Containment Pods for PowerUps (Spinning Torus core)
const SpinningTorus = ({ color }: { color: string }) => {
  const torusRef = useRef<THREE.Mesh>(null);
  useFrame((state) => {
    if (torusRef.current) {
      torusRef.current.rotation.y = state.clock.getElapsedTime() * 2.8;
      torusRef.current.rotation.x = state.clock.getElapsedTime() * 1.4;
      torusRef.current.position.y = Math.sin(state.clock.getElapsedTime() * 4) * 0.35;
    }
  });

  return (
    <mesh ref={torusRef}>
      <torusGeometry args={[1.9, 0.38, 8, 24]} />
      <meshStandardMaterial color={color} emissive={color} emissiveIntensity={2.5} roughness={0.05} />
    </mesh>
  );
};

const DualBorderRails = () => {
  // Pre-calculate segments rails offsets statically
  const rails = useMemo(() => {
    const list: { key: string, x: number, y: number, length: number, angle: number, color: string }[] = [];
    TRACK_SEGMENTS.forEach((seg, i) => {
      const dx = seg.end.x - seg.start.x;
      const dy = seg.end.y - seg.start.y;
      const length = Math.sqrt(dx * dx + dy * dy);
      const angle = Math.atan2(dy, dx);
      const centerX = (seg.start.x + seg.end.x) / 2;
      const centerY = (seg.start.y + seg.end.y) / 2;

      // Normal offset vectors to segment center on both left & right
      const lx = centerX - Math.sin(angle) * TRACK_RADIUS;
      const ly = centerY + Math.cos(angle) * TRACK_RADIUS;
      list.push({ key: `left-rail-${i}`, x: lx, y: ly, length: length + 3, angle, color: '#00ffff' });

      const rx = centerX + Math.sin(angle) * TRACK_RADIUS;
      const ry = centerY - Math.cos(angle) * TRACK_RADIUS;
      list.push({ key: `right-rail-${i}`, x: rx, y: ry, length: length + 3, angle, color: '#ff00ff' });
    });
    return list;
  }, []);

  return (
    <group rotation={[-Math.PI / 2, 0, 0]} scale={[1, -1, 1]}>
      {rails.map((val) => (
        <mesh key={val.key} position={[val.x, val.y, 0.45]} rotation={[0, 0, val.angle]}>
          <boxGeometry args={[val.length, 1.6, 1.2]} />
          <meshBasicMaterial color={val.color} />
        </mesh>
      ))}
    </group>
  );
};

// Translucent Obsidian Track Floor
const ObsidianTrackFloor = () => {
  const segments = useMemo(() => {
    return TRACK_SEGMENTS.map((seg, i) => {
      const dx = seg.end.x - seg.start.x;
      const dy = seg.end.y - seg.start.y;
      const length = Math.sqrt(dx * dx + dy * dy);
      const angle = Math.atan2(dy, dx);
      const centerX = (seg.start.x + seg.end.x) / 2;
      const centerY = (seg.start.y + seg.end.y) / 2;
      return { length, angle, centerX, centerY, id: i };
    });
  }, []);

  const corners = useMemo(() => {
    return TRACK_SEGMENTS.map((seg) => seg.start);
  }, []);

  return (
    <group rotation={[-Math.PI / 2, 0, 0]} scale={[1, -1, 1]}>
      {/* Semi-transparent dark track sheets with running cyber light vibes */}
      {segments.map((seg) => (
        <mesh key={seg.id} position={[seg.centerX, seg.centerY, 0.1]} rotation={[0, 0, seg.angle]} receiveShadow>
          <planeGeometry args={[seg.length, TRACK_RADIUS * 2]} />
          <meshStandardMaterial color="#0c071d" roughness={0.08} metalness={0.95} transparent opacity={0.86} />
        </mesh>
      ))}

      {/* Segment Junction Connector circles */}
      {corners.map((pos, i) => (
        <mesh key={i} position={[pos.x, pos.y, 0.12]} receiveShadow>
          <circleGeometry args={[TRACK_RADIUS, 24]} />
          <meshStandardMaterial color="#0c071d" roughness={0.08} metalness={0.95} transparent opacity={0.86} />
        </mesh>
      ))}
      
      {/* Radiant start line gates */}
      <mesh position={[625, 750, 0.16]}>
        <planeGeometry args={[8, TRACK_RADIUS * 2]} />
        <meshBasicMaterial color="#ffff00" />
      </mesh>
    </group>
  );
};

// Smooth Interp wrapper for Remote Players (eradicates network sync packet stuttering completely)
const RemoteRacerPod = ({ player }: { player: Player }) => {
  const ref = useRef<THREE.Group>(null);
  
  useFrame(() => {
    if (ref.current) {
      // Lerp position coordinates
      ref.current.position.x = THREE.MathUtils.lerp(ref.current.position.x, player.x, 0.22);
      ref.current.position.z = THREE.MathUtils.lerp(ref.current.position.z, player.y, 0.22);
      
      const targetRotY = -player.angle + Math.PI / 2;
      ref.current.rotation.y = THREE.MathUtils.lerp(ref.current.rotation.y, targetRotY, 0.22);
    }
  });

  const isStunned = (player.hitCooldown || 0) > 0;

  return (
    <group ref={ref} position={[player.x, 0, player.y]}>
      <HovercraftModel color={player.color} drifting={player.drifting} speed={player.speed} isStunned={isStunned} />
      <Text position={[0, 4.6, 0]} fontSize={2.4} color="#f8fafc" anchorX="center" anchorY="middle">
        {player.name}
      </Text>
    </group>
  );
};

// Assembly Game Scene
const GameScene = ({ 
  localPlayerRef, 
  players, 
  myId,
  powerUps,
  obstacles
}: { 
  localPlayerRef: React.MutableRefObject<any>, 
  players: Record<string, Player>, 
  myId: string | null,
  powerUps: PowerUp[],
  obstacles: Obstacle[]
}) => {
  const { camera } = useThree();
  const shipGroupRef = useRef<THREE.Group>(null);
  const speedLinesGroup = useRef<THREE.Group>(null);

  // Distribute spinning space crystal spires and glowing towers off track
  const scenicElements = useMemo(() => {
    const list: { type: 'crystal' | 'monolith', pos: [number, number, number], scale: number, color: string }[] = [];
    const count = 380;
    let seed = 88;
    const rand = () => {
      const x = Math.sin(seed++) * 10000;
      return x - Math.floor(x);
    };

    for (let i = 0; i < count; i++) {
      const x = rand() * 2400 - 800;
      const z = rand() * 2200 - 800;

      if (!isPointOnTrackMath(x, z, 30)) {
        const type = rand() > 0.45 ? 'crystal' : 'monolith';
        const hOffset = type === 'crystal' ? 1.0 + rand() * 3.5 : 0;
        const scale = type === 'crystal' ? 2.0 + rand() * 2.8 : 1.2 + rand() * 2.2;
        const color = rand() > 0.5 ? '#ff0099' : '#00ffff';
        
        list.push({ type, pos: [x, hOffset, z], scale, color });
      }
    }
    return list;
  }, []);

  useFrame((state, delta) => {
    if (localPlayerRef.current && shipGroupRef.current) {
      const p = localPlayerRef.current;
      
      // Update local mesh translation coordinate
      shipGroupRef.current.position.set(p.x, 0, p.y);
      
      // Update bank leaning depending on steer direction
      let bankRot = 0;
      if (p.keys['ArrowLeft'] || p.keys['KeyA']) {
          bankRot = 0.24;
      } else if (p.keys['ArrowRight'] || p.keys['KeyD']) {
          bankRot = -0.24;
      }
      
      // Leaning transition
      shipGroupRef.current.rotation.z = THREE.MathUtils.lerp(shipGroupRef.current.rotation.z, bankRot, 0.15);
      
      const targetAngleY = -p.angle + Math.PI / 2;
      shipGroupRef.current.rotation.y = THREE.MathUtils.lerp(shipGroupRef.current.rotation.y, targetAngleY, 0.2);

      // Smooth camera follower behind the hovercraft
      const distanceVec = 38;
      const heightVec = 18;
      const angle = p.angle;

      const targetCamX = p.x - Math.cos(angle) * distanceVec;
      const targetCamZ = p.y - Math.sin(angle) * distanceVec;

      camera.position.lerp(new THREE.Vector3(targetCamX, heightVec, targetCamZ), 0.1);
      camera.lookAt(p.x, 1, p.y);

      // Align speed lines group with camera
      if (speedLinesGroup.current) {
        speedLinesGroup.current.position.copy(camera.position);
        speedLinesGroup.current.rotation.copy(camera.rotation);
      }
    }
  });

  const me = players[myId || ''];
  const isLocalStunned = me ? (me.hitCooldown || 0) > 0 : false;

  return (
    <>
      <ambientLight intensity={0.4} />
      {/* Purple-dark ambient directional star vector glow */}
      <directionalLight 
        position={[400, 400, 200]} 
        intensity={1.2} 
        color="#c084fc"
      />
      <directionalLight 
        position={[-300, 200, 600]} 
        intensity={0.8} 
        color="#60a5fa"
      />
      <Environment preset="night" />

      {/* Cyber Grid Base helper (infinite vector synthscape) */}
      <gridHelper args={[2600, 130, '#ff00ff', '#1f1642']} position={[600, -0.2, 450]} />

      <ObsidianTrackFloor />
      <DualBorderRails />

      {/* Dynamic Speed Lines synced with Camera */}
      <group ref={speedLinesGroup}>
        <SpeedLines playerSpeed={localPlayerRef.current?.speed || 0} />
      </group>

      {/* Scenic Polyhedron Space Spires */}
      {scenicElements.map((item, idx) => (
        item.type === 'crystal' ? (
          <CyberCrystal key={idx} position={item.pos} scale={item.scale} color={item.color} />
        ) : (
          <CyberMonolith key={idx} position={item.pos} scale={item.scale} color={item.color} />
        )
      ))}

      {/* Hovercraft Local Mesh */}
      <group ref={shipGroupRef}>
        <HovercraftModel 
          color={players[myId || '']?.color || '#00ffcc'} 
          isLocal 
          drifting={localPlayerRef.current?.drifting} 
          speed={localPlayerRef.current?.speed}
          isStunned={isLocalStunned}
        />
      </group>

      {/* Remote players synced seamlessly */}
      {Object.values(players).map(p => {
        if (p.id === myId) return null;
        return <RemoteRacerPod key={p.id} player={p} />;
      })}

      {/* Cybernetic Octahedron Power-Ups */}
      {powerUps.map((pw) => {
        if (!pw.active) return null;
        const color = pw.type === 'booster' ? '#ff0099' : pw.type === 'charge' ? '#00e5ff' : '#ffea00';
        return (
          <group key={pw.id} position={[pw.x, 1.4, pw.y]}>
            <SpinningTorus color={color} />
            <Text position={[0, 4.2, 0]} fontSize={2.4} color={color} anchorX="center" anchorY="middle">
              {pw.type.toUpperCase()}
            </Text>
          </group>
        );
      })}

      {/* Authoritatively Animated Cyber barriers */}
      {obstacles.map((ob) => {
        const color = ob.type === 'plasma' ? '#ef4444' : '#f59e0b';
        return (
          <group key={ob.id} position={[ob.x, 2.0, ob.y]}>
            <mesh>
              <sphereGeometry args={[ob.radius * 0.45, 12, 12]} />
              <meshStandardMaterial 
                color={color} 
                wireframe 
                emissive={color} 
                emissiveIntensity={3.2 * ob.pulse} 
              />
            </mesh>
            <mesh scale={[1.25, 1.25, 1.25]}>
              <octahedronGeometry args={[ob.radius * 0.45, 0]} />
              <meshBasicMaterial color={color} wireframe transparent opacity={0.3} />
            </mesh>
            <pointLight color={color} intensity={5} distance={18} />
          </group>
        );
      })}
    </>
  );
};

// Stylized circular/rectangular radar Minimap that displays connected player positions on the circuit layout
const Minimap = ({ players }: { players: Record<string, Player> }) => {
  const scaleX = (val: number) => {
    return 14 + ((val - 100) / 1050) * 152;
  };
  const scaleY = (val: number) => {
    return 14 + ((val - 50) / 750) * 102;
  };

  // Build sequential connection coordinate segments
  const points = TRACK_SEGMENTS.map(seg => ({ x: scaleX(seg.start.x), y: scaleY(seg.start.y) }));
  points.push({ x: scaleX(TRACK_SEGMENTS[TRACK_SEGMENTS.length - 1].end.x), y: scaleY(TRACK_SEGMENTS[TRACK_SEGMENTS.length - 1].end.y) });

  const pathD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

  return (
    <div className="absolute bottom-5 right-5 z-20 bg-slate-950/90 border border-slate-700/50 p-2.5 rounded-lg shadow-[0_0_30px_rgba(0,255,255,0.1)] backdrop-blur-md w-52 select-none">
      <div className="text-[9px] font-mono text-cyan-400 font-bold uppercase tracking-wider mb-2 flex items-center justify-between">
        <span className="flex items-center gap-1">
          <span className="animate-ping h-1.5 w-1.5 rounded-full bg-cyan-400"></span>
          <span>Tactical Radar</span>
        </span>
        <span className="text-[8px] text-slate-500">ZOOM 1.0X</span>
      </div>
      
      <div className="relative border border-slate-900 w-full h-32 bg-slate-950 rounded overflow-hidden flex items-center justify-center">
        {/* Tech crosshairs */}
        <div className="absolute inset-0 bg-[radial-gradient(#1e1b4b_1px,transparent_1px)] [background-size:12px_12px] opacity-40"></div>
        <div className="absolute top-1/2 left-0 right-0 h-px bg-cyan-500/5"></div>
        <div className="absolute left-1/2 top-0 bottom-0 w-px bg-cyan-500/5"></div>

        <svg width="100%" height="100%" viewBox="0 0 180 130" className="overflow-visible">
          {/* Neon path outline */}
          <path
            d={pathD}
            fill="none"
            stroke="rgba(0, 255, 255, 0.12)"
            strokeWidth="10"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Centerline */}
          <path
            d={pathD}
            fill="none"
            stroke="#0a051d"
            strokeWidth="5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={pathD}
            fill="none"
            stroke="rgba(168, 85, 247, 0.45)"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="4 2"
          />

          {/* Golden Start/Finish line */}
          <line 
            x1={scaleX(625)} 
            y1={scaleY(700)} 
            x2={scaleX(625)} 
            y2={scaleY(800)} 
            stroke="#eab308" 
            strokeWidth="2.5" 
          />

          {/* Render connected player dots */}
          {Object.values(players).map((p) => {
            const mx = scaleX(p.x);
            const my = scaleY(p.y);
            return (
              <g key={p.id}>
                <circle
                  cx={mx}
                  cy={my}
                  r="5.5"
                  fill="none"
                  stroke={p.color}
                  strokeWidth="1"
                  className="animate-ping"
                  style={{ transformOrigin: `${mx}px ${my}px` }}
                />
                <circle
                  cx={mx}
                  cy={my}
                  r="3.2"
                  fill={p.color}
                  stroke="#ffffff"
                  strokeWidth="0.8"
                />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

// Main Export Component
export default function GameCanvas({ initialPlayers }: { initialPlayers?: Record<string, Player> }) {
  const sanitizedInitial = useMemo(() => {
      if (!initialPlayers) return {};
      return Object.entries(initialPlayers).reduce((acc, [id, p]) => {
        acc[id] = { ...p, bestLapTime: p.bestLapTime || Infinity };
        return acc;
      }, {} as Record<string, Player>);
  }, [initialPlayers]);

  const [players, setPlayers] = useState<Record<string, Player>>(sanitizedInitial);
  const [myId, setMyId] = useState<string | null>(socket.id || null);
  
  // Power up and Obstacle Cache loaded from server Authoritatively
  const [powerUps, setPowerUps] = useState<PowerUp[]>([]);
  const [obstacles, setObstacles] = useState<Obstacle[]>([]);
  const [laps, setLaps] = useState(0);
  const [lastLapTime, setLastLapTime] = useState<number | null>(null);
  const [currentLapStart, setCurrentLapStart] = useState<number>(Date.now());
  const [nitro, setNitro] = useState(100);
  const [wrongWay, setWrongWay] = useState(false);
  const [ping, setPing] = useState(14);
  
  // 3, 2, 1, GO! overlay starting countdown states
  const [countdown, setCountdown] = useState<string | number | null>(3);
  
  // Stun penalty and warning flash states
  const [isHitStunned, setIsHitStunned] = useState(false);
  const [hitCounter, setHitCounter] = useState(0);
  const [powerStreakAlert, setPowerStreakAlert] = useState<string | null>(null);

  // End Game Podium screen variables
  const [winner, setWinner] = useState<Player | null>(null);
  const [podiumRankings, setPodiumRankings] = useState<Player[]>([]);
  const [isHost, setIsHost] = useState(false);

  const timerRef = useRef<HTMLDivElement>(null);

  const formatTime = (ms: number) => {
      if (ms === Infinity || !ms) return "--:--";
      const s = Math.floor(ms / 1000);
      const m = Math.floor(s / 60);
      const rs = s % 60;
      const msPart = Math.floor((ms % 1000) / 10);
      return `${m}:${rs.toString().padStart(2, '0')}.${msPart.toString().padStart(2, '0')}`;
  };

  const localPlayer = useRef<{
    x: number;
    y: number;
    angle: number;
    speed: number;
    keys: Record<string, boolean>;
    checkpoint: number; // 0, 1, 2, 3 Sector states
    nitro: number;
    drifting: boolean;
    wrongWayTimer: number | null;
    lapCount: number;
    stunTimeRemaining: number;
    countdownActive: boolean;
  }>({
    x: 650,
    y: 750,
    angle: Math.PI,
    speed: 0,
    keys: {},
    checkpoint: 3, 
    nitro: 100,
    drifting: false,
    wrongWayTimer: null,
    lapCount: 0,
    stunTimeRemaining: 0,
    countdownActive: true
  });

  // Automatically start 3, 2, 1, GO countdown synchronized overlay upon mounting
  useEffect(() => {
    localPlayer.current.countdownActive = true;
    let currentCount = 3;
    setCountdown(3);

    const intervalId = setInterval(() => {
      currentCount -= 1;
      if (currentCount > 0) {
        setCountdown(currentCount);
      } else if (currentCount === 0) {
        setCountdown("GO!");
        localPlayer.current.countdownActive = false;
        // Reset currentLapStart at the moment GO triggers so the timer accurately metrics lap 1 duration in real-time
        setCurrentLapStart(Date.now());
      } else {
        setCountdown(null);
        clearInterval(intervalId);
      }
    }, 1000);

    return () => clearInterval(intervalId);
  }, []);

  // Real-time Standings calculations based on actual segment progression and lap count
  const realTimeStandings = useMemo(() => {
    const list = Object.values(players).map((p) => {
      const dist = getPlayerTrackDistance(p.x, p.y, p.laps || 0);
      return {
        ...p,
        trackDistance: dist,
      };
    });
    // Sort descending by track distance (whoever is furthest along the loop is 1st)
    list.sort((a, b) => b.trackDistance - a.trackDistance);
    return list;
  }, [players]);

  useEffect(() => {
      if (myId && players[myId]) {
          const p = players[myId];
          localPlayer.current.x = p.x;
          localPlayer.current.y = p.y;
          localPlayer.current.angle = p.angle;
      }
  }, [myId]);

  // Spark effects system
  const [exhaustTrails, setExhaustTrails] = useState<{ id: number, x: number, y: number, life: number, type: 'cyan' | 'purple' }[]>([]);
  const trailIdCounter = useRef(0);

  // Latency round-trip heartbeat
  const lastPingEmitRef = useRef<number>(0);
  useEffect(() => {
    const pInterval = setInterval(() => {
      lastPingEmitRef.current = Date.now();
      socket.emit('pingTest');
    }, 4000);

    socket.on('pingResponse', () => {
      setPing(Date.now() - lastPingEmitRef.current);
    });

    // Check if client is Host initial
    if (myId && initialPlayers && initialPlayers[myId]) {
      // In first turn, socket state tells host
    }

    return () => {
      clearInterval(pInterval);
      socket.off('pingResponse');
    };
  }, [myId]);

  useEffect(() => {
    socket.on('connect', () => {
      setMyId(socket.id || null);
    });

    socket.on('playerJoinedRoom', (player: unknown) => {
      const p = player as Player;
      setPlayers((prev) => ({ ...prev, [p.id]: { ...p, bestLapTime: p.bestLapTime || Infinity } }));
    });

    socket.on('playerMoved', (player: unknown) => {
      const p = player as Player;
      setPlayers((prev) => {
        if (p.id === socket.id) return prev; // don't write over prediction
        return { ...prev, [p.id]: { ...p, bestLapTime: p.bestLapTime || Infinity } };
      });
    });

    socket.on('hostMigrated', (newHostId) => {
      if (socket.id === newHostId) {
        setIsHost(true);
      }
    });

    // --- Authoritative high frequency updates loop from game server ---
    socket.on('gameStateUpdate', (gameState: any) => {
      setPowerUps(gameState.powerUps);
      setObstacles(gameState.obstacles);
      
      // Update local values of remote players and sync stats
      setPlayers(prev => {
        const next: Record<string, Player> = { ...prev };
        
        Object.entries(gameState.players).forEach(([id, sPlayer]: [string, any]) => {
          if (!next[id]) {
            next[id] = sPlayer;
          } else {
            // Update stats
            next[id].laps = sPlayer.laps;
            next[id].bestLapTime = sPlayer.bestLapTime || Infinity;
            next[id].isWinner = sPlayer.isWinner;
            next[id].hitCooldown = sPlayer.hitCooldown;

            // Remote players get coordinates directly (smoothly lerped in renders)
            if (id !== socket.id) {
              next[id].x = sPlayer.x;
              next[id].y = sPlayer.y;
              next[id].angle = sPlayer.angle;
              next[id].speed = sPlayer.speed;
              next[id].drifting = sPlayer.drifting;
            } else {
              // Local player sync: update local stun values matching authoritative cooldowns
              localPlayer.current.stunTimeRemaining = sPlayer.hitCooldown;
              setIsHitStunned(sPlayer.hitCooldown > 0);
            }
          }
        });

        return next;
      });
    });

    // Local client feedback: collision events triggered from server checks
    socket.on('powerUpCollectedEvent', (data: { playerId: string, powerUpId: string, type: string }) => {
      if (data.playerId === socket.id) {
        setPowerStreakAlert(data.type.toUpperCase() + " HARNESSED!");
        localPlayer.current.nitro = 100; // instant nitro charge!
        
        setTimeout(() => {
          setPowerStreakAlert(null);
        }, 1200);
      }
    });

    socket.on('obstacleHitEvent', (data: { playerId: string, obstacleId: string }) => {
      if (data.playerId === socket.id) {
        setHitCounter(c => c + 1);
        setIsHitStunned(true);
        // dramatic velocity slow
        localPlayer.current.speed *= -0.3;
        
        setTimeout(() => {
          setIsHitStunned(false);
        }, 1500);
      }
    });

    // Race Finished declare
    socket.on('raceFinished', (data: { winner: Player, players: Record<string, Player> }) => {
      setWinner(data.winner);
      
      // Sorted podium table
      const list = Object.values(data.players).sort((a, b) => {
        if (a.laps !== b.laps) return b.laps - a.laps;
        return (a.bestLapTime || Infinity) - (b.bestLapTime || Infinity);
      });
      setPodiumRankings(list);
    });

    // Check if initial room setup indicates Host
    socket.emit('requestHostStatus');
    socket.on('hostStatusResponse', (isHostFlag: boolean) => {
        setIsHost(isHostFlag);
    });

    socket.on('lapUpdate', (data: { id: string, laps: number, bestLapTime: number }) => {
      setPlayers(prev => {
        if (!prev[data.id]) return prev;
        return {
          ...prev,
          [data.id]: {
            ...prev[data.id],
            laps: data.laps,
            bestLapTime: data.bestLapTime || Infinity
          }
        };
      });
    });

    socket.on('playerDisconnected', (id: string) => {
      setPlayers((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    });

    return () => {
      socket.off('connect');
      socket.off('playerJoinedRoom');
      socket.off('playerMoved');
      socket.off('gameStateUpdate');
      socket.off('powerUpCollectedEvent');
      socket.off('obstacleHitEvent');
      socket.off('raceFinished');
      socket.off('hostStatusResponse');
      socket.off('lapUpdate');
      socket.off('playerDisconnected');
      socket.off('hostMigrated');
    };
  }, []);

  // Request host status again once ID is verified
  useEffect(() => {
    if (myId) {
      socket.emit('requestHostStatus');
    }
  }, [myId]);

  // Input listeners
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      localPlayer.current.keys[e.code] = true;
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      localPlayer.current.keys[e.code] = false;
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  // Physics Loop (High-frequency client simulation & prediction)
  useEffect(() => {
    let animationFrameId: number;

    const updatePhysics = () => {
      const p = localPlayer.current;
      const oldX = p.x;
      const oldY = p.y;
      
      // If countdown is active, freeze controls and speed
      if (p.countdownActive) {
        p.speed = 0;
        p.drifting = false;
      } else if (p.stunTimeRemaining > 0) {
        p.stunTimeRemaining = Math.max(0, p.stunTimeRemaining - 16.7);
        p.speed *= 0.94; // rapid drag slowing
        p.drifting = false;
      } else {
        // Normal acceleration inputs
        if (p.keys['ArrowUp'] || p.keys['KeyW']) {
          p.speed += ACCELERATION;
        } else if (p.keys['ArrowDown'] || p.keys['KeyS']) {
          p.speed -= ACCELERATION;
        } else {
          p.speed *= FRICTION;
        }

        // Space drift
        const isTurning = p.keys['ArrowLeft'] || p.keys['KeyA'] || p.keys['ArrowRight'] || p.keys['KeyD'];
        p.drifting = !!(p.keys['Space'] && isTurning && Math.abs(p.speed) > 1.4);

        // Hyper Booster charge shift (Manual nitro)
        const wantsNitro = p.keys['ShiftLeft'] || p.keys['ShiftRight'];
        if (wantsNitro && p.nitro > 0) {
          p.speed += NITRO_ACCEL;
          p.nitro = Math.max(0, p.nitro - 1.25);
        } else {
          p.nitro = Math.min(100, p.nitro + 0.16);
        }
        setNitro(p.nitro);
      }

      // Max Speed boundaries
      const isNitroActive = (p.keys['ShiftLeft'] || p.keys['ShiftRight']) && p.nitro > 0 && p.stunTimeRemaining <= 0;
      const currentMax = isNitroActive ? NITRO_SPEED : MAX_SPEED;

      if (p.speed > currentMax) {
        p.speed = isNitroActive ? currentMax : Math.max(currentMax, p.speed * 0.97);
      }
      if (p.speed < -MAX_SPEED * 0.4) {
        p.speed = -MAX_SPEED * 0.4;
      }

      // Steer angular calculations
      if (Math.abs(p.speed) > 0.08 && p.stunTimeRemaining <= 0) {
        let steerAngleFactor = TURN_SPEED * (p.speed / MAX_SPEED);
        
        if (p.drifting) {
          steerAngleFactor *= 1.6; // oversteer sharp drift yaw banking
          p.speed *= 0.976; // kinetic drag friction
          
          // Erupt drift spark particles behind the thruster
          if (Math.random() > 0.4) {
            setExhaustTrails(prev => [
                ...prev, 
                {
                    id: trailIdCounter.current++, 
                    x: p.x + (Math.random() - 0.5) * 4, 
                    y: p.y + (Math.random() - 0.5) * 4, 
                    life: 1.0,
                    type: Math.random() > 0.5 ? 'purple' : 'cyan'
                }
            ]);
          }
        } else {
          // Regular propulsion sparks
          if (Math.abs(p.speed) > 1.2 && Math.random() > 0.72) {
            setExhaustTrails(prev => [
                ...prev, 
                {
                    id: trailIdCounter.current++, 
                    x: p.x - Math.cos(p.angle) * 3 + (Math.random() - 0.5) * 1.5, 
                    y: p.y - Math.sin(p.angle) * 3 + (Math.random() - 0.5) * 1.5, 
                    life: 0.8,
                    type: 'cyan'
                }
            ]);
          }
        }

        if (p.keys['ArrowLeft'] || p.keys['KeyA']) {
          p.angle -= steerAngleFactor;
        }
        if (p.keys['ArrowRight'] || p.keys['KeyD']) {
          p.angle += steerAngleFactor;
        }
      }

      // Translate coordinates position vector
      p.x += Math.cos(p.angle) * p.speed;
      p.y += Math.sin(p.angle) * p.speed;

      // Update local spark trailing frames
      setExhaustTrails(prev => prev.map(pt => ({ ...pt, life: pt.life - 0.06 })).filter(pt => pt.life > 0));

      // Retrieve distance to track centerlines for off-road slowdown and wall friction
      let closestPt = { x: p.x, y: p.y };
      let minDistance = Infinity;
      let closestSegAngle = 0;

      TRACK_SEGMENTS.forEach(seg => {
        const pt = getClosestPointOnSegment({ x: p.x, y: p.y }, seg.start, seg.end);
        const dist = Math.sqrt((pt.x - p.x)**2 + (pt.y - p.y)**2);
        if (dist < minDistance) {
          minDistance = dist;
          closestPt = pt;
          closestSegAngle = seg.angle;
        }
      });

      // Off-track magnetic drag slow down
      if (minDistance > TRACK_RADIUS) {
        p.speed *= 0.91; // severe magnetic braking drag
        if (p.speed > 1.2) p.speed = 1.2;
        p.drifting = false;
      }

      // Checkpoint and sector sequence loops
      let currentSector = -1;
      const d0 = distToSegment({x: p.x, y: p.y}, TRACK_SEGMENTS[0].start, TRACK_SEGMENTS[0].end);
      const d1 = distToSegment({x: p.x, y: p.y}, TRACK_SEGMENTS[4].start, TRACK_SEGMENTS[4].end);
      const d2 = distToSegment({x: p.x, y: p.y}, TRACK_SEGMENTS[8].start, TRACK_SEGMENTS[8].end);
      const d3 = distToSegment({x: p.x, y: p.y}, TRACK_SEGMENTS[11].start, TRACK_SEGMENTS[11].end);

      if (d0 < TRACK_RADIUS * 1.5) currentSector = 0;
      else if (d1 < TRACK_RADIUS * 1.5) currentSector = 1;
      else if (d2 < TRACK_RADIUS * 1.5) currentSector = 2;
      else if (d3 < TRACK_RADIUS * 1.5) currentSector = 3;
      
      if (currentSector !== -1) {
          const expectedNextCheck = (p.checkpoint + 1) % 4;
          if (currentSector === expectedNextCheck) {
              p.checkpoint = currentSector;
          }
      }

      // Finish cross logic (matching standard crossing boundaries at line x=625, sector segment 12)
      const onFinishRow = p.y > 700 && p.y < 800;
      if (p.checkpoint === 3 && onFinishRow && oldX >= 625 && p.x < 625) {
          const now = Date.now();
          const duration = now - currentLapStart;
          
          setCurrentLapStart(now);
          p.lapCount = (p.lapCount || 0) + 1;
          setLaps(p.lapCount);
          
          if (p.lapCount > 1) {
              setLastLapTime(duration);
              
              // Optimistically update Leaderboard cache immediately
              setPlayers(prev => {
                  if (!myId || !prev[myId]) return prev;
                  const curBest = prev[myId].bestLapTime;
                  if (!curBest || duration < curBest) {
                      return {
                          ...prev,
                          [myId]: {
                              ...prev[myId],
                              bestLapTime: duration
                          }
                      };
                  }
                  return prev;
              });

              socket.emit('lapFinished', duration);
          }
          p.checkpoint = -1; // await sector 0 again
      }

      // Wrong Way vector check
      let normalizedAngle = p.angle % (Math.PI * 2);
      if (normalizedAngle > Math.PI) normalizedAngle -= Math.PI * 2;
      if (normalizedAngle < -Math.PI) normalizedAngle += Math.PI * 2;
      
      let absAngleDiff = Math.abs(normalizedAngle - closestSegAngle);
      if (absAngleDiff > Math.PI) absAngleDiff = Math.PI * 2 - absAngleDiff;
      
      const facesInverseDirection = absAngleDiff > 2.0 && p.speed > 0.6;
      if (facesInverseDirection) {
        if (p.wrongWayTimer === null) p.wrongWayTimer = Date.now();
        else if (Date.now() - p.wrongWayTimer > 150) setWrongWay(true);
      } else {
        p.wrongWayTimer = null;
        setWrongWay(false);
      }

      // Emit coordinates back to server immediately for other clients
      if (socket.connected) {
        socket.emit('playerMovement', {
          x: p.x,
          y: p.y,
          angle: p.angle,
          speed: p.speed,
          nitro: p.nitro,
          drifting: p.drifting
        });
      }

      // Live update timer overlay element
      if (timerRef.current && !winner) {
          timerRef.current.innerText = formatTime(Date.now() - currentLapStart);
      }

      animationFrameId = requestAnimationFrame(updatePhysics);
    };

    if (!winner) {
      updatePhysics();
    }

    return () => {
      cancelAnimationFrame(animationFrameId);
    };
  }, [currentLapStart, winner]);

  // Handle rematch button (emits to server from Host)
  const handleHostRematch = () => {
    socket.emit('rematch');
  };

  return (
    <div className="relative w-full h-[760px] bg-slate-950 rounded-xl overflow-hidden shadow-[0_0_50px_rgba(255,0,255,0.15)] border-4 border-slate-800">
      
      {/* GLITCH SCREENS / HITS SHIELD VIGNETTE */}
      {isHitStunned && (
        <div className="absolute inset-0 bg-red-950/40 border-[16px] border-red-500/80 pointer-events-none z-30 flex items-center justify-center animate-pulse">
          <div className="text-center bg-black/80 p-6 rounded-lg border border-red-500 shadow-lg px-12">
            <div className="flex justify-center mb-2">
              <AlertTriangle className="text-red-500 animate-bounce h-12 w-12" />
            </div>
            <div className="text-xl font-bold font-mono tracking-widest text-red-500 leading-none">SHIELD IMPACT STUN</div>
            <div className="text-xs font-mono text-slate-400 mt-2">DANGER - NITRO DRAIN ACTIVE</div>
          </div>
        </div>
      )}

      {/* Cyber ambient star particles rendering inside Canvas */}
      <Canvas shadows>
        <color attach="background" args={['#080315']} />
        <PerspectiveCamera makeDefault position={[0, 40, 50]} fov={65} far={1000} />
        <fog attach="fog" args={['#080315', 100, 850]} />
        
        <GameScene 
          localPlayerRef={localPlayer} 
          players={players} 
          myId={myId} 
          powerUps={powerUps}
          obstacles={obstacles}
        />
        
        {/* Colorful dynamic drifting plasma trail sparks */}
        {exhaustTrails.map(pt => (
          <mesh key={pt.id} position={[pt.x, 0.45, pt.y]} rotation={[-Math.PI/2, 0, 0]}>
            <planeGeometry args={[1.5 * pt.life, 1.5 * pt.life]} />
            <meshBasicMaterial 
              color={pt.type === 'purple' ? '#ff00ff' : '#00ffd5'} 
              transparent 
              opacity={0.65 * pt.life} 
            />
          </mesh>
        ))}
      </Canvas>

      {/* --- HUD INTEGRATED SCI-FI COCKPIT COUPLING (Dashboard widgets) --- */}
      
      {/* Top Left Widget: Quantum Realtime Leaderboard */}
      <div className="absolute top-5 left-5 flex flex-col gap-3 pointer-events-none z-20">
          <div className="bg-slate-950/85 backdrop-blur-md border border-fuchsia-500/40 p-4 rounded-lg w-64 shadow-[0_4px_24px_rgba(255,0,255,0.1)]">
              <div className="flex items-center gap-1.5 text-xs text-fuchsia-400 uppercase tracking-widest mb-2.5 font-bold">
                <Award className="h-4 w-4 text-fuchsia-400" />
                <span>REALTIME STANDINGS</span>
              </div>
              <div className="space-y-2">
                  {realTimeStandings.slice(0, 5).map((p, idx) => {
                    const isMe = p.id === socket.id;
                    const isLeader = idx === 0;
                    const gapValue = isLeader ? 'LEADER' : `+${Math.round((realTimeStandings[0].trackDistance - p.trackDistance) / 10)}m`;
                    return (
                      <div key={p.id} className="flex justify-between text-xs font-mono items-center border-b border-slate-900/50 pb-1.5 last:border-0 last:pb-0">
                          <div className="flex items-center gap-1.5 truncate max-w-[145px]">
                            <span className={`w-4 h-4 rounded-sm flex items-center justify-center text-[9px] font-bold ${
                              idx === 0 ? 'bg-yellow-500 text-slate-950' : 
                              idx === 1 ? 'bg-slate-300 text-slate-900' :
                              'bg-slate-800 text-slate-300'
                            }`}>
                              {idx + 1}
                            </span>
                            <span className={`${isMe ? 'text-cyan-300 font-bold' : 'text-slate-100'} truncate`}>
                              {p.name}
                            </span>
                          </div>
                          
                          <div className="flex items-center gap-1">
                            <span className="text-[9px] text-fuchsia-400 bg-fuchsia-950/40 px-1 rounded font-bold">
                              L{p.laps || 0}
                            </span>
                            <span className="text-slate-400 text-[10px] min-w-[52px] text-right">
                              {gapValue}
                            </span>
                          </div>
                      </div>
                    );
                  })}
              </div>
          </div>
      </div>

      {/* Top Center Widget: Diagnostic Core Timers & Lap stats */}
      <div className="absolute top-5 left-1/2 -translate-x-1/2 pointer-events-none z-20">
          <div className="bg-slate-950/80 border border-cyan-500/40 px-6 py-2.5 rounded-lg backdrop-blur-md flex items-center gap-6 shadow-[0_4px_20px_rgba(0,255,200,0.1)]">
              <div className="text-center">
                  <div className="text-[10px] text-cyan-400 tracking-wider font-bold mb-0.5">CURRENT INTERVAL</div>
                  <div ref={timerRef} className="text-2xl font-mono font-bold text-yellow-500 leading-none">
                      {formatTime(Date.now() - currentLapStart)}
                  </div>
              </div>
              <div className="w-px h-8 bg-slate-800"></div>
              <div className="text-center">
                  <div className="text-[10px] text-cyan-400 tracking-wider font-bold mb-0.5">BEST HARNESSED</div>
                  <div className="text-xl font-mono text-slate-300 leading-none">
                      {players[socket.id || '']?.bestLapTime !== Infinity ? formatTime(players[socket.id || '']?.bestLapTime || 0) : '--:--'}
                  </div>
              </div>
              <div className="w-px h-8 bg-slate-800"></div>
               <div className="text-center">
                  <div className="text-[10px] text-cyan-400 tracking-wider font-bold mb-0.5">LAP CORE</div>
                  <div className="text-xl font-mono text-cyan-300 leading-none">
                      {laps}/3
                  </div>
              </div>
          </div>
      </div>

      {/* Top Right Widget: Network Diagnostic telemetry */}
      <div className="absolute top-5 right-5 flex flex-col gap-2 pointer-events-none z-20 font-mono">
        <div className="bg-slate-950/85 backdrop-blur-md border border-slate-700/60 p-3 rounded-lg flex items-center gap-3 text-xs w-44">
          <Activity className="h-4.5 w-4.5 text-cyan-400" />
          <div className="flex-1">
            <div className="text-[9px] text-slate-400">FPS / METRIC</div>
            <div className="text-slate-200 text-[11px] leading-tight font-bold">29.8 HZ SYNC</div>
          </div>
        </div>
        <div className="bg-slate-950/85 backdrop-blur-md border border-slate-700/60 p-3 rounded-lg flex items-center gap-3 text-xs w-44">
          <Wifi className="h-4.5 w-4.5 text-lime-400" />
          <div className="flex-1">
            <div className="text-[9px] text-slate-400">LATENCY TIME</div>
            <div className="text-lime-400 text-[11px] leading-tight font-bold">{ping} MS</div>
          </div>
        </div>
      </div>

      {/* Dynamic Power Collect Flash Notification */}
      {powerStreakAlert && (
        <div className="absolute top-28 left-1/2 -translate-x-1/2 z-20 pointer-events-none animate-bounce">
          <div className="bg-cyan-500 text-slate-950 font-bold px-6 py-2 rounded-full border-2 border-white text-sm tracking-widest flex items-center gap-2 shadow-[0_0_20px_rgba(0,255,255,0.6)] font-sans">
            <Flame className="h-4 w-4 text-slate-950 fill-current animate-pulse" />
            <span>{powerStreakAlert}</span>
          </div>
        </div>
      )}

      {/* Warning Alert: Wrong Way directional sensor */}
      {wrongWay && (
        <div className="absolute inset-x-0 top-36 flex justify-center pointer-events-none z-20">
          <div className="bg-amber-600/90 text-white px-8 py-4 rounded border-4 border-white shadow-[0_0_25px_rgba(245,158,11,0.6)] animate-pulse flex items-center gap-4">
            <AlertTriangle className="h-8 w-8 text-white" />
            <div className="text-3xl font-bold font-sans tracking-widest italic">INVERSE VECTOR WARNING</div>
          </div>
        </div>
      )}

      {/* Onboard controls guide list */}
      <div className="absolute bottom-5 left-5 pointer-events-none opacity-40 hover:opacity-100 transition-opacity duration-300 z-20 font-sans">
        <div className="bg-slate-950/90 p-4 rounded-lg border border-slate-700/60 shadow-lg w-52">
            <h3 className="text-xs font-bold text-cyan-300 tracking-widest uppercase mb-1.5 flex items-center gap-1">
              <span>PILOT CONTROLS</span>
            </h3>
            <ul className="text-[10px] space-y-1 font-mono text-slate-400">
              <li><b className="text-slate-300">W / UP</b> : Core Throttle</li>
              <li><b className="text-slate-300">S / DOWN</b> : Inverse Cruise</li>
              <li><b className="text-slate-300">A / D</b> : Lateral Yaw steer</li>
              <li><b className="text-slate-300">SPACE</b> : Oversteer Yaw Drift</li>
              <li><b className="text-slate-300">SHIFT</b> : Ion Nitro overdrive</li>
            </ul>
        </div>
      </div>

      {/* Bottom Center Widget: Energy pod nitro indicators */}
      <div className="absolute bottom-6 left-1/2 -translate-x-1/2 pointer-events-none z-20 w-80">
          <div className="flex justify-between text-[11px] text-cyan-400 uppercase tracking-widest font-bold mb-1.5 font-mono">
              <span className="flex items-center gap-1">
                <Flame className="h-3.5 w-3.5 text-cyan-400 fill-current animate-pulse" />
                <span>ION NITRO CHARGE</span>
              </span>
              <span>{Math.round(nitro)}%</span>
          </div>
          <div className="w-full h-3.5 bg-slate-950/80 rounded border border-cyan-500/30 backdrop-blur pb-1 flex items-center px-0.5">
              <div 
                className="h-2 rounded transition-all duration-75 bg-gradient-to-r from-fuchsia-600 via-cyan-400 to-cyan-300 shadow-[0_0_15px_rgba(0,255,200,0.7)]"
                style={{ width: `${nitro}%` }}
              />
          </div>
      </div>

      {/* Stylized Tactical Radar Minimap */}
      <Minimap players={players} />

      {/* 3, 2, 1, GO Countdown Overlay with Motion scaling and fade */}
      <AnimatePresence>
        {countdown !== null && (
          <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center z-40 pointer-events-none">
            <motion.div 
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.7 }}
              transition={{ duration: 0.22 }}
              className="text-center"
            >
              <div className="text-[11px] text-cyan-400 uppercase tracking-[0.3em] font-mono mb-2 animate-pulse">INTEGRITY NODE SYNCHRONIZATION</div>
              <motion.div 
                key={countdown}
                initial={{ scale: 0.3, opacity: 0 }}
                animate={{ scale: 1.15, opacity: 1 }}
                transition={{ type: 'spring', stiffness: 220, damping: 15 }}
                className="text-8xl font-black italic tracking-tighter text-transparent bg-clip-text bg-gradient-to-r from-cyan-400 via-fuchsia-500 to-yellow-400 py-3"
              >
                {countdown}
              </motion.div>
              <div className="text-[10px] text-slate-500 font-mono mt-4 uppercase tracking-wider">PREPARING THERMOPLASTIC PROPULSION</div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* REMISS / RACE CHAMPION WINNER PODIUM CHAMPIONSHIP DIALOG */}
      {winner && (
        <div className="absolute inset-0 bg-slate-950/95 backdrop-blur-md flex items-center justify-center z-40 p-4 transition-all animate-fade-in">
          <div className="bg-slate-900 border-2 border-fuchsia-500 p-8 rounded-2xl shadow-[0_0_80px_rgba(255,0,255,0.2)] max-w-lg w-full text-center relative overflow-hidden">
            
            {/* Pulsing neon grid backdrop behind modal */}
            <div className="absolute inset-0 bg-gradient-to-b from-fuchsia-500/10 to-cyan-500/10 opacity-30 pointer-events-none"></div>

            <h2 className="text-5xl font-extrabold italic font-sans tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-fuchsia-500 via-pink-400 to-yellow-400 transform -skew-x-12 mb-2 leading-tight">
              RACE CONCLUDED
            </h2>
            
            <div className="bg-fuchsia-950/30 border border-fuchsia-500/30 p-4 rounded-xl mb-6 inline-block">
              <div className="text-slate-400 font-mono text-xs uppercase tracking-widest">COSMIC CHAMPION</div>
              <div className="text-3xl font-extrabold text-cyan-300 mt-1 flex items-center justify-center gap-2">
                <Sparkle className="text-yellow-400 fill-current animate-spin" />
                <span>{winner.name}</span>
                <Sparkle className="text-yellow-400 fill-current animate-spin" />
              </div>
            </div>

            <div className="mb-6">
              <h3 className="text-sm font-mono text-slate-400 uppercase tracking-widest mb-3 text-left">Championship Board</h3>
              <div className="space-y-2.5">
                {podiumRankings.map((p, idx) => (
                  <div key={p.id} className={`flex items-center justify-between p-2.5 rounded-lg border text-sm font-mono ${p.id === winner.id ? 'bg-fuchsia-900/20 border-fuchsia-500/60' : 'bg-slate-950/60 border-slate-800'}`}>
                    <div className="flex items-center gap-2">
                      <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${idx === 0 ? 'bg-yellow-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}>
                        {idx + 1}
                      </span>
                      <span className={`font-bold ${p.id === socket.id ? 'text-cyan-300' : 'text-slate-100'}`}>
                        {p.name}
                      </span>
                      {p.id === socket.id && <span className="text-[10px] text-slate-400 lowercase">(you)</span>}
                    </div>
                    <div className="text-slate-300 text-xs">
                      Best: {p.bestLapTime !== Infinity ? formatTime(p.bestLapTime) : '--:--'}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Rematch initiation controls */}
            {isHost ? (
              <button
                onClick={handleHostRematch}
                className="w-full bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white font-bold py-3.5 rounded-xl text-lg tracking-widest transition-transform active:scale-95 shadow-[0_0_20px_rgba(6,182,212,0.4)] flex items-center justify-center gap-2 font-sans cursor-pointer"
              >
                <RotateCcw className="h-5 w-5 animate-spin-reverse" />
                <span>INITIATE REMATCH</span>
              </button>
            ) : (
              <div className="text-center text-slate-400 italic bg-slate-950/60 border border-slate-800 p-4 rounded-xl flex items-center justify-center gap-3">
                <div className="animate-pulse h-2.5 w-2.5 rounded-full bg-yellow-400"></div>
                <span className="font-mono text-xs tracking-wider uppercase">WAITING FOR NETWORK COORDINATOR HOST REMATCH...</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
