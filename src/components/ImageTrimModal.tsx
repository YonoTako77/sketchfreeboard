import React, {useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import {Check, Circle, Crop, RotateCcw, Square, X} from 'lucide-react';
import {
  DEFAULT_IMAGE_TRIM_SPEC,
  IMAGE_TRIM_ASPECT_PRESETS,
  ImageTrimAspectPreset,
  ImageTrimHandleId,
  ImageTrimShape,
  ImageTrimSpec,
  fitImageTrimToAspectPreset,
  getImageTrimOutputSize,
  isImageTrimActive,
  updateImageTrimByHandle,
} from '../engine/imageTrim';

interface ImageTrimModalProps {
  isOpen: boolean;
  originalCanvas: HTMLCanvasElement | null;
  initialSpec: ImageTrimSpec;
  onApply: (nextSpec: ImageTrimSpec) => void;
  onClose: () => void;
}

interface FittedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface ActiveDrag {
  pointerId: number;
  handle: ImageTrimHandleId;
  startClientX: number;
  startClientY: number;
  startSpec: ImageTrimSpec;
}

const STAGE_PADDING_PX = 24;

export const ImageTrimModal: React.FC<ImageTrimModalProps> = ({
  isOpen,
  originalCanvas,
  initialSpec,
  onApply,
  onClose,
}) => {
  const maskId = useId();
  const clipId = useId();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<ActiveDrag | null>(null);

  const [draft, setDraft] = useState<ImageTrimSpec>(initialSpec);
  const [stageSize, setStageSize] = useState<{w: number; h: number}>({
    w: 0,
    h: 0,
  });
  const [activeHandle, setActiveHandle] = useState<ImageTrimHandleId | null>(
    null
  );

  // Sync draft whenever modal opens or initialSpec updates
  useEffect(() => {
    if (isOpen) {
      setDraft({...initialSpec});
      setActiveHandle(null);
      dragRef.current = null;
    }
  }, [initialSpec, isOpen]);

  // Measure preview stage cleanly on resize/orientation change
  useLayoutEffect(() => {
    if (!isOpen) return;
    const el = stageRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      setStageSize({
        w: Math.max(1, Math.floor(rect.width)),
        h: Math.max(1, Math.floor(rect.height)),
      });
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isOpen]);

  const imgW = Math.max(1, originalCanvas?.width ?? 1);
  const imgH = Math.max(1, originalCanvas?.height ?? 1);

  // Compute exact fitted image box inside preview stage
  const fittedRect: FittedRect = (() => {
    const availW = Math.max(1, stageSize.w - STAGE_PADDING_PX * 2);
    const availH = Math.max(1, stageSize.h - STAGE_PADDING_PX * 2);
    const scale = Math.min(availW / imgW, availH / imgH);
    const width = Math.max(1, imgW * scale);
    const height = Math.max(1, imgH * scale);
    return {
      left: (stageSize.w - width) * 0.5,
      top: (stageSize.h - height) * 0.5,
      width,
      height,
    };
  })();

  // Draw crisp original image preview onto preview canvas
  useEffect(() => {
    if (!isOpen || !originalCanvas) return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    if (fittedRect.width < 2 || fittedRect.height < 2) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pxW = Math.max(1, Math.round(fittedRect.width * dpr));
    const pxH = Math.max(1, Math.round(fittedRect.height * dpr));
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, pxW, pxH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(originalCanvas, 0, 0, pxW, pxH);
  }, [fittedRect.height, fittedRect.width, isOpen, originalCanvas]);

  // Keyboard shortcuts: Enter to apply, Escape to cancel
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'BUTTON') return;
        e.preventDefault();
        e.stopPropagation();
        onApply(draft);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [draft, isOpen, onApply, onClose]);

  if (!isOpen || !originalCanvas) return null;

  const outputSize = getImageTrimOutputSize(draft, imgW, imgH);
  const trimmed = isImageTrimActive(draft);

  const cropLeft = fittedRect.left + draft.x * fittedRect.width;
  const cropTop = fittedRect.top + draft.y * fittedRect.height;
  const cropW = Math.max(2, draft.w * fittedRect.width);
  const cropH = Math.max(2, draft.h * fittedRect.height);

  const handleSelectShape = (shape: ImageTrimShape) => {
    setDraft((prev) => ({...prev, shape}));
  };

  const handleSelectAspect = (preset: ImageTrimAspectPreset) => {
    setDraft((prev) => fitImageTrimToAspectPreset(prev, preset, imgW, imgH));
  };

  const handleResetCrop = () => {
    setDraft({...DEFAULT_IMAGE_TRIM_SPEC});
  };

  const startHandleDrag = (
    handle: ImageTrimHandleId,
    e: React.PointerEvent<HTMLElement>
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore unsupported pointer capture
    }
    dragRef.current = {
      pointerId: e.pointerId,
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startSpec: {...draft},
    };
    setActiveHandle(handle);
  };

  const handleDragMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();

    const dxNorm = (e.clientX - drag.startClientX) / Math.max(1, fittedRect.width);
    const dyNorm = (e.clientY - drag.startClientY) / Math.max(1, fittedRect.height);

    setDraft(
      updateImageTrimByHandle(
        drag.startSpec,
        drag.handle,
        dxNorm,
        dyNorm,
        imgW,
        imgH
      )
    );
  };

  const endHandleDrag = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    dragRef.current = null;
    setActiveHandle(null);
  };

  const cornerHandles: ReadonlyArray<{
    id: ImageTrimHandleId;
    left: number;
    top: number;
    cursor: string;
    label: string;
    bracketClass: string;
  }> = [
    {
      id: 'nw',
      left: cropLeft,
      top: cropTop,
      cursor: 'cursor-nwse-resize',
      label: '左上をドラッグしてトリミング範囲を調整',
      bracketClass: 'border-t-[3px] border-l-[3px] rounded-tl-[2px]',
    },
    {
      id: 'ne',
      left: cropLeft + cropW,
      top: cropTop,
      cursor: 'cursor-nesw-resize',
      label: '右上をドラッグしてトリミング範囲を調整',
      bracketClass: 'border-t-[3px] border-r-[3px] rounded-tr-[2px]',
    },
    {
      id: 'se',
      left: cropLeft + cropW,
      top: cropTop + cropH,
      cursor: 'cursor-nwse-resize',
      label: '右下をドラッグしてトリミング範囲を調整',
      bracketClass: 'border-b-[3px] border-r-[3px] rounded-br-[2px]',
    },
    {
      id: 'sw',
      left: cropLeft,
      top: cropTop + cropH,
      cursor: 'cursor-nesw-resize',
      label: '左下をドラッグしてトリミング範囲を調整',
      bracketClass: 'border-b-[3px] border-l-[3px] rounded-bl-[2px]',
    },
  ];

  const edgeHandles: ReadonlyArray<{
    id: ImageTrimHandleId;
    left: number;
    top: number;
    cursor: string;
    label: string;
    horizontal: boolean;
  }> = [
    {
      id: 'n',
      left: cropLeft + cropW * 0.5,
      top: cropTop,
      cursor: 'cursor-ns-resize',
      label: '上辺をドラッグしてトリミング範囲を調整',
      horizontal: true,
    },
    {
      id: 's',
      left: cropLeft + cropW * 0.5,
      top: cropTop + cropH,
      cursor: 'cursor-ns-resize',
      label: '下辺をドラッグしてトリミング範囲を調整',
      horizontal: true,
    },
    {
      id: 'w',
      left: cropLeft,
      top: cropTop + cropH * 0.5,
      cursor: 'cursor-ew-resize',
      label: '左辺をドラッグしてトリミング範囲を調整',
      horizontal: false,
    },
    {
      id: 'e',
      left: cropLeft + cropW,
      top: cropTop + cropH * 0.5,
      cursor: 'cursor-ew-resize',
      label: '右辺をドラッグしてトリミング範囲を調整',
      horizontal: false,
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="image-trim-modal-title"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/45 backdrop-blur-[2px] p-2.5 sm:p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[780px] h-[min(90dvh,720px)] flex flex-col overflow-hidden rounded-2xl bg-white border border-zinc-200 shadow-2xl shadow-zinc-950/25 text-zinc-900"
      >
        {/* Fixed Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 border-b border-zinc-100">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Crop className="w-4 h-4 text-zinc-700 shrink-0" />
              <h2
                id="image-trim-modal-title"
                className="text-sm font-semibold tracking-tight text-zinc-900 truncate"
              >
                挿入画像のトリミング
              </h2>
            </div>
            <p className="text-[11px] font-mono tabular-nums text-zinc-500 mt-0.5 truncate">
              {outputSize.width} × {outputSize.height} px ·{' '}
              {draft.shape === 'ellipse' ? '円・楕円' : '矩形'}
              {draft.aspectPreset !== 'free' ? ` · ${draft.aspectPreset}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="トリミング画面を閉じる"
            className="min-w-[40px] min-h-[40px] -mr-1.5 flex items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Shape & Aspect Ratio Toolbar */}
        <div className="shrink-0 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-4 py-2.5 border-b border-zinc-100 bg-zinc-50/70">
          {/* 2-Way Shape Selector */}
          <div
            role="group"
            aria-label="切り抜き形状"
            className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-zinc-200/75 shrink-0"
          >
            <button
              type="button"
              aria-pressed={draft.shape === 'rect'}
              onClick={() => handleSelectShape('rect')}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                draft.shape === 'rect'
                  ? 'bg-zinc-900 text-white shadow-xs'
                  : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              <Square className="w-3.5 h-3.5 shrink-0" />
              <span>矩形</span>
            </button>
            <button
              type="button"
              aria-pressed={draft.shape === 'ellipse'}
              onClick={() => handleSelectShape('ellipse')}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                draft.shape === 'ellipse'
                  ? 'bg-zinc-900 text-white shadow-xs'
                  : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              <Circle className="w-3.5 h-3.5 shrink-0" />
              <span>円・楕円</span>
            </button>
          </div>

          {/* Aspect Ratio Presets */}
          <div
            role="group"
            aria-label="縦横比プリセット"
            className="flex items-center gap-1 overflow-x-auto max-w-full pb-0.5 sm:pb-0"
          >
            {IMAGE_TRIM_ASPECT_PRESETS.map((preset) => {
              const active = draft.aspectPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectAspect(preset.id)}
                  className={`min-h-[36px] px-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    preset.id !== 'free' ? 'font-mono tabular-nums' : ''
                  } ${
                    active
                      ? 'bg-zinc-900 text-white shadow-xs'
                      : 'bg-white border border-zinc-200 text-zinc-700 hover:bg-zinc-100'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Neutral Dark Interactive Preview Stage */}
        <div
          ref={stageRef}
          className="relative flex-1 min-h-[220px] overflow-hidden bg-zinc-950 select-none touch-none"
        >
          {stageSize.w > 0 && stageSize.h > 0 && (
            <>
              {/* Checkerboard Backdrop under Image for Transparent PNG Visibility */}
              <div
                aria-hidden="true"
                style={{
                  left: `${fittedRect.left}px`,
                  top: `${fittedRect.top}px`,
                  width: `${fittedRect.width}px`,
                  height: `${fittedRect.height}px`,
                  backgroundImage:
                    'linear-gradient(45deg, #27272a 25%, transparent 25%), linear-gradient(-45deg, #27272a 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #27272a 75%), linear-gradient(-45deg, transparent 75%, #27272a 75%)',
                  backgroundSize: '16px 16px',
                  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
                  backgroundColor: '#18181b',
                }}
                className="absolute pointer-events-none"
              />

              {/* Full Uncropped Original Image Canvas */}
              <canvas
                ref={previewCanvasRef}
                style={{
                  left: `${fittedRect.left}px`,
                  top: `${fittedRect.top}px`,
                  width: `${fittedRect.width}px`,
                  height: `${fittedRect.height}px`,
                }}
                className="absolute pointer-events-none block"
              />

              {/* SVG Mask Scrim + Rule-of-Thirds Composition Guides */}
              <svg
                aria-hidden="true"
                width={stageSize.w}
                height={stageSize.h}
                className="absolute inset-0 pointer-events-none"
              >
                <defs>
                  <mask id={maskId}>
                    <rect
                      x={0}
                      y={0}
                      width={stageSize.w}
                      height={stageSize.h}
                      fill="white"
                    />
                    {draft.shape === 'ellipse' ? (
                      <ellipse
                        cx={cropLeft + cropW * 0.5}
                        cy={cropTop + cropH * 0.5}
                        rx={cropW * 0.5}
                        ry={cropH * 0.5}
                        fill="black"
                      />
                    ) : (
                      <rect
                        x={cropLeft}
                        y={cropTop}
                        width={cropW}
                        height={cropH}
                        fill="black"
                      />
                    )}
                  </mask>
                  <clipPath id={clipId}>
                    {draft.shape === 'ellipse' ? (
                      <ellipse
                        cx={cropLeft + cropW * 0.5}
                        cy={cropTop + cropH * 0.5}
                        rx={cropW * 0.5}
                        ry={cropH * 0.5}
                      />
                    ) : (
                      <rect
                        x={cropLeft}
                        y={cropTop}
                        width={cropW}
                        height={cropH}
                      />
                    )}
                  </clipPath>
                </defs>

                {/* Dimmed Outside Scrim */}
                <rect
                  x={0}
                  y={0}
                  width={stageSize.w}
                  height={stageSize.h}
                  fill="rgba(9, 9, 11, 0.64)"
                  mask={`url(#${maskId})`}
                />

                {/* 3x3 Rule-of-Thirds Guides Clipped to Active Shape */}
                <g clipPath={`url(#${clipId})`}>
                  <line
                    x1={cropLeft + cropW / 3}
                    y1={cropTop}
                    x2={cropLeft + cropW / 3}
                    y2={cropTop + cropH}
                    stroke="rgba(255,255,255,0.34)"
                    strokeWidth={1}
                  />
                  <line
                    x1={cropLeft + (cropW * 2) / 3}
                    y1={cropTop}
                    x2={cropLeft + (cropW * 2) / 3}
                    y2={cropTop + cropH}
                    stroke="rgba(255,255,255,0.34)"
                    strokeWidth={1}
                  />
                  <line
                    x1={cropLeft}
                    y1={cropTop + cropH / 3}
                    x2={cropLeft + cropW}
                    y2={cropTop + cropH / 3}
                    stroke="rgba(255,255,255,0.34)"
                    strokeWidth={1}
                  />
                  <line
                    x1={cropLeft}
                    y1={cropTop + (cropH * 2) / 3}
                    x2={cropLeft + cropW}
                    y2={cropTop + (cropH * 2) / 3}
                    stroke="rgba(255,255,255,0.34)"
                    strokeWidth={1}
                  />
                </g>

                {/* Crisp Outer Handle Frame & Shape Outline */}
                {draft.shape === 'ellipse' ? (
                  <>
                    <rect
                      x={cropLeft}
                      y={cropTop}
                      width={cropW}
                      height={cropH}
                      fill="none"
                      stroke="rgba(255,255,255,0.42)"
                      strokeWidth={1}
                      strokeDasharray="4 4"
                    />
                    <ellipse
                      cx={cropLeft + cropW * 0.5}
                      cy={cropTop + cropH * 0.5}
                      rx={cropW * 0.5}
                      ry={cropH * 0.5}
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth={1.75}
                    />
                  </>
                ) : (
                  <rect
                    x={cropLeft}
                    y={cropTop}
                    width={cropW}
                    height={cropH}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth={1.75}
                  />
                )}
              </svg>

              {/* Move Crop Area Hitbox */}
              <div
                role="presentation"
                onPointerDown={(e) => startHandleDrag('move', e)}
                onPointerMove={handleDragMove}
                onPointerUp={endHandleDrag}
                onPointerCancel={endHandleDrag}
                style={{
                  left: `${cropLeft}px`,
                  top: `${cropTop}px`,
                  width: `${cropW}px`,
                  height: `${cropH}px`,
                }}
                className={`absolute touch-none ${
                  activeHandle === 'move' ? 'cursor-grabbing' : 'cursor-move'
                }`}
              />

              {/* 4 Edge Handles (44x44px Touch Hitboxes) */}
              {edgeHandles.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  aria-label={h.label}
                  onPointerDown={(e) => startHandleDrag(h.id, e)}
                  onPointerMove={handleDragMove}
                  onPointerUp={endHandleDrag}
                  onPointerCancel={endHandleDrag}
                  style={{
                    left: `${h.left}px`,
                    top: `${h.top}px`,
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 w-[44px] h-[44px] flex items-center justify-center touch-none focus:outline-none ${h.cursor}`}
                >
                  <span
                    aria-hidden="true"
                    className={`bg-white shadow-sm shadow-black/50 transition-transform ${
                      h.horizontal ? 'w-6 h-1' : 'w-1 h-6'
                    } ${activeHandle === h.id ? 'scale-110 bg-blue-400' : ''}`}
                  />
                </button>
              ))}

              {/* 4 Corner L-Bracket Handles (44x44px Touch Hitboxes) */}
              {cornerHandles.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  aria-label={h.label}
                  onPointerDown={(e) => startHandleDrag(h.id, e)}
                  onPointerMove={handleDragMove}
                  onPointerUp={endHandleDrag}
                  onPointerCancel={endHandleDrag}
                  style={{
                    left: `${h.left}px`,
                    top: `${h.top}px`,
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 w-[44px] h-[44px] flex items-center justify-center touch-none focus:outline-none ${h.cursor}`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-4 h-4 border-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.7)] transition-transform ${h.bracketClass} ${
                      activeHandle === h.id ? 'scale-110 border-blue-400' : ''
                    }`}
                  />
                </button>
              ))}
            </>
          )}
        </div>

        {/* Fixed Footer */}
        <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-t border-zinc-100 bg-white">
          <button
            type="button"
            disabled={!trimmed}
            onClick={handleResetCrop}
            className="min-h-[42px] px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>全体に戻す</span>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700 hover:bg-zinc-100 transition-colors whitespace-nowrap"
            >
              キャンセル
            </button>
            <button
              type="button"
              onClick={() => onApply(draft)}
              className="min-h-[42px] px-4 rounded-xl bg-zinc-900 text-white text-xs font-semibold hover:bg-zinc-800 active:scale-[0.98] transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <Check className="w-4 h-4 shrink-0" />
              <span>適用</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
