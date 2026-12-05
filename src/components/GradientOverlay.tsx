import React, {useRef} from 'react';
import {ArrowLeftRight, Check, X} from 'lucide-react';
import {CameraState, DockPosition} from '../types/board';
import {
  GradientShape,
  GradientStop,
  sortGradientStops,
} from '../types/gradient';
import {Point2D, screenToWorld, worldToScreen} from '../engine/cameraMath';

export interface ActiveGradientDraft {
  layerId: string;
  startWorld: Point2D;
  endWorld: Point2D;
  shape: GradientShape;
  stops: GradientStop[];
  resolvedScope: 'selection' | 'area' | 'region';
  isDraggingInitial: boolean;
}

interface GradientOverlayProps {
  vw: number;
  vh: number;
  camera: CameraState;
  dockPosition: DockPosition;
  draft: ActiveGradientDraft;
  angleSnap15: boolean;
  onChangeEndpoints: (startWorld: Point2D, endWorld: Point2D) => void;
  onReverse: () => void;
  onCommit: () => void;
  onCancel: () => void;
}

type DragHandleKind = 'start' | 'end' | 'move';

function snapEndpointAngle15(origin: Point2D, target: Point2D): Point2D {
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-4) return target;
  const step = Math.PI / 12; // 15 degrees
  const snapped = Math.round(Math.atan2(dy, dx) / step) * step;
  return {
    x: origin.x + Math.cos(snapped) * dist,
    y: origin.y + Math.sin(snapped) * dist,
  };
}

const SHAPE_LABELS: Record<GradientShape, string> = {
  linear: '線形',
  radial: '放射状',
  conic: '角度',
};

const SCOPE_LABELS: Record<'selection' | 'area' | 'region', string> = {
  selection: '選択範囲',
  area: '全体',
  region: '閉領域',
};

export const GradientOverlay: React.FC<GradientOverlayProps> = ({
  vw,
  vh,
  camera,
  dockPosition,
  draft,
  angleSnap15,
  onChangeEndpoints,
  onReverse,
  onCommit,
  onCancel,
}) => {
  const dragRef = useRef<{
    kind: DragHandleKind;
    pointerId: number;
    anchorWorld: Point2D;
    initialStart: Point2D;
    initialEnd: Point2D;
  } | null>(null);

  const startScreen = worldToScreen(
    draft.startWorld.x,
    draft.startWorld.y,
    vw,
    vh,
    camera
  );
  const endScreen = worldToScreen(
    draft.endWorld.x,
    draft.endWorld.y,
    vw,
    vh,
    camera
  );

  const midScreen: Point2D = {
    x: (startScreen.x + endScreen.x) * 0.5,
    y: (startScreen.y + endScreen.y) * 0.5,
  };

  const dxScreen = endScreen.x - startScreen.x;
  const dyScreen = endScreen.y - startScreen.y;
  const distScreen = Math.hypot(dxScreen, dyScreen);

  const dxWorld = draft.endWorld.x - draft.startWorld.x;
  const dyWorld = draft.endWorld.y - draft.startWorld.y;
  const angleDeg = Math.round(
    ((Math.atan2(dyWorld, dxWorld) * 180) / Math.PI + 360) % 360
  );

  const sortedStops = sortGradientStops(draft.stops);
  const startColor = sortedStops[0]?.color ?? '#18181B';
  const endColor = sortedStops[sortedStops.length - 1]?.color ?? '#FFFFFF';

  const handlePointerDown = (
    kind: DragHandleKind,
    e: React.PointerEvent<SVGElement>
  ) => {
    if (draft.isDraggingInitial) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic capture failures
    }
    const worldPt = screenToWorld(e.clientX, e.clientY, vw, vh, camera);
    dragRef.current = {
      kind,
      pointerId: e.pointerId,
      anchorWorld: worldPt,
      initialStart: {...draft.startWorld},
      initialEnd: {...draft.endWorld},
    };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const worldPt = screenToWorld(e.clientX, e.clientY, vw, vh, camera);
    const shouldSnap = angleSnap15 || e.shiftKey;

    if (drag.kind === 'start') {
      const nextStart = shouldSnap
        ? snapEndpointAngle15(drag.initialEnd, worldPt)
        : worldPt;
      onChangeEndpoints(nextStart, drag.initialEnd);
    } else if (drag.kind === 'end') {
      const nextEnd = shouldSnap
        ? snapEndpointAngle15(drag.initialStart, worldPt)
        : worldPt;
      onChangeEndpoints(drag.initialStart, nextEnd);
    } else {
      const deltaX = worldPt.x - drag.anchorWorld.x;
      const deltaY = worldPt.y - drag.anchorWorld.y;
      onChangeEndpoints(
        {
          x: drag.initialStart.x + deltaX,
          y: drag.initialStart.y + deltaY,
        },
        {
          x: drag.initialEnd.x + deltaX,
          y: drag.initialEnd.y + deltaY,
        }
      );
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<SVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore release errors
    }
  };

  // Perpendicular tick marks for linear gradient endpoints
  let perpX = 0;
  let perpY = 0;
  if (distScreen > 1) {
    perpX = (-dyScreen / distScreen) * 11;
    perpY = (dxScreen / distScreen) * 11;
  }

  // Conic 75-degree arc preview path
  let conicArcPath = '';
  if (draft.shape === 'conic' && distScreen > 12) {
    const r = Math.min(distScreen, 52);
    const a0 = Math.atan2(dyScreen, dxScreen);
    const a1 = a0 + (Math.PI * 5) / 12; // 75 deg sweep
    const x0 = startScreen.x + Math.cos(a0) * r;
    const y0 = startScreen.y + Math.sin(a0) * r;
    const x1 = startScreen.x + Math.cos(a1) * r;
    const y1 = startScreen.y + Math.sin(a1) * r;
    conicArcPath = `M ${x0} ${y0} A ${r} ${r} 0 0 1 ${x1} ${y1}`;
  }

  const barPositionClass =
    dockPosition === 'bottom'
      ? 'top-4 left-1/2 -translate-x-1/2'
      : 'bottom-4 left-1/2 -translate-x-1/2';

  return (
    <div className="fixed inset-0 z-30 pointer-events-none select-none">
      <svg
        width={vw}
        height={vh}
        viewBox={`0 0 ${vw} ${vh}`}
        className="w-full h-full overflow-visible"
      >
        {/* Radial outer ring guide */}
        {draft.shape === 'radial' && distScreen > 2 && (
          <>
            <circle
              cx={startScreen.x}
              cy={startScreen.y}
              r={distScreen}
              fill="none"
              stroke="rgba(255,255,255,0.85)"
              strokeWidth={3}
              strokeDasharray="6 5"
            />
            <circle
              cx={startScreen.x}
              cy={startScreen.y}
              r={distScreen}
              fill="none"
              stroke="#18181B"
              strokeWidth={1.35}
              strokeDasharray="6 5"
            />
          </>
        )}

        {/* Conic circular sweep guide */}
        {draft.shape === 'conic' && distScreen > 4 && (
          <>
            <circle
              cx={startScreen.x}
              cy={startScreen.y}
              r={Math.min(distScreen, 52)}
              fill="none"
              stroke="rgba(255,255,255,0.75)"
              strokeWidth={2.5}
              strokeDasharray="4 4"
            />
            <circle
              cx={startScreen.x}
              cy={startScreen.y}
              r={Math.min(distScreen, 52)}
              fill="none"
              stroke="#18181B"
              strokeWidth={1.2}
              strokeDasharray="4 4"
            />
            {conicArcPath && (
              <path
                d={conicArcPath}
                fill="none"
                stroke="#18181B"
                strokeWidth={2.2}
                strokeLinecap="round"
              />
            )}
          </>
        )}

        {/* Linear endpoint ticks */}
        {draft.shape === 'linear' && distScreen > 10 && (
          <>
            <line
              x1={startScreen.x - perpX}
              y1={startScreen.y - perpY}
              x2={startScreen.x + perpX}
              y2={startScreen.y + perpY}
              stroke="rgba(255,255,255,0.9)"
              strokeWidth={3.5}
              strokeLinecap="round"
            />
            <line
              x1={startScreen.x - perpX}
              y1={startScreen.y - perpY}
              x2={startScreen.x + perpX}
              y2={startScreen.y + perpY}
              stroke="#18181B"
              strokeWidth={1.5}
              strokeLinecap="round"
            />
            <line
              x1={endScreen.x - perpX}
              y1={endScreen.y - perpY}
              x2={endScreen.x + perpX}
              y2={endScreen.y + perpY}
              stroke="rgba(255,255,255,0.9)"
              strokeWidth={3.5}
              strokeLinecap="round"
            />
            <line
              x1={endScreen.x - perpX}
              y1={endScreen.y - perpY}
              x2={endScreen.x + perpX}
              y2={endScreen.y + perpY}
              stroke="#18181B"
              strokeWidth={1.5}
              strokeLinecap="round"
            />
          </>
        )}

        {/* Primary axis vector line (white halo + zinc-900 core) */}
        <line
          x1={startScreen.x}
          y1={startScreen.y}
          x2={endScreen.x}
          y2={endScreen.y}
          stroke="rgba(255,255,255,0.92)"
          strokeWidth={4}
          strokeLinecap="round"
        />
        <line
          x1={startScreen.x}
          y1={startScreen.y}
          x2={endScreen.x}
          y2={endScreen.y}
          stroke="#18181B"
          strokeWidth={1.6}
          strokeLinecap="round"
        />

        {/* Interactive midpoint / line translation handle */}
        {!draft.isDraggingInitial && distScreen > 24 && (
          <g
            className="pointer-events-auto cursor-move"
            onPointerDown={(e) => handlePointerDown('move', e)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
          >
            <line
              x1={startScreen.x}
              y1={startScreen.y}
              x2={endScreen.x}
              y2={endScreen.y}
              stroke="transparent"
              strokeWidth={22}
            />
            <circle
              cx={midScreen.x}
              cy={midScreen.y}
              r={6}
              fill="#FFFFFF"
              stroke="#18181B"
              strokeWidth={1.75}
            />
          </g>
        )}

        {/* Start handle */}
        <g
          className={
            draft.isDraggingInitial
              ? 'pointer-events-none'
              : 'pointer-events-auto cursor-grab active:cursor-grabbing'
          }
          onPointerDown={(e) => handlePointerDown('start', e)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
        >
          <circle
            cx={startScreen.x}
            cy={startScreen.y}
            r={22}
            fill="transparent"
          />
          <circle
            cx={startScreen.x}
            cy={startScreen.y}
            r={10}
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth={2}
          />
          <circle
            cx={startScreen.x}
            cy={startScreen.y}
            r={5.5}
            fill={startColor}
            stroke="rgba(24,24,27,0.28)"
            strokeWidth={0.75}
          />
        </g>

        {/* End handle */}
        <g
          className={
            draft.isDraggingInitial
              ? 'pointer-events-none'
              : 'pointer-events-auto cursor-grab active:cursor-grabbing'
          }
          onPointerDown={(e) => handlePointerDown('end', e)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
        >
          <circle
            cx={endScreen.x}
            cy={endScreen.y}
            r={22}
            fill="transparent"
          />
          <circle
            cx={endScreen.x}
            cy={endScreen.y}
            r={10}
            fill="#FFFFFF"
            stroke="#18181B"
            strokeWidth={2}
          />
          <circle
            cx={endScreen.x}
            cy={endScreen.y}
            r={5.5}
            fill={endColor}
            stroke="rgba(24,24,27,0.28)"
            strokeWidth={0.75}
          />
        </g>
      </svg>

      {/* Compact Studio Confirmation Bar (visible during handle refinement) */}
      {!draft.isDraggingInitial && (
        <div
          className={`fixed ${barPositionClass} pointer-events-auto max-w-[calc(100vw-24px)] flex items-center gap-1.5 rounded-2xl bg-white/96 backdrop-blur-md border border-zinc-200/90 shadow-lg shadow-zinc-900/10 px-2.5 py-1.5 text-zinc-900`}
        >
          <div className="hidden sm:flex items-center gap-1.5 px-1.5 text-[11px] font-mono tabular-nums text-zinc-500 whitespace-nowrap">
            <span>{SHAPE_LABELS[draft.shape]}</span>
            <span aria-hidden="true">·</span>
            <span>{SCOPE_LABELS[draft.resolvedScope]}</span>
            <span aria-hidden="true">·</span>
            <span>{angleDeg}°</span>
          </div>

          <button
            type="button"
            onClick={onReverse}
            className="min-h-[38px] px-2.5 flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 transition-colors whitespace-nowrap shrink-0"
            title="グラデーションの方向を反転"
          >
            <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
            <span>反転</span>
          </button>

          <button
            type="button"
            onClick={onCancel}
            className="min-h-[38px] px-2.5 flex items-center gap-1 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 transition-colors whitespace-nowrap shrink-0"
            title="キャンセル (Esc)"
          >
            <X className="w-3.5 h-3.5 shrink-0" />
            <span>取消</span>
          </button>

          <button
            type="button"
            onClick={onCommit}
            className="min-h-[38px] px-3.5 flex items-center gap-1.5 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
            title="グラデーションを適用 (Enter)"
          >
            <Check className="w-3.5 h-3.5 shrink-0" />
            <span>適用</span>
          </button>
        </div>
      )}
    </div>
  );
};
