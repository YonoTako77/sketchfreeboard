import React, {useEffect, useMemo, useRef, useState} from 'react';
import {CameraState, RulerSettings} from '../types/board';
import {Point2D, clamp, screenToWorld, worldToScreen} from '../engine/cameraMath';
import {
  applySymmetryToPoint,
  getActiveSymmetryTransforms,
  normalizeAngleDeg,
  snapAngleRad,
} from '../engine/rulerMath';

export interface StraightLinePreviewState {
  startWorld: Point2D;
  endWorld: Point2D;
  angleDeg: number;
  lengthWorld: number;
  snapped: boolean;
}

interface RulerOverlayProps {
  ruler: RulerSettings;
  camera: CameraState;
  vw: number;
  vh: number;
  isActivelyDrawing: boolean;
  straightPreview: StraightLinePreviewState | null;
  onChangeRuler: (updater: (prev: RulerSettings) => RulerSettings) => void;
}

type HandleDragKind =
  | 'move'
  | 'rotate-pos'
  | 'rotate-neg'
  | 'ellipse-rx'
  | 'ellipse-ry'
  | 'ellipse-rotate';

interface ActiveHandleDrag {
  kind: HandleDragKind;
  pointerId: number;
  startWorld: Point2D;
  initialCenterX: number;
  initialCenterY: number;
  initialAngleRad: number;
  initialRx: number;
  initialRy: number;
}

function chooseTickStepWorld(zoom: number): number {
  const targetWorld = 16 / Math.max(0.08, zoom);
  const candidates = [2, 5, 10, 20, 25, 50, 100, 200, 500, 1000];
  for (const step of candidates) {
    if (step >= targetWorld) return step;
  }
  return 1000;
}

export const RulerOverlay: React.FC<RulerOverlayProps> = ({
  ruler,
  camera,
  vw,
  vh,
  isActivelyDrawing,
  straightPreview,
  onChangeRuler,
}) => {
  const [activeDragKind, setActiveDragKind] = useState<HandleDragKind | null>(
    null
  );
  const dragRef = useRef<ActiveHandleDrag | null>(null);
  const rulerRef = useRef(ruler);
  rulerRef.current = ruler;
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const viewportRef = useRef({vw, vh});
  viewportRef.current = {vw, vh};

  useEffect(() => {
    if (!activeDragKind) return;

    const handlePointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      e.preventDefault();

      const cam = cameraRef.current;
      const vp = viewportRef.current;
      const worldPt = screenToWorld(e.clientX, e.clientY, vp.vw, vp.vh, cam);
      const currentRuler = rulerRef.current;

      if (drag.kind === 'move') {
        const dx = worldPt.x - drag.startWorld.x;
        const dy = worldPt.y - drag.startWorld.y;
        onChangeRuler((prev) => ({
          ...prev,
          centerX: drag.initialCenterX + dx,
          centerY: drag.initialCenterY + dy,
        }));
        return;
      }

      if (
        drag.kind === 'rotate-pos' ||
        drag.kind === 'rotate-neg' ||
        drag.kind === 'ellipse-rotate'
      ) {
        const dx = worldPt.x - drag.initialCenterX;
        const dy = worldPt.y - drag.initialCenterY;
        if (Math.hypot(dx, dy) < 1e-3) return;
        let nextAngle = Math.atan2(dy, dx);
        if (drag.kind === 'rotate-neg') {
          nextAngle += Math.PI;
        } else if (drag.kind === 'ellipse-rotate') {
          nextAngle += Math.PI * 0.5;
        }
        const shouldSnap = currentRuler.angleSnap15 || e.shiftKey;
        if (shouldSnap) {
          nextAngle = snapAngleRad(nextAngle);
        }
        onChangeRuler((prev) => ({
          ...prev,
          angleRad: nextAngle,
        }));
        return;
      }

      if (drag.kind === 'ellipse-rx' || drag.kind === 'ellipse-ry') {
        const dx = worldPt.x - drag.initialCenterX;
        const dy = worldPt.y - drag.initialCenterY;
        const cosA = Math.cos(drag.initialAngleRad);
        const sinA = Math.sin(drag.initialAngleRad);
        const lx = Math.abs(dx * cosA + dy * sinA);
        const ly = Math.abs(-dx * sinA + dy * cosA);
        const lockCircle = currentRuler.ellipseLockCircle || e.shiftKey;

        if (drag.kind === 'ellipse-rx') {
          const nextRx = clamp(lx, 16, 20000);
          onChangeRuler((prev) => ({
            ...prev,
            ellipseRx: nextRx,
            ellipseRy: lockCircle ? nextRx : prev.ellipseRy,
          }));
        } else {
          const nextRy = clamp(ly, 16, 20000);
          onChangeRuler((prev) => ({
            ...prev,
            ellipseRy: nextRy,
            ellipseRx: lockCircle ? nextRy : prev.ellipseRx,
          }));
        }
      }
    };

    const finishDrag = (e: PointerEvent) => {
      if (!dragRef.current || e.pointerId !== dragRef.current.pointerId) return;
      dragRef.current = null;
      setActiveDragKind(null);
    };

    window.addEventListener('pointermove', handlePointerMove, {passive: false});
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [activeDragKind, onChangeRuler]);

  const startHandleDrag = (
    kind: HandleDragKind,
    e: React.PointerEvent<SVGGElement>
  ) => {
    if (ruler.locked || isActivelyDrawing) return;
    e.preventDefault();
    e.stopPropagation();
    const worldPt = screenToWorld(e.clientX, e.clientY, vw, vh, camera);
    dragRef.current = {
      kind,
      pointerId: e.pointerId,
      startWorld: worldPt,
      initialCenterX: ruler.centerX,
      initialCenterY: ruler.centerY,
      initialAngleRad: ruler.angleRad,
      initialRx: ruler.ellipseRx,
      initialRy: ruler.ellipseLockCircle ? ruler.ellipseRx : ruler.ellipseRy,
    };
    setActiveDragKind(kind);
  };

  const symmetryTransforms = useMemo(
    () => getActiveSymmetryTransforms(ruler),
    [ruler]
  );

  if (!ruler.enabled && !straightPreview) return null;

  const zoom = Math.max(0.08, camera.zoom);
  const diagScreen = Math.hypot(vw, vh);
  const spanWorld = (diagScreen / zoom) * 1.45;
  const centerScreen = worldToScreen(
    ruler.centerX,
    ruler.centerY,
    vw,
    vh,
    camera
  );
  const screenAngleRad = ruler.angleRad + camera.rotation;
  const screenAngleDeg = (screenAngleRad * 180) / Math.PI;
  const showHandles = ruler.enabled && !ruler.locked && !isActivelyDrawing;
  const guideOpacity = isActivelyDrawing ? 0.62 : 0.92;

  // Helper to build screen endpoints of a world line passing through a world origin
  const getLineScreenEndpoints = (
    originX: number,
    originY: number,
    angleRad: number
  ) => {
    const ux = Math.cos(angleRad);
    const uy = Math.sin(angleRad);
    const a = worldToScreen(
      originX - ux * spanWorld,
      originY - uy * spanWorld,
      vw,
      vh,
      camera
    );
    const b = worldToScreen(
      originX + ux * spanWorld,
      originY + uy * spanWorld,
      vw,
      vh,
      camera
    );
    return {a, b};
  };

  // Handle screen coordinates along main ruler axis (120 screen px from center)
  const handleDistWorld = 120 / zoom;
  const cosA = Math.cos(ruler.angleRad);
  const sinA = Math.sin(ruler.angleRad);
  const rotHandlePos = worldToScreen(
    ruler.centerX + cosA * handleDistWorld,
    ruler.centerY + sinA * handleDistWorld,
    vw,
    vh,
    camera
  );
  const rotHandleNeg = worldToScreen(
    ruler.centerX - cosA * handleDistWorld,
    ruler.centerY - sinA * handleDistWorld,
    vw,
    vh,
    camera
  );

  // Straight ruler tick marks in screen space (only when ruler.type === 'line')
  const lineTicks: Array<{x1: number; y1: number; x2: number; y2: number; major: boolean}> = [];
  if (ruler.enabled && ruler.type === 'line') {
    const stepWorld = chooseTickStepWorld(zoom);
    const nx = -sinA;
    const ny = cosA;
    const minorLenWorld = 7 / zoom;
    const majorLenWorld = 13 / zoom;
    // Project viewport center onto ruler line so ticks always cover the visible region even when ruler center is off-screen
    const camDx = camera.x - ruler.centerX;
    const camDy = camera.y - ruler.centerY;
    const camProj = camDx * cosA + camDy * sinA;
    const halfVisible = (diagScreen / zoom) * 0.65;
    const startIndex = Math.floor((camProj - halfVisible) / stepWorld);
    const endIndex = Math.ceil((camProj + halfVisible) / stepWorld);
    const maxTicks = 160;
    const stride = Math.max(1, Math.ceil((endIndex - startIndex) / maxTicks));
    for (let idx = startIndex; idx <= endIndex; idx += stride) {
      const dist = idx * stepWorld;
      const major = idx % 5 === 0;
      const len = major ? majorLenWorld : minorLenWorld;
      const bx = ruler.centerX + cosA * dist;
      const by = ruler.centerY + sinA * dist;
      const p1 = worldToScreen(bx, by, vw, vh, camera);
      const p2 = worldToScreen(bx + nx * len, by + ny * len, vw, vh, camera);
      lineTicks.push({x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, major});
    }
  }

  // Ellipse metrics & handle positions
  const effRx = ruler.ellipseRx;
  const effRy = ruler.ellipseLockCircle ? ruler.ellipseRx : ruler.ellipseRy;
  const screenRx = effRx * zoom;
  const screenRy = effRy * zoom;
  const ellipseRxHandle = worldToScreen(
    ruler.centerX + cosA * effRx,
    ruler.centerY + sinA * effRx,
    vw,
    vh,
    camera
  );
  const ellipseRyHandle = worldToScreen(
    ruler.centerX - sinA * effRy,
    ruler.centerY + cosA * effRy,
    vw,
    vh,
    camera
  );
  const ellipseRotHandle = worldToScreen(
    ruler.centerX + sinA * (effRy + 32 / zoom),
    ruler.centerY - cosA * (effRy + 32 / zoom),
    vw,
    vh,
    camera
  );

  // Live readout text during handle drag
  let dragReadout: {x: number; y: number; text: string} | null = null;
  if (activeDragKind) {
    const angleText = `${normalizeAngleDeg(ruler.angleRad).toFixed(1)}°`;
    if (activeDragKind === 'move') {
      dragReadout = {
        x: centerScreen.x,
        y: centerScreen.y - 30,
        text: `${Math.round(ruler.centerX)}, ${Math.round(ruler.centerY)}`,
      };
    } else if (
      activeDragKind === 'rotate-pos' ||
      activeDragKind === 'rotate-neg' ||
      activeDragKind === 'ellipse-rotate'
    ) {
      const anchor =
        activeDragKind === 'rotate-pos'
          ? rotHandlePos
          : activeDragKind === 'rotate-neg'
            ? rotHandleNeg
            : ellipseRotHandle;
      dragReadout = {
        x: anchor.x,
        y: anchor.y - 26,
        text: angleText,
      };
    } else if (
      activeDragKind === 'ellipse-rx' ||
      activeDragKind === 'ellipse-ry'
    ) {
      const anchor =
        activeDragKind === 'ellipse-rx' ? ellipseRxHandle : ellipseRyHandle;
      dragReadout = {
        x: anchor.x,
        y: anchor.y - 26,
        text: `${Math.round(effRx)} × ${Math.round(effRy)} px`,
      };
    }
  }

  // Straight-line rubber-band preview projection
  const previewStartScreen = straightPreview
    ? worldToScreen(
        straightPreview.startWorld.x,
        straightPreview.startWorld.y,
        vw,
        vh,
        camera
      )
    : null;
  const previewEndScreen = straightPreview
    ? worldToScreen(
        straightPreview.endWorld.x,
        straightPreview.endWorld.y,
        vw,
        vh,
        camera
      )
    : null;
  const mirroredPreviewLines =
    straightPreview && symmetryTransforms.length > 0
      ? symmetryTransforms.map((tr) => {
          const ms = applySymmetryToPoint(straightPreview.startWorld, tr);
          const me = applySymmetryToPoint(straightPreview.endWorld, tr);
          return {
            a: worldToScreen(ms.x, ms.y, vw, vh, camera),
            b: worldToScreen(me.x, me.y, vw, vh, camera),
          };
        })
      : [];

  return (
    <div
      className="fixed inset-0 z-20 pointer-events-none select-none overflow-hidden"
      aria-hidden="true"
    >
      <svg
        width={vw}
        height={vh}
        viewBox={`0 0 ${vw} ${vh}`}
        className="w-full h-full block"
      >
        {/* 1. STRAIGHT RULER */}
        {ruler.enabled && ruler.type === 'line' && (() => {
          const {a, b} = getLineScreenEndpoints(
            ruler.centerX,
            ruler.centerY,
            ruler.angleRad
          );
          const nx = -sinA;
          const ny = cosA;
          const bodyWidthWorld = 26 / zoom;
          const a2 = worldToScreen(
            ruler.centerX - cosA * spanWorld + nx * bodyWidthWorld,
            ruler.centerY - sinA * spanWorld + ny * bodyWidthWorld,
            vw,
            vh,
            camera
          );
          const b2 = worldToScreen(
            ruler.centerX + cosA * spanWorld + nx * bodyWidthWorld,
            ruler.centerY + sinA * spanWorld + ny * bodyWidthWorld,
            vw,
            vh,
            camera
          );
          return (
            <g opacity={guideOpacity}>
              {/* Translucent ruler body strip */}
              <polygon
                points={`${a.x},${a.y} ${b.x},${b.y} ${b2.x},${b2.y} ${a2.x},${a2.y}`}
                fill="rgba(24, 24, 27, 0.06)"
              />
              {/* Bottom edge hairline */}
              <line
                x1={a2.x}
                y1={a2.y}
                x2={b2.x}
                y2={b2.y}
                stroke="rgba(24, 24, 27, 0.18)"
                strokeWidth={1}
              />
              {/* World-scale ticks */}
              {lineTicks.map((t, idx) => (
                <line
                  key={idx}
                  x1={t.x1}
                  y1={t.y1}
                  x2={t.x2}
                  y2={t.y2}
                  stroke={
                    t.major
                      ? 'rgba(37, 99, 235, 0.62)'
                      : 'rgba(24, 24, 27, 0.28)'
                  }
                  strokeWidth={t.major ? 1.25 : 1}
                />
              ))}
              {/* Primary crisp guide edge (white halo + blue core) */}
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="rgba(255,255,255,0.88)"
                strokeWidth={3.2}
              />
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="#2563EB"
                strokeWidth={1.5}
              />
            </g>
          );
        })()}

        {/* 2. PARALLEL LINES RULER */}
        {ruler.enabled && ruler.type === 'parallel' && (() => {
          const {a, b} = getLineScreenEndpoints(
            ruler.centerX,
            ruler.centerY,
            ruler.angleRad
          );
          const nx = -sinA;
          const ny = cosA;
          const spacingWorld = 64 / zoom;
          const offsets = [-2, -1, 1, 2];
          return (
            <g opacity={guideOpacity}>
              {offsets.map((mult) => {
                const line = getLineScreenEndpoints(
                  ruler.centerX + nx * spacingWorld * mult,
                  ruler.centerY + ny * spacingWorld * mult,
                  ruler.angleRad
                );
                return (
                  <g key={mult}>
                    <line
                      x1={line.a.x}
                      y1={line.a.y}
                      x2={line.b.x}
                      y2={line.b.y}
                      stroke="rgba(255,255,255,0.65)"
                      strokeWidth={2.2}
                      strokeDasharray="6 6"
                    />
                    <line
                      x1={line.a.x}
                      y1={line.a.y}
                      x2={line.b.x}
                      y2={line.b.y}
                      stroke="rgba(37, 99, 235, 0.45)"
                      strokeWidth={1.1}
                      strokeDasharray="6 6"
                    />
                  </g>
                );
              })}
              {/* Primary reference axis */}
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="rgba(255,255,255,0.88)"
                strokeWidth={3.2}
              />
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="#2563EB"
                strokeWidth={1.5}
              />
            </g>
          );
        })()}

        {/* 3. ELLIPSE / CIRCLE RULER */}
        {ruler.enabled && ruler.type === 'ellipse' && (
          <g opacity={guideOpacity}>
            {/* Subtle axis crosshairs */}
            <line
              x1={ellipseRxHandle.x}
              y1={ellipseRxHandle.y}
              x2={centerScreen.x * 2 - ellipseRxHandle.x}
              y2={centerScreen.y * 2 - ellipseRxHandle.y}
              stroke="rgba(37, 99, 235, 0.25)"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
            <line
              x1={ellipseRyHandle.x}
              y1={ellipseRyHandle.y}
              x2={centerScreen.x * 2 - ellipseRyHandle.x}
              y2={centerScreen.y * 2 - ellipseRyHandle.y}
              stroke="rgba(37, 99, 235, 0.25)"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
            {/* Optional concentric reference rings when concentric mode is active */}
            {ruler.ellipseConcentric &&
              [0.5, 1.5].map((scale) => (
                <ellipse
                  key={scale}
                  cx={centerScreen.x}
                  cy={centerScreen.y}
                  rx={screenRx * scale}
                  ry={screenRy * scale}
                  transform={`rotate(${screenAngleDeg} ${centerScreen.x} ${centerScreen.y})`}
                  fill="none"
                  stroke="rgba(37, 99, 235, 0.3)"
                  strokeWidth={1}
                  strokeDasharray="5 5"
                />
              ))}
            {/* Primary ellipse perimeter (white halo + blue stroke) */}
            <ellipse
              cx={centerScreen.x}
              cy={centerScreen.y}
              rx={screenRx}
              ry={screenRy}
              transform={`rotate(${screenAngleDeg} ${centerScreen.x} ${centerScreen.y})`}
              fill="none"
              stroke="rgba(255,255,255,0.88)"
              strokeWidth={3.2}
            />
            <ellipse
              cx={centerScreen.x}
              cy={centerScreen.y}
              rx={screenRx}
              ry={screenRy}
              transform={`rotate(${screenAngleDeg} ${centerScreen.x} ${centerScreen.y})`}
              fill="none"
              stroke="#2563EB"
              strokeWidth={1.5}
            />
            {/* Stem to rotation handle */}
            {showHandles && (
              <line
                x1={centerScreen.x + (ellipseRotHandle.x - centerScreen.x) * (screenRy / Math.max(1, screenRy + 32))}
                y1={centerScreen.y + (ellipseRotHandle.y - centerScreen.y) * (screenRy / Math.max(1, screenRy + 32))}
                x2={ellipseRotHandle.x}
                y2={ellipseRotHandle.y}
                stroke="rgba(37, 99, 235, 0.55)"
                strokeWidth={1.2}
              />
            )}
          </g>
        )}

        {/* 4. SYMMETRY RULER */}
        {ruler.enabled && ruler.type === 'symmetry' && (() => {
          const lines: Array<{
            x1: number;
            y1: number;
            x2: number;
            y2: number;
            primary: boolean;
          }> = [];
          if (ruler.symmetryCount === 2) {
            const {a, b} = getLineScreenEndpoints(
              ruler.centerX,
              ruler.centerY,
              ruler.angleRad
            );
            lines.push({x1: a.x, y1: a.y, x2: b.x, y2: b.y, primary: true});
          } else if (ruler.symmetryMirror) {
            for (let k = 0; k < ruler.symmetryCount; k++) {
              const ang = ruler.angleRad + (k * Math.PI) / ruler.symmetryCount;
              const {a, b} = getLineScreenEndpoints(
                ruler.centerX,
                ruler.centerY,
                ang
              );
              lines.push({
                x1: a.x,
                y1: a.y,
                x2: b.x,
                y2: b.y,
                primary: k === 0,
              });
            }
          } else {
            for (let k = 0; k < ruler.symmetryCount; k++) {
              const ang =
                ruler.angleRad + (k * Math.PI * 2) / ruler.symmetryCount;
              const end = worldToScreen(
                ruler.centerX + Math.cos(ang) * spanWorld,
                ruler.centerY + Math.sin(ang) * spanWorld,
                vw,
                vh,
                camera
              );
              lines.push({
                x1: centerScreen.x,
                y1: centerScreen.y,
                x2: end.x,
                y2: end.y,
                primary: k === 0,
              });
            }
          }
          return (
            <g opacity={guideOpacity}>
              {lines.map((l, idx) => (
                <g key={idx}>
                  <line
                    x1={l.x1}
                    y1={l.y1}
                    x2={l.x2}
                    y2={l.y2}
                    stroke="rgba(255,255,255,0.85)"
                    strokeWidth={l.primary ? 3 : 2.2}
                    strokeDasharray={l.primary ? '8 5' : '5 6'}
                  />
                  <line
                    x1={l.x1}
                    y1={l.y1}
                    x2={l.x2}
                    y2={l.y2}
                    stroke={l.primary ? '#2563EB' : 'rgba(37, 99, 235, 0.55)'}
                    strokeWidth={l.primary ? 1.5 : 1.15}
                    strokeDasharray={l.primary ? '8 5' : '5 6'}
                  />
                </g>
              ))}
              {/* Center pivot dot */}
              <circle
                cx={centerScreen.x}
                cy={centerScreen.y}
                r={4}
                fill="#FFFFFF"
                stroke="#2563EB"
                strokeWidth={1.5}
              />
            </g>
          );
        })()}

        {/* INTERACTIVE HANDLES (only visible & clickable when unlocked and not actively drawing) */}
        {showHandles && (
          <g>
            {/* Center Move Handle (all 4 ruler types) */}
            <g
              className="pointer-events-auto cursor-move"
              onPointerDown={(e) => startHandleDrag('move', e)}
            >
              <circle
                cx={centerScreen.x}
                cy={centerScreen.y}
                r={22}
                fill="transparent"
              />
              <circle
                cx={centerScreen.x}
                cy={centerScreen.y}
                r={8}
                fill="#FFFFFF"
                stroke={activeDragKind === 'move' ? '#2563EB' : '#18181B'}
                strokeWidth={2}
              />
              <circle
                cx={centerScreen.x}
                cy={centerScreen.y}
                r={2.4}
                fill={activeDragKind === 'move' ? '#2563EB' : '#18181B'}
              />
            </g>

            {/* Line / Parallel / Symmetry Rotation Handles */}
            {(ruler.type === 'line' ||
              ruler.type === 'parallel' ||
              ruler.type === 'symmetry') && (
              <>
                <g
                  className="pointer-events-auto cursor-grab active:cursor-grabbing"
                  onPointerDown={(e) => startHandleDrag('rotate-pos', e)}
                >
                  <circle
                    cx={rotHandlePos.x}
                    cy={rotHandlePos.y}
                    r={22}
                    fill="transparent"
                  />
                  <circle
                    cx={rotHandlePos.x}
                    cy={rotHandlePos.y}
                    r={6.5}
                    fill="#FFFFFF"
                    stroke={
                      activeDragKind === 'rotate-pos' ? '#2563EB' : '#2563EB'
                    }
                    strokeWidth={2}
                  />
                </g>
                {ruler.type !== 'symmetry' && (
                  <g
                    className="pointer-events-auto cursor-grab active:cursor-grabbing"
                    onPointerDown={(e) => startHandleDrag('rotate-neg', e)}
                  >
                    <circle
                      cx={rotHandleNeg.x}
                      cy={rotHandleNeg.y}
                      r={22}
                      fill="transparent"
                    />
                    <circle
                      cx={rotHandleNeg.x}
                      cy={rotHandleNeg.y}
                      r={6.5}
                      fill="#FFFFFF"
                      stroke="#2563EB"
                      strokeWidth={2}
                    />
                  </g>
                )}
              </>
            )}

            {/* Ellipse Axis & Rotation Handles */}
            {ruler.type === 'ellipse' && (
              <>
                {/* Major-axis RX handle */}
                <g
                  className="pointer-events-auto cursor-ew-resize"
                  onPointerDown={(e) => startHandleDrag('ellipse-rx', e)}
                >
                  <circle
                    cx={ellipseRxHandle.x}
                    cy={ellipseRxHandle.y}
                    r={22}
                    fill="transparent"
                  />
                  <rect
                    x={ellipseRxHandle.x - 5.5}
                    y={ellipseRxHandle.y - 5.5}
                    width={11}
                    height={11}
                    rx={2.5}
                    fill="#FFFFFF"
                    stroke={
                      activeDragKind === 'ellipse-rx' ? '#2563EB' : '#18181B'
                    }
                    strokeWidth={2}
                  />
                </g>
                {/* Minor-axis RY handle */}
                <g
                  className="pointer-events-auto cursor-ns-resize"
                  onPointerDown={(e) => startHandleDrag('ellipse-ry', e)}
                >
                  <circle
                    cx={ellipseRyHandle.x}
                    cy={ellipseRyHandle.y}
                    r={22}
                    fill="transparent"
                  />
                  <rect
                    x={ellipseRyHandle.x - 5.5}
                    y={ellipseRyHandle.y - 5.5}
                    width={11}
                    height={11}
                    rx={2.5}
                    fill="#FFFFFF"
                    stroke={
                      activeDragKind === 'ellipse-ry' ? '#2563EB' : '#18181B'
                    }
                    strokeWidth={2}
                  />
                </g>
                {/* Ellipse rotation handle */}
                <g
                  className="pointer-events-auto cursor-grab active:cursor-grabbing"
                  onPointerDown={(e) => startHandleDrag('ellipse-rotate', e)}
                >
                  <circle
                    cx={ellipseRotHandle.x}
                    cy={ellipseRotHandle.y}
                    r={22}
                    fill="transparent"
                  />
                  <circle
                    cx={ellipseRotHandle.x}
                    cy={ellipseRotHandle.y}
                    r={6.5}
                    fill="#FFFFFF"
                    stroke="#2563EB"
                    strokeWidth={2}
                  />
                </g>
              </>
            )}
          </g>
        )}

        {/* STRAIGHT-LINE RUBBER-BAND PREVIEW */}
        {straightPreview && previewStartScreen && previewEndScreen && (
          <g>
            {/* Mirrored previews when Symmetry Ruler is also active */}
            {mirroredPreviewLines.map((ml, idx) => (
              <g key={idx}>
                <line
                  x1={ml.a.x}
                  y1={ml.a.y}
                  x2={ml.b.x}
                  y2={ml.b.y}
                  stroke="rgba(255,255,255,0.75)"
                  strokeWidth={3}
                />
                <line
                  x1={ml.a.x}
                  y1={ml.a.y}
                  x2={ml.b.x}
                  y2={ml.b.y}
                  stroke="rgba(37, 99, 235, 0.58)"
                  strokeWidth={1.5}
                  strokeDasharray="6 4"
                />
              </g>
            ))}

            {/* Primary straight-line preview */}
            <line
              x1={previewStartScreen.x}
              y1={previewStartScreen.y}
              x2={previewEndScreen.x}
              y2={previewEndScreen.y}
              stroke="rgba(255,255,255,0.92)"
              strokeWidth={3.5}
            />
            <line
              x1={previewStartScreen.x}
              y1={previewStartScreen.y}
              x2={previewEndScreen.x}
              y2={previewEndScreen.y}
              stroke="#2563EB"
              strokeWidth={1.75}
            />
            <circle
              cx={previewStartScreen.x}
              cy={previewStartScreen.y}
              r={4}
              fill="#FFFFFF"
              stroke="#2563EB"
              strokeWidth={2}
            />
            <circle
              cx={previewEndScreen.x}
              cy={previewEndScreen.y}
              r={4}
              fill="#2563EB"
              stroke="#FFFFFF"
              strokeWidth={1.5}
            />
          </g>
        )}
      </svg>

      {/* Live Numeric Readout for Handle Drag */}
      {dragReadout && (
        <div
          style={{
            left: clamp(dragReadout.x, 72, Math.max(72, vw - 72)),
            top: clamp(dragReadout.y, 28, Math.max(28, vh - 28)),
          }}
          className="fixed -translate-x-1/2 -translate-y-1/2 px-2 py-1 rounded-md bg-zinc-900/90 text-white text-[11px] font-mono tabular-nums whitespace-nowrap shadow-sm"
        >
          {dragReadout.text}
        </div>
      )}

      {/* Live Numeric Readout for Straight-Line Preview */}
      {straightPreview && previewEndScreen && (
        <div
          style={{
            left: clamp(previewEndScreen.x + 16, 16, Math.max(16, vw - 150)),
            top: clamp(previewEndScreen.y - 32, 16, Math.max(16, vh - 40)),
          }}
          className="fixed px-2.5 py-1 rounded-md bg-zinc-900/90 text-white text-[11px] font-mono tabular-nums whitespace-nowrap shadow-sm flex items-center gap-1.5"
        >
          <span>{Math.round(straightPreview.lengthWorld)}px</span>
          <span className="text-zinc-500">·</span>
          <span
            className={
              straightPreview.snapped ? 'text-blue-300 font-semibold' : ''
            }
          >
            {straightPreview.angleDeg.toFixed(1)}°
          </span>
        </div>
      )}
    </div>
  );
};
