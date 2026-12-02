import React from 'react';
import {
  Check,
  Copy,
  FlipHorizontal2,
  FlipVertical2,
  Move,
  PaintBucket,
  RotateCcw,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import {CameraState, DockPosition, SelectionShape} from '../types/board';
import {Point2D, WorldBounds, clamp, radToDeg} from '../engine/cameraMath';
import {
  SelectionRegion,
  SelectionTransform,
  TransformHandleId,
  getPolygonScreenPoints,
  getScreenBounds,
  getTransformBoxScreenGeometry,
  transformSelectionRegion,
} from '../engine/selectionMath';

export interface ActiveTransformSession {
  sourceBounds: WorldBounds;
  originCenter: Point2D;
  transform: SelectionTransform;
  mode: 'move' | 'duplicate';
}

interface SelectionOverlayProps {
  vw: number;
  vh: number;
  camera: CameraState;
  dockPosition: DockPosition;
  isDockCollapsed: boolean;
  draftScreenPoints: Point2D[] | null;
  draftShape: SelectionShape;
  activeSelection: SelectionRegion | null;
  transformSession: ActiveTransformSession | null;
  activeTransformHandle: TransformHandleId | null;
  isInteracting: boolean;
  onStartTransformHandle: (
    handle: TransformHandleId,
    e: React.PointerEvent
  ) => void;
  onEnterTransform: () => void;
  onFillSelection: () => void;
  onDuplicateSelection: () => void;
  onFlipHorizontalInstant: () => void;
  onClearSelectionPixels: () => void;
  onDeselect: () => void;
  onFlipHorizontal: () => void;
  onFlipVertical: () => void;
  onResetTransform: () => void;
  onCancelTransform: () => void;
  onCommitTransform: () => void;
}

function toSvgPoints(pts: Point2D[]): string {
  return pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
}

export const SelectionOverlay: React.FC<SelectionOverlayProps> = ({
  vw,
  vh,
  camera,
  dockPosition,
  isDockCollapsed,
  draftScreenPoints,
  activeSelection,
  transformSession,
  activeTransformHandle,
  isInteracting,
  onStartTransformHandle,
  onEnterTransform,
  onFillSelection,
  onDuplicateSelection,
  onFlipHorizontalInstant,
  onClearSelectionPixels,
  onDeselect,
  onFlipHorizontal,
  onFlipVertical,
  onResetTransform,
  onCancelTransform,
  onCommitTransform,
}) => {
  const hasDraft = Boolean(draftScreenPoints && draftScreenPoints.length >= 2);
  if (!hasDraft && !activeSelection && !transformSession) {
    return null;
  }

  // Project active selection or transformed outline to screen space
  const displayRegion =
    activeSelection && transformSession
      ? transformSelectionRegion(
          activeSelection,
          transformSession.originCenter,
          transformSession.transform
        )
      : activeSelection;

  const selectionScreenPts = displayRegion
    ? getPolygonScreenPoints(displayRegion.worldPoints, vw, vh, camera)
    : [];

  const transformBox = transformSession
    ? getTransformBoxScreenGeometry(
        transformSession.sourceBounds,
        transformSession.transform,
        vw,
        vh,
        camera
      )
    : null;

  // Compute safe floating edit bar position near the selection / transform box
  const anchorBounds = transformBox
    ? transformBox.screenBounds
    : selectionScreenPts.length >= 3
      ? getScreenBounds(selectionScreenPts)
      : null;

  const showActionBar = Boolean(anchorBounds && !hasDraft);

  const safeTop = dockPosition === 'top' && !isDockCollapsed ? 82 : 14;
  const safeBottom = dockPosition === 'bottom' && !isDockCollapsed ? 88 : 16;
  const safeLeft = dockPosition === 'left' && !isDockCollapsed ? 84 : 12;
  const safeRight = dockPosition === 'right' && !isDockCollapsed ? 84 : 12;

  const estimatedBarHeight = 52;
  const estimatedBarWidth = Math.min(vw - safeLeft - safeRight, transformSession ? 370 : 450);

  let barLeft = vw * 0.5;
  let barTop = vh - safeBottom - estimatedBarHeight;

  if (anchorBounds) {
    const preferredCenterX = (anchorBounds.minX + anchorBounds.maxX) * 0.5;
    const minCenterX = safeLeft + estimatedBarWidth * 0.5;
    const maxCenterX = vw - safeRight - estimatedBarWidth * 0.5;
    barLeft =
      minCenterX <= maxCenterX
        ? clamp(preferredCenterX, minCenterX, maxCenterX)
        : vw * 0.5;

    const belowY = anchorBounds.maxY + 14;
    const aboveMargin = transformSession ? 48 : 14;
    const aboveY = anchorBounds.minY - estimatedBarHeight - aboveMargin;

    if (belowY + estimatedBarHeight <= vh - safeBottom) {
      barTop = belowY;
    } else if (aboveY >= safeTop) {
      barTop = aboveY;
    } else {
      barTop = clamp(belowY, safeTop, Math.max(safeTop, vh - safeBottom - estimatedBarHeight));
    }
  }

  const resizeHandles: Array<{
    id: TransformHandleId;
    pos: Point2D;
    label: string;
    isCorner: boolean;
  }> = transformBox
    ? [
        {id: 'nw', pos: transformBox.corners.nw, label: '左上から拡大縮小', isCorner: true},
        {id: 'ne', pos: transformBox.corners.ne, label: '右上から拡大縮小', isCorner: true},
        {id: 'se', pos: transformBox.corners.se, label: '右下から拡大縮小', isCorner: true},
        {id: 'sw', pos: transformBox.corners.sw, label: '左下から拡大縮小', isCorner: true},
        {id: 'n', pos: transformBox.edges.n, label: '上辺から縦方向に伸縮', isCorner: false},
        {id: 'e', pos: transformBox.edges.e, label: '右辺から横方向に伸縮', isCorner: false},
        {id: 's', pos: transformBox.edges.s, label: '下辺から縦方向に伸縮', isCorner: false},
        {id: 'w', pos: transformBox.edges.w, label: '左辺から横方向に伸縮', isCorner: false},
      ]
    : [];

  const liveTransformTelemetry =
    transformSession && activeTransformHandle
      ? activeTransformHandle === 'rotate'
        ? `${Math.round(radToDeg(transformSession.transform.rotation))}°`
        : activeTransformHandle !== 'move'
          ? `${Math.round(transformSession.transform.scaleX * 100)}% × ${Math.round(transformSession.transform.scaleY * 100)}%`
          : null
      : null;

  return (
    <>
      {/* Selection Outline & Transform Frame SVG */}
      <svg
        className="fixed inset-0 z-[14] w-full h-full pointer-events-none"
        aria-hidden="true"
      >
        {/* 1) Draft selection preview while creating */}
        {hasDraft && draftScreenPoints && (
          <>
            <polygon
              points={toSvgPoints(draftScreenPoints)}
              fill="rgba(37, 99, 235, 0.06)"
              stroke="rgba(255, 255, 255, 0.92)"
              strokeWidth={2.2}
              strokeLinejoin="round"
            />
            <polygon
              points={toSvgPoints(draftScreenPoints)}
              fill="none"
              stroke="#18181B"
              strokeWidth={1.25}
              strokeDasharray="6 5"
              strokeLinejoin="round"
            />
          </>
        )}

        {/* 2) Active selection marching-ants outline */}
        {!hasDraft && selectionScreenPts.length >= 3 && (
          <>
            <polygon
              points={toSvgPoints(selectionScreenPts)}
              fill="none"
              stroke="rgba(255, 255, 255, 0.92)"
              strokeWidth={transformSession ? 1.5 : 2}
              strokeLinejoin="round"
              opacity={transformSession ? 0.65 : 1}
            />
            <polygon
              points={toSvgPoints(selectionScreenPts)}
              fill="none"
              stroke="#18181B"
              strokeWidth={1.25}
              strokeDasharray="6 6"
              strokeLinejoin="round"
              className={transformSession ? undefined : 'marching-ants'}
              opacity={transformSession ? 0.55 : 1}
            />
          </>
        )}

        {/* 3) Transform bounding frame & rotation stem */}
        {transformBox && (
          <>
            <polygon
              points={toSvgPoints([
                transformBox.corners.nw,
                transformBox.corners.ne,
                transformBox.corners.se,
                transformBox.corners.sw,
              ])}
              fill="none"
              stroke="rgba(255, 255, 255, 0.92)"
              strokeWidth={3}
              strokeLinejoin="round"
            />
            <polygon
              points={toSvgPoints([
                transformBox.corners.nw,
                transformBox.corners.ne,
                transformBox.corners.se,
                transformBox.corners.sw,
              ])}
              fill="none"
              stroke="#2563EB"
              strokeWidth={1.5}
              strokeLinejoin="round"
            />
            <line
              x1={transformBox.edges.n.x}
              y1={transformBox.edges.n.y}
              x2={transformBox.rotateHandle.x}
              y2={transformBox.rotateHandle.y}
              stroke="rgba(255, 255, 255, 0.92)"
              strokeWidth={3}
            />
            <line
              x1={transformBox.edges.n.x}
              y1={transformBox.edges.n.y}
              x2={transformBox.rotateHandle.x}
              y2={transformBox.rotateHandle.y}
              stroke="#2563EB"
              strokeWidth={1.5}
            />
          </>
        )}
      </svg>

      {/* Interactive Transform Hit Surfaces & Handles */}
      {transformBox && (
        <div className="fixed inset-0 z-[18] pointer-events-none">
          {/* Interior Drag-to-Move Polygon */}
          <svg className="fixed inset-0 w-full h-full pointer-events-none">
            <polygon
              points={toSvgPoints([
                transformBox.corners.nw,
                transformBox.corners.ne,
                transformBox.corners.se,
                transformBox.corners.sw,
              ])}
              fill="transparent"
              className="pointer-events-auto cursor-move touch-canvas"
              onPointerDown={(e) => onStartTransformHandle('move', e)}
            />
          </svg>

          {/* 8 Resize Handles (4 corners + 4 edge midpoints) */}
          {resizeHandles.map((h) => (
            <button
              key={h.id}
              type="button"
              aria-label={h.label}
              title={h.label}
              onPointerDown={(e) => onStartTransformHandle(h.id, e)}
              className="fixed -translate-x-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center pointer-events-auto touch-canvas cursor-pointer group"
              style={{
                left: `${h.pos.x}px`,
                top: `${h.pos.y}px`,
              }}
            >
              <span
                className={`block bg-white border-[1.5px] border-zinc-900 shadow-sm transition-transform group-hover:scale-115 ${
                  h.isCorner
                    ? 'w-3 h-3 rounded-[3px]'
                    : 'w-2.5 h-2.5 rounded-full border-blue-600'
                }`}
              />
            </button>
          ))}

          {/* Top Rotation Handle */}
          <button
            type="button"
            aria-label="回転（Shiftで15度スナップ）"
            title="ドラッグで回転（Shiftで15°刻み）"
            onPointerDown={(e) => onStartTransformHandle('rotate', e)}
            className="fixed -translate-x-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center pointer-events-auto touch-canvas cursor-grab active:cursor-grabbing group"
            style={{
              left: `${transformBox.rotateHandle.x}px`,
              top: `${transformBox.rotateHandle.y}px`,
            }}
          >
            <span className="w-5 h-5 rounded-full bg-white border-[1.5px] border-blue-600 shadow-sm flex items-center justify-center text-blue-600 transition-transform group-hover:scale-110">
              <RotateCw className="w-3 h-3" />
            </span>
          </button>

          {/* Live Scale / Angle Readout while Dragging a Handle */}
          {liveTransformTelemetry && (
            <div
              className="fixed -translate-x-1/2 -translate-y-1/2 rounded-lg bg-zinc-900/90 text-white px-2.5 py-1 text-[11px] font-mono tabular-nums shadow-md pointer-events-none"
              style={{
                left: `${clamp(transformBox.center.x, 56, vw - 56)}px`,
                top: `${clamp(transformBox.center.y, 40, vh - 40)}px`,
              }}
            >
              {liveTransformTelemetry}
            </div>
          )}
        </div>
      )}

      {/* Floating Selection Edit Action Bar (positioned near the selection) */}
      {showActionBar && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            left: `${barLeft}px`,
            top: `${barTop}px`,
          }}
          className={`fixed z-[25] -translate-x-1/2 max-w-[calc(100vw-24px)] rounded-2xl bg-white/95 backdrop-blur-md border border-zinc-200/90 shadow-xl shadow-zinc-900/12 p-1 flex items-center gap-0.5 transition-opacity duration-150 ${
            isInteracting
              ? 'opacity-15 pointer-events-none'
              : 'opacity-100 pointer-events-auto'
          }`}
          role="toolbar"
          aria-label={
            transformSession ? '選択範囲の変形メニュー' : '選択範囲の編集メニュー'
          }
        >
          {transformSession ? (
            <>
              <button
                type="button"
                onClick={onFlipHorizontal}
                title="左右反転"
                aria-label="左右反転"
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl text-xs font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 transition-colors whitespace-nowrap"
              >
                <FlipHorizontal2 className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">左右反転</span>
              </button>

              <button
                type="button"
                onClick={onFlipVertical}
                title="上下反転"
                aria-label="上下反転"
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl text-xs font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 transition-colors whitespace-nowrap"
              >
                <FlipVertical2 className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">上下反転</span>
              </button>

              <button
                type="button"
                onClick={onResetTransform}
                title="変形をリセット"
                aria-label="変形をリセット"
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl text-xs font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">戻す</span>
              </button>

              <div className="w-px h-6 bg-zinc-200/80 mx-0.5 shrink-0" />

              <button
                type="button"
                onClick={onCancelTransform}
                title="キャンセル (Esc)"
                aria-label="変形をキャンセル"
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center gap-1 rounded-xl text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 transition-colors whitespace-nowrap"
              >
                <X className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">取消</span>
              </button>

              <button
                type="button"
                onClick={onCommitTransform}
                title="変形を確定 (Enter)"
                aria-label="変形を確定"
                className="min-h-[40px] px-3.5 flex items-center justify-center gap-1.5 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 active:scale-[0.98] transition whitespace-nowrap"
              >
                <Check className="w-4 h-4 shrink-0" />
                <span>確定</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onEnterTransform}
                title="移動・拡大縮小・回転"
                aria-label="移動・変形モードに入る"
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 active:scale-[0.98] transition whitespace-nowrap"
              >
                <Move className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">移動・変形</span>
              </button>

              <button
                type="button"
                onClick={onFillSelection}
                title="選択範囲を現在の色で塗りつぶし"
                aria-label="選択範囲を塗りつぶし"
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl text-xs font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 transition-colors whitespace-nowrap"
              >
                <PaintBucket className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">塗り</span>
              </button>

              <button
                type="button"
                onClick={onDuplicateSelection}
                title="選択範囲を複製して移動"
                aria-label="選択範囲を複製"
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl text-xs font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 transition-colors whitespace-nowrap"
              >
                <Copy className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">複製</span>
              </button>

              <button
                type="button"
                onClick={onFlipHorizontalInstant}
                title="選択範囲を左右反転"
                aria-label="左右反転"
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl text-xs font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 transition-colors whitespace-nowrap"
              >
                <FlipHorizontal2 className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">反転</span>
              </button>

              <button
                type="button"
                onClick={onClearSelectionPixels}
                title="選択範囲内を消去 (Delete)"
                aria-label="選択範囲内を消去"
                className="min-w-[40px] min-h-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl text-xs font-medium text-zinc-700 hover:bg-red-50 hover:text-red-600 transition-colors whitespace-nowrap"
              >
                <Trash2 className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">消去</span>
              </button>

              <div className="w-px h-6 bg-zinc-200/80 mx-0.5 shrink-0" />

              <button
                type="button"
                onClick={onDeselect}
                title="選択範囲を解除 (Esc)"
                aria-label="選択範囲を解除"
                className="min-w-[40px] min-h-[40px] px-2 flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors"
              >
                <X className="w-4 h-4 shrink-0" />
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
};
