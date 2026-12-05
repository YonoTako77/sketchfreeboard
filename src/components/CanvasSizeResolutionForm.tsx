import React, {useMemo, useState} from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Lock,
  Unlock,
} from 'lucide-react';
import {
  DEFAULT_PRINT_DPI,
  DEFAULT_SCREEN_DPI,
  DPI_PRESETS,
  MAX_DPI,
  MAX_PAGE_DIM,
  MIN_DPI,
  MIN_PAGE_DIM,
  RESOLUTION_SCALE_OPTIONS,
  SketchbookSizePreset,
  SketchbookSizePresetId,
  clampDpi,
  computeCanvasLoadEstimate,
  computePhysicalPageSize,
  computeScaledDevicePageSize,
  fitDimensionsWithinLimits,
  getSketchbookSizePresets,
  mmToPixels,
  pixelsToMm,
} from '../types/sketchbook';

export interface CanvasSizeDraft {
  sizePreset: SketchbookSizePresetId;
  width: number;
  height: number;
  dpi: number;
  resolutionScale: number;
  wasClamped: boolean;
  baseWidth: number;
  baseHeight: number;
  baseWidthMm?: number;
  baseHeightMm?: number;
}

export function createInitialCanvasSizeDraft(params: {
  viewportWidth?: number;
  viewportHeight?: number;
  presetId?: SketchbookSizePresetId;
  width?: number;
  height?: number;
  dpi?: number;
  resolutionScale?: number;
}): CanvasSizeDraft {
  const presets = getSketchbookSizePresets(
    params.viewportWidth,
    params.viewportHeight
  );
  const presetId = params.presetId ?? 'device';
  const matched = presets.find((p) => p.id === presetId);

  if (
    typeof params.width === 'number' &&
    typeof params.height === 'number' &&
    params.width > 0 &&
    params.height > 0
  ) {
    const fitted = fitDimensionsWithinLimits(
      params.width,
      params.height,
      MIN_PAGE_DIM,
      MAX_PAGE_DIM
    );
    const dpi = clampDpi(
      params.dpi ?? matched?.defaultDpi ?? DEFAULT_PRINT_DPI
    );
    return {
      sizePreset: presetId,
      width: fitted.width,
      height: fitted.height,
      dpi,
      resolutionScale: params.resolutionScale ?? 1,
      wasClamped: fitted.wasClamped,
      baseWidth: fitted.width,
      baseHeight: fitted.height,
      baseWidthMm: matched?.widthMm,
      baseHeightMm: matched?.heightMm,
    };
  }

  const target = matched ?? presets[0];
  return {
    sizePreset: target.id,
    width: target.width,
    height: target.height,
    dpi: params.dpi ? clampDpi(params.dpi) : target.defaultDpi,
    resolutionScale: params.resolutionScale ?? 1,
    wasClamped: false,
    baseWidth: target.width,
    baseHeight: target.height,
    baseWidthMm: target.widthMm,
    baseHeightMm: target.heightMm,
  };
}

interface CanvasSizeResolutionFormProps {
  draft: CanvasSizeDraft;
  viewportWidth?: number;
  viewportHeight?: number;
  /** Label shown above multiplier bar (e.g. '簡易倍率（高解像度化）' or '現在サイズからの倍率') */
  scaleSectionLabel?: string;
  /** When true, shows compact spacing suitable for the sidebar drawer */
  compact?: boolean;
  onChange: (next: CanvasSizeDraft) => void;
}

export const CanvasSizeResolutionForm: React.FC<
  CanvasSizeResolutionFormProps
> = ({
  draft,
  viewportWidth,
  viewportHeight,
  scaleSectionLabel = '簡易倍率（ワンタップ高解像度化）',
  compact = false,
  onChange,
}) => {
  const [unit, setUnit] = useState<'px' | 'mm'>('px');
  const [lockAspect, setLockAspect] = useState(true);

  const presets = useMemo(
    () => getSketchbookSizePresets(viewportWidth, viewportHeight),
    [viewportWidth, viewportHeight]
  );

  const activePresetObj: SketchbookSizePreset | undefined = useMemo(
    () => presets.find((p) => p.id === draft.sizePreset),
    [presets, draft.sizePreset]
  );
  const isPhysicalPreset = activePresetObj?.kind === 'physical';

  const loadEstimate = useMemo(
    () => computeCanvasLoadEstimate(draft.width, draft.height),
    [draft.width, draft.height]
  );

  const displayWidthMm = useMemo(
    () =>
      isPhysicalPreset && draft.baseWidthMm
        ? draft.baseWidthMm
        : pixelsToMm(draft.width, draft.dpi),
    [isPhysicalPreset, draft.baseWidthMm, draft.width, draft.dpi]
  );
  const displayHeightMm = useMemo(
    () =>
      isPhysicalPreset && draft.baseHeightMm
        ? draft.baseHeightMm
        : pixelsToMm(draft.height, draft.dpi),
    [isPhysicalPreset, draft.baseHeightMm, draft.height, draft.dpi]
  );

  const handleSelectPreset = (preset: SketchbookSizePreset) => {
    if (preset.id === 'device') {
      const keepScale =
        draft.resolutionScale > 0 && draft.resolutionScale <= 3
          ? draft.resolutionScale
          : 1;
      const scaled = computeScaledDevicePageSize(
        viewportWidth,
        viewportHeight,
        keepScale
      );
      onChange({
        sizePreset: 'device',
        width: scaled.width,
        height: scaled.height,
        dpi: clampDpi(Math.round(DEFAULT_SCREEN_DPI * scaled.effectiveScale)),
        resolutionScale: keepScale,
        wasClamped: scaled.wasClamped,
        baseWidth: scaled.baseWidth,
        baseHeight: scaled.baseHeight,
      });
      return;
    }

    if (preset.kind === 'physical' && preset.widthMm && preset.heightMm) {
      const nextDpi = isPhysicalPreset ? draft.dpi : DEFAULT_PRINT_DPI;
      const computed = computePhysicalPageSize(
        preset.widthMm,
        preset.heightMm,
        nextDpi
      );
      const base300W = mmToPixels(preset.widthMm, DEFAULT_PRINT_DPI);
      const base300H = mmToPixels(preset.heightMm, DEFAULT_PRINT_DPI);
      onChange({
        sizePreset: preset.id,
        width: computed.width,
        height: computed.height,
        dpi: computed.effectiveDpi,
        resolutionScale:
          Math.round((computed.effectiveDpi / DEFAULT_PRINT_DPI) * 100) / 100,
        wasClamped: computed.wasClamped,
        baseWidth: base300W,
        baseHeight: base300H,
        baseWidthMm: preset.widthMm,
        baseHeightMm: preset.heightMm,
      });
      return;
    }

    // Screen / ratio preset (16:9, square)
    const keepScale =
      !isPhysicalPreset && draft.resolutionScale > 0 && draft.resolutionScale <= 3
        ? draft.resolutionScale
        : 1;
    const fitted = fitDimensionsWithinLimits(
      preset.width * keepScale,
      preset.height * keepScale,
      MIN_PAGE_DIM,
      MAX_PAGE_DIM
    );
    const effScale = fitted.width / Math.max(1, preset.width);
    onChange({
      sizePreset: preset.id,
      width: fitted.width,
      height: fitted.height,
      dpi: clampDpi(Math.round(DEFAULT_SCREEN_DPI * effScale)),
      resolutionScale: keepScale,
      wasClamped: fitted.wasClamped,
      baseWidth: preset.width,
      baseHeight: preset.height,
    });
  };

  const handleSelectMultiplier = (mult: number) => {
    if (draft.sizePreset === 'device') {
      const scaled = computeScaledDevicePageSize(
        viewportWidth,
        viewportHeight,
        mult
      );
      onChange({
        ...draft,
        sizePreset: 'device',
        width: scaled.width,
        height: scaled.height,
        dpi: clampDpi(Math.round(DEFAULT_SCREEN_DPI * scaled.effectiveScale)),
        resolutionScale: mult,
        wasClamped: scaled.wasClamped,
        baseWidth: scaled.baseWidth,
        baseHeight: scaled.baseHeight,
      });
      return;
    }

    if (isPhysicalPreset && draft.baseWidthMm && draft.baseHeightMm) {
      const targetDpi = clampDpi(Math.round(DEFAULT_PRINT_DPI * mult));
      const computed = computePhysicalPageSize(
        draft.baseWidthMm,
        draft.baseHeightMm,
        targetDpi
      );
      onChange({
        ...draft,
        width: computed.width,
        height: computed.height,
        dpi: computed.effectiveDpi,
        resolutionScale: mult,
        wasClamped: computed.wasClamped,
      });
      return;
    }

    const fitted = fitDimensionsWithinLimits(
      draft.baseWidth * mult,
      draft.baseHeight * mult,
      MIN_PAGE_DIM,
      MAX_PAGE_DIM
    );
    const prevScale = Math.max(0.25, draft.resolutionScale || 1);
    const baseDpi = draft.dpi / prevScale;
    const effScale = fitted.width / Math.max(1, draft.baseWidth);
    onChange({
      ...draft,
      width: fitted.width,
      height: fitted.height,
      dpi: clampDpi(Math.round(baseDpi * effScale)),
      resolutionScale: mult,
      wasClamped: fitted.wasClamped,
    });
  };

  const handleChangeDpi = (rawDpi: number) => {
    const nextDpi = clampDpi(rawDpi);
    if (isPhysicalPreset && draft.baseWidthMm && draft.baseHeightMm) {
      const computed = computePhysicalPageSize(
        draft.baseWidthMm,
        draft.baseHeightMm,
        nextDpi
      );
      onChange({
        ...draft,
        width: computed.width,
        height: computed.height,
        dpi: computed.effectiveDpi,
        resolutionScale:
          Math.round((computed.effectiveDpi / DEFAULT_PRINT_DPI) * 100) / 100,
        wasClamped: computed.wasClamped,
      });
      return;
    }

    if (unit === 'mm') {
      const curWMm = pixelsToMm(draft.width, draft.dpi);
      const curHMm = pixelsToMm(draft.height, draft.dpi);
      const computed = computePhysicalPageSize(curWMm, curHMm, nextDpi);
      onChange({
        ...draft,
        sizePreset: draft.sizePreset === 'device' ? 'device' : 'custom',
        width: computed.width,
        height: computed.height,
        dpi: computed.effectiveDpi,
        wasClamped: computed.wasClamped,
      });
      return;
    }

    // In px mode on screen/custom presets, DPI updates print metadata & physical mm readout cleanly
    onChange({
      ...draft,
      dpi: nextDpi,
    });
  };

  const handleManualDimensionChange = (axis: 'w' | 'h', rawValue: number) => {
    if (!Number.isFinite(rawValue) || rawValue <= 0) return;

    if (unit === 'mm') {
      const curWMm = displayWidthMm;
      const curHMm = displayHeightMm;
      const aspect = Math.max(0.1, curWMm / Math.max(1, curHMm));
      const nextWMm =
        axis === 'w'
          ? Math.max(20, rawValue)
          : lockAspect
            ? Math.max(20, Math.round(rawValue * aspect * 10) / 10)
            : curWMm;
      const nextHMm =
        axis === 'h'
          ? Math.max(20, rawValue)
          : lockAspect
            ? Math.max(20, Math.round((rawValue / aspect) * 10) / 10)
            : curHMm;
      const computed = computePhysicalPageSize(nextWMm, nextHMm, draft.dpi);
      onChange({
        sizePreset: 'custom',
        width: computed.width,
        height: computed.height,
        dpi: computed.effectiveDpi,
        resolutionScale: 1,
        wasClamped: computed.wasClamped,
        baseWidth: computed.width,
        baseHeight: computed.height,
        baseWidthMm: nextWMm,
        baseHeightMm: nextHMm,
      });
      return;
    }

    const aspect = Math.max(0.1, draft.width / Math.max(1, draft.height));
    const nextRawW =
      axis === 'w'
        ? rawValue
        : lockAspect
          ? Math.round(rawValue * aspect)
          : draft.width;
    const nextRawH =
      axis === 'h'
        ? rawValue
        : lockAspect
          ? Math.round(rawValue / aspect)
          : draft.height;
    const fitted = fitDimensionsWithinLimits(
      nextRawW,
      nextRawH,
      MIN_PAGE_DIM,
      MAX_PAGE_DIM
    );
    onChange({
      sizePreset: 'custom',
      width: fitted.width,
      height: fitted.height,
      dpi: draft.dpi,
      resolutionScale: 1,
      wasClamped: fitted.wasClamped,
      baseWidth: fitted.width,
      baseHeight: fitted.height,
    });
  };

  const handleSwapOrientation = () => {
    onChange({
      ...draft,
      sizePreset:
        draft.sizePreset === 'device' ? 'custom' : draft.sizePreset,
      width: draft.height,
      height: draft.width,
      baseWidth: draft.baseHeight,
      baseHeight: draft.baseWidth,
      baseWidthMm: draft.baseHeightMm,
      baseHeightMm: draft.baseWidthMm,
    });
  };

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      {/* 1. Base Paper / Screen Presets */}
      <div>
        <span className="block text-[11px] font-medium text-zinc-500 mb-1.5">
          基準サイズ
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          {presets.map((preset) => {
            const active = draft.sizePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset)}
                className={`min-h-[46px] px-2.5 py-1.5 rounded-xl border text-left transition-colors ${
                  active
                    ? 'border-zinc-900 bg-zinc-900 text-white'
                    : 'border-zinc-200 bg-zinc-50/70 text-zinc-800 hover:bg-zinc-100'
                }`}
              >
                <div className="text-xs font-semibold leading-tight truncate">
                  {preset.label}
                </div>
                <div
                  className={`font-mono text-[10px] tabular-nums mt-0.5 truncate ${
                    active ? 'text-zinc-300' : 'text-zinc-500'
                  }`}
                >
                  {preset.id === 'device'
                    ? `${preset.width}×${preset.height} · 全面`
                    : preset.subLabel}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Quick Resolution Multiplier (1x / 1.5x / 2x / 3x) */}
      <div>
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="text-[11px] font-medium text-zinc-500">
            {scaleSectionLabel}
          </span>
          <span className="font-mono text-[10px] tabular-nums text-zinc-400 whitespace-nowrap">
            上限 {MAX_PAGE_DIM}px
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-zinc-100">
          {RESOLUTION_SCALE_OPTIONS.map((mult) => {
            const active = Math.abs(draft.resolutionScale - mult) < 0.03;
            const sub =
              mult === 1
                ? '標準'
                : mult === 1.5
                  ? '高精細'
                  : mult === 2
                    ? '2倍'
                    : '3倍';
            return (
              <button
                key={mult}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectMultiplier(mult)}
                className={`min-h-[40px] flex flex-col items-center justify-center rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-zinc-900 text-white shadow-xs'
                    : 'text-zinc-700 hover:text-zinc-900 hover:bg-white/80'
                }`}
              >
                <span className="font-mono text-xs font-semibold tabular-nums leading-none">
                  {mult}x
                </span>
                <span
                  className={`text-[9px] mt-0.5 leading-none ${
                    active ? 'text-zinc-300' : 'text-zinc-500'
                  }`}
                >
                  {sub}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Resolution (DPI) Selector */}
      <div>
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="text-[11px] font-medium text-zinc-500">
            解像度 (DPI)
          </span>
          <span className="text-[10px] text-zinc-400">
            {isPhysicalPreset || unit === 'mm'
              ? 'DPI変更でピクセル数を自動計算'
              : 'PNG書き出し解像度に反映'}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="flex-1 grid grid-cols-5 gap-1 p-1 rounded-xl bg-zinc-100">
            {DPI_PRESETS.map((presetDpi) => {
              const active = draft.dpi === presetDpi;
              return (
                <button
                  key={presetDpi}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleChangeDpi(presetDpi)}
                  className={`min-h-[36px] flex items-center justify-center rounded-lg font-mono text-[11px] font-semibold tabular-nums transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-zinc-900 text-white shadow-xs'
                      : 'text-zinc-600 hover:text-zinc-900 hover:bg-white/80'
                  }`}
                >
                  {presetDpi}
                </button>
              );
            })}
          </div>
          <input
            type="number"
            min={MIN_DPI}
            max={MAX_DPI}
            value={draft.dpi}
            onChange={(e) => {
              const val = Number(e.target.value);
              if (Number.isFinite(val) && val >= MIN_DPI) {
                handleChangeDpi(val);
              }
            }}
            aria-label="カスタムDPI"
            title="解像度 (72〜600 dpi)"
            className="w-[62px] min-h-[40px] rounded-xl border border-zinc-200 bg-white px-2 text-center font-mono text-xs tabular-nums text-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900 shrink-0"
          />
        </div>
      </div>

      {/* 4. Dimensions (px / mm) + Aspect Lock + Swap */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-zinc-500">
            キャンバス寸法
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setLockAspect((v) => !v)}
              aria-pressed={lockAspect}
              title={lockAspect ? '縦横比ロック中' : '縦横比ロック解除中'}
              className={`min-h-[28px] px-2 flex items-center gap-1 rounded-lg text-[10px] font-medium transition-colors whitespace-nowrap ${
                lockAspect
                  ? 'bg-zinc-200/80 text-zinc-900'
                  : 'text-zinc-500 hover:bg-zinc-100'
              }`}
            >
              {lockAspect ? (
                <Lock className="w-3 h-3 shrink-0" />
              ) : (
                <Unlock className="w-3 h-3 shrink-0" />
              )}
              <span>比率固定</span>
            </button>
            <div className="flex items-center p-0.5 rounded-lg bg-zinc-100">
              {(['px', 'mm'] as const).map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() => setUnit(u)}
                  className={`px-2 py-0.5 rounded-md font-mono text-[10px] font-semibold transition-colors ${
                    unit === u
                      ? 'bg-white text-zinc-900 shadow-xs'
                      : 'text-zinc-500 hover:text-zinc-900'
                  }`}
                >
                  {u}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-end gap-1.5">
          <div className="flex-1">
            <label className="block text-[10px] font-medium text-zinc-500 mb-1">
              幅 ({unit})
            </label>
            <input
              type="number"
              min={unit === 'px' ? MIN_PAGE_DIM : 20}
              max={unit === 'px' ? MAX_PAGE_DIM : 2000}
              step={unit === 'px' ? 1 : 0.5}
              value={unit === 'px' ? draft.width : displayWidthMm}
              onChange={(e) =>
                handleManualDimensionChange('w', Number(e.target.value))
              }
              className="w-full min-h-[40px] rounded-xl border border-zinc-200 bg-white px-2.5 font-mono text-xs tabular-nums text-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900"
            />
          </div>
          <button
            type="button"
            onClick={handleSwapOrientation}
            title="縦横を入れ替え"
            aria-label="縦横を入れ替え"
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 shrink-0 transition-colors"
          >
            <ArrowLeftRight className="w-4 h-4" />
          </button>
          <div className="flex-1">
            <label className="block text-[10px] font-medium text-zinc-500 mb-1">
              高さ ({unit})
            </label>
            <input
              type="number"
              min={unit === 'px' ? MIN_PAGE_DIM : 20}
              max={unit === 'px' ? MAX_PAGE_DIM : 2000}
              step={unit === 'px' ? 1 : 0.5}
              value={unit === 'px' ? draft.height : displayHeightMm}
              onChange={(e) =>
                handleManualDimensionChange('h', Number(e.target.value))
              }
              className="w-full min-h-[40px] rounded-xl border border-zinc-200 bg-white px-2.5 font-mono text-xs tabular-nums text-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900"
            />
          </div>
        </div>
      </div>

      {/* 5. Unboxed Quiet Output Metadata & Stability Advisories */}
      <div className="pt-2 border-t border-zinc-100 space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[11px] tabular-nums text-zinc-700">
          <span className="font-semibold text-zinc-900">
            {draft.width} × {draft.height} px
          </span>
          <span aria-hidden="true" className="text-zinc-300">
            ·
          </span>
          <span>{loadEstimate.megapixels.toFixed(1)} MP</span>
          <span aria-hidden="true" className="text-zinc-300">
            ·
          </span>
          <span>約 {loadEstimate.estMbPerFullLayer} MB/層</span>
          <span aria-hidden="true" className="text-zinc-300">
            ·
          </span>
          <span>{draft.dpi} dpi</span>
        </div>

        <p className="text-[11px] font-mono tabular-nums text-zinc-500">
          印刷サイズ目安 {displayWidthMm} × {displayHeightMm} mm
          {draft.sizePreset === 'device' ? ' · 画面へ全面フィット表示' : ''}
        </p>

        {draft.wasClamped && (
          <p className="flex items-start gap-1.5 text-[11px] text-amber-700 leading-snug">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>
              タブレット安定動作のため長辺上限 {MAX_PAGE_DIM}px に縦横比維持で調整しました。
            </span>
          </p>
        )}

        {loadEstimate.level === 'heavy' && (
          <p className="flex items-start gap-1.5 text-[11px] text-amber-700 leading-snug">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>
              高解像度キャンバスです。タブレットではレイヤー数を{' '}
              {loadEstimate.recommendedMaxLayersTouch} 層以内に抑えると快適です。
            </span>
          </p>
        )}
      </div>
    </div>
  );
};
