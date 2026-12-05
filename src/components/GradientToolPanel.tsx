import React, {useMemo, useRef, useState} from 'react';
import {
  ArrowLeftRight,
  BookmarkPlus,
  Circle,
  Compass,
  Equal,
  Layers,
  Maximize2,
  MoveRight,
  PaintBucket,
  Pipette,
  Trash2,
} from 'lucide-react';
import {
  BUILTIN_GRADIENT_TEMPLATES,
  CustomGradientPreset,
  DYNAMIC_GRADIENT_TEMPLATES,
  DynamicGradientTemplateId,
  GradientRegionReference,
  GradientScope,
  GradientSettings,
  GradientShape,
  MAX_GRADIENT_STOPS,
  MIN_GRADIENT_STOPS,
  buildDynamicTemplateStops,
  buildGradientCssBackground,
  cloneGradientStops,
  distributeGradientStopsEvenly,
  generateGradientStopId,
  instantiateTemplateStops,
  normalizeHexColor,
  reverseGradientStops,
  sampleGradientAtOffset,
  sortGradientStops,
} from '../types/gradient';
import {AppMode} from '../types/sketchbook';
import {clamp} from '../engine/cameraMath';

interface GradientToolPanelProps {
  appMode: AppMode;
  settings: GradientSettings;
  foregroundColor: string;
  hasActiveSelection: boolean;
  customPresets: readonly CustomGradientPreset[];
  onUpdateSettings: (patch: Partial<GradientSettings>) => void;
  onSaveCustomPreset: (name: string) => void;
  onDeleteCustomPreset: (presetId: string) => void;
}

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, #e4e4e7 25%, transparent 25%), linear-gradient(-45deg, #e4e4e7 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e4e4e7 75%), linear-gradient(-45deg, transparent 75%, #e4e4e7 75%)',
  backgroundSize: '10px 10px',
  backgroundPosition: '0 0, 0 5px, 5px -5px, -5px 0px',
};

const SHAPE_OPTIONS: ReadonlyArray<{
  id: GradientShape;
  label: string;
  icon: React.FC<{className?: string}>;
}> = [
  {id: 'linear', label: '線形', icon: MoveRight},
  {id: 'radial', label: '放射状', icon: Circle},
  {id: 'conic', label: '角度', icon: Compass},
];

export const GradientToolPanel: React.FC<GradientToolPanelProps> = ({
  appMode,
  settings,
  foregroundColor,
  hasActiveSelection,
  customPresets,
  onUpdateSettings,
  onSaveCustomPreset,
  onDeleteCustomPreset,
}) => {
  const [activeTab, setActiveTab] = useState<'templates' | 'custom'>(
    'templates'
  );
  const [selectedStopId, setSelectedStopId] = useState<string>(
    () => settings.stops[0]?.id ?? ''
  );
  const [presetNameInput, setPresetNameInput] = useState('');
  const barRef = useRef<HTMLDivElement | null>(null);
  const draggingStopRef = useRef<{stopId: string; pointerId: number} | null>(
    null
  );

  const sortedStops = useMemo(
    () => sortGradientStops(settings.stops),
    [settings.stops]
  );

  const activeStop =
    sortedStops.find((s) => s.id === selectedStopId) ?? sortedStops[0] ?? null;

  const liveBarGradientCss = useMemo(
    () =>
      buildGradientCssBackground(sortedStops, {
        shape: 'linear',
        masterOpacity: 1,
      }),
    [sortedStops]
  );

  const updateStopById = (
    stopId: string,
    patch: Partial<{offset: number; color: string; opacity: number}>
  ) => {
    const nextStops = settings.stops.map((s) =>
      s.id === stopId
        ? {
            ...s,
            ...(patch.offset !== undefined
              ? {offset: Number(clamp(patch.offset, 0, 1).toFixed(4))}
              : {}),
            ...(patch.color !== undefined
              ? {color: normalizeHexColor(patch.color, s.color)}
              : {}),
            ...(patch.opacity !== undefined
              ? {opacity: Number(clamp(patch.opacity, 0, 1).toFixed(3))}
              : {}),
          }
        : s
    );
    onUpdateSettings({
      stops: sortGradientStops(nextStops),
      activePresetId: null,
      dynamicTemplateId: null,
    });
  };

  const handleSelectDynamicTemplate = (id: DynamicGradientTemplateId) => {
    const stops = buildDynamicTemplateStops(id, foregroundColor);
    setSelectedStopId(stops[0]?.id ?? '');
    onUpdateSettings({
      stops,
      activePresetId: id,
      dynamicTemplateId: id,
    });
  };

  const handleSelectBuiltInTemplate = (
    tpl: (typeof BUILTIN_GRADIENT_TEMPLATES)[number]
  ) => {
    const stops = instantiateTemplateStops(tpl);
    setSelectedStopId(stops[0]?.id ?? '');
    onUpdateSettings({
      stops,
      activePresetId: tpl.id,
      dynamicTemplateId: null,
      ...(tpl.defaultShape ? {shape: tpl.defaultShape} : {}),
    });
  };

  const handleSelectCustomPreset = (preset: CustomGradientPreset) => {
    const stops = cloneGradientStops(preset.stops);
    setSelectedStopId(stops[0]?.id ?? '');
    onUpdateSettings({
      stops,
      activePresetId: preset.id,
      dynamicTemplateId: null,
      ...(preset.defaultShape ? {shape: preset.defaultShape} : {}),
    });
  };

  const handleBarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingStopRef.current) return;
    if (settings.stops.length >= MAX_GRADIENT_STOPS) return;
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const rawOffset = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const sampled = sampleGradientAtOffset(settings.stops, rawOffset);
    const newStop = {
      id: generateGradientStopId(),
      offset: Number(rawOffset.toFixed(4)),
      color: sampled.color,
      opacity: sampled.opacity,
    };
    const nextStops = sortGradientStops([...settings.stops, newStop]);
    setSelectedStopId(newStop.id);
    onUpdateSettings({
      stops: nextStops,
      activePresetId: null,
      dynamicTemplateId: null,
    });
  };

  const handleStopThumbPointerDown = (
    stopId: string,
    e: React.PointerEvent<HTMLButtonElement>
  ) => {
    e.stopPropagation();
    setSelectedStopId(stopId);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic capture failures
    }
    draggingStopRef.current = {stopId, pointerId: e.pointerId};
  };

  const handleStopThumbPointerMove = (
    e: React.PointerEvent<HTMLButtonElement>
  ) => {
    const drag = draggingStopRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const nextOffset = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    updateStopById(drag.stopId, {offset: nextOffset});
  };

  const handleStopThumbPointerUp = (
    e: React.PointerEvent<HTMLButtonElement>
  ) => {
    const drag = draggingStopRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    draggingStopRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore release errors
    }
  };

  const handleDeleteActiveStop = () => {
    if (!activeStop || settings.stops.length <= MIN_GRADIENT_STOPS) return;
    const remaining = settings.stops.filter((s) => s.id !== activeStop.id);
    setSelectedStopId(remaining[0]?.id ?? '');
    onUpdateSettings({
      stops: sortGradientStops(remaining),
      activePresetId: null,
      dynamicTemplateId: null,
    });
  };

  const handleReverseStops = () => {
    onUpdateSettings({
      stops: reverseGradientStops(settings.stops),
      activePresetId: null,
      dynamicTemplateId: null,
    });
  };

  const handleDistributeStops = () => {
    onUpdateSettings({
      stops: distributeGradientStopsEvenly(settings.stops),
      activePresetId: null,
      dynamicTemplateId: null,
    });
  };

  const handleSubmitSavePreset = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveCustomPreset(presetNameInput.trim());
    setPresetNameInput('');
  };

  const areaScopeLabel = appMode === 'sketchbook' ? '用紙全体' : '画面全体';

  return (
    <div className="space-y-3">
      {/* Shape Selector (Linear / Radial / Conic) */}
      <div>
        <span className="block text-[11px] font-medium text-zinc-500 mb-1.5">
          グラデーション形状
        </span>
        <div className="grid grid-cols-3 gap-1.5">
          {SHAPE_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = settings.shape === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onUpdateSettings({shape: opt.id})}
                className={`min-h-[38px] flex items-center justify-center gap-1.5 px-2 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-zinc-900 text-white border-zinc-900'
                    : 'bg-zinc-50 text-zinc-700 border-zinc-200/80 hover:bg-zinc-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scope Selector (Auto Selection / Whole Area / Closed Region) */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-zinc-500">
            適用範囲
          </span>
          {hasActiveSelection && (
            <span className="text-[11px] font-medium text-zinc-900">
              選択範囲を優先中
            </span>
          )}
        </div>

        {hasActiveSelection ? (
          <div className="px-3 py-2 rounded-xl border border-zinc-200 bg-zinc-50 text-[11px] text-zinc-700 leading-snug">
            現在の選択範囲内に自動でクリップして描画します。
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  {
                    id: 'area' as GradientScope,
                    label: areaScopeLabel,
                    icon: Maximize2,
                  },
                  {
                    id: 'region' as GradientScope,
                    label: '閉じた領域',
                    icon: PaintBucket,
                  },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = settings.scope === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onUpdateSettings({scope: item.id})}
                    className={`min-h-[38px] flex items-center justify-center gap-1.5 px-2.5 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-zinc-900 text-white border-zinc-900'
                        : 'bg-zinc-50 text-zinc-700 border-zinc-200/80 hover:bg-zinc-100'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            {settings.scope === 'region' && (
              <div className="pt-1 space-y-2 border-t border-zinc-100">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-zinc-500 flex items-center gap-1 whitespace-nowrap">
                    <Layers className="w-3 h-3 shrink-0" />
                    境界参照
                  </span>
                  <div className="grid grid-cols-2 gap-1 bg-zinc-100 p-0.5 rounded-lg">
                    {(
                      [
                        {
                          id: 'all' as GradientRegionReference,
                          label: '全表示',
                        },
                        {
                          id: 'active' as GradientRegionReference,
                          label: '現在のみ',
                        },
                      ] as const
                    ).map((refOpt) => {
                      const active = settings.regionReference === refOpt.id;
                      return (
                        <button
                          key={refOpt.id}
                          type="button"
                          onClick={() =>
                            onUpdateSettings({regionReference: refOpt.id})
                          }
                          className={`min-h-[28px] px-2.5 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-white text-zinc-900 shadow-xs'
                              : 'text-zinc-600 hover:text-zinc-900'
                          }`}
                        >
                          {refOpt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="text-zinc-600">色の許容値</span>
                    <span className="font-mono tabular-nums text-zinc-900">
                      {settings.regionTolerance}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={90}
                    value={settings.regionTolerance}
                    onChange={(e) =>
                      onUpdateSettings({
                        regionTolerance: Number(e.target.value),
                      })
                    }
                    className="studio-slider w-full"
                    aria-label="閉じた領域の色の許容値"
                  />
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Master Opacity + Quick Angle Snap / Reverse */}
      <div className="space-y-2 pt-2 border-t border-zinc-100">
        <div>
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="text-zinc-600">全体の不透明度</span>
            <span className="font-mono tabular-nums text-zinc-900 font-medium">
              {Math.round(settings.opacity * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={5}
            max={100}
            value={Math.round(settings.opacity * 100)}
            onChange={(e) =>
              onUpdateSettings({opacity: Number(e.target.value) / 100})
            }
            className="studio-slider w-full"
            aria-label="グラデーション全体の不透明度"
          />
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() =>
              onUpdateSettings({angleSnap15: !settings.angleSnap15})
            }
            className={`min-h-[34px] px-2.5 rounded-xl border text-[11px] font-medium transition-colors flex items-center justify-between whitespace-nowrap ${
              settings.angleSnap15
                ? 'bg-zinc-900 text-white border-zinc-900'
                : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-100'
            }`}
          >
            <span>15°スナップ</span>
            <span className="font-mono">
              {settings.angleSnap15 ? 'ON' : 'OFF'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleReverseStops}
            className="min-h-[34px] px-2.5 rounded-xl border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
            <span>配色を反転</span>
          </button>
        </div>
      </div>

      {/* Templates vs Custom Editor Mode Switcher */}
      <div className="pt-2 border-t border-zinc-100 space-y-2.5">
        <div className="grid grid-cols-2 gap-1 p-1 bg-zinc-100 rounded-xl">
          <button
            type="button"
            onClick={() => setActiveTab('templates')}
            className={`min-h-[34px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'templates'
                ? 'bg-white text-zinc-900 shadow-xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            テンプレート
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('custom')}
            className={`min-h-[34px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'custom'
                ? 'bg-white text-zinc-900 shadow-xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            カスタム編集
          </button>
        </div>

        {activeTab === 'templates' ? (
          <div className="space-y-3">
            {/* Dynamic Foreground-Synced Templates */}
            <div>
              <span className="block text-[11px] font-medium text-zinc-500 mb-1.5">
                描画色に連動
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {DYNAMIC_GRADIENT_TEMPLATES.map((tpl) => {
                  const previewStops = buildDynamicTemplateStops(
                    tpl.id,
                    foregroundColor
                  );
                  const active = settings.dynamicTemplateId === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => handleSelectDynamicTemplate(tpl.id)}
                      className={`group flex flex-col gap-1 p-1.5 rounded-xl border text-left transition-colors ${
                        active
                          ? 'border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900'
                          : 'border-zinc-200/80 bg-white hover:bg-zinc-50'
                      }`}
                    >
                      <div
                        className="w-full h-5 rounded-md overflow-hidden border border-zinc-200/80"
                        style={CHECKERBOARD_STYLE}
                      >
                        <div
                          className="w-full h-full"
                          style={{
                            background: buildGradientCssBackground(
                              previewStops,
                              {shape: 'linear'}
                            ),
                          }}
                        />
                      </div>
                      <span className="text-[10px] font-medium text-zinc-700 truncate">
                        {tpl.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Built-in Studio Templates */}
            <div>
              <span className="block text-[11px] font-medium text-zinc-500 mb-1.5">
                標準テンプレート
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {BUILTIN_GRADIENT_TEMPLATES.map((tpl) => {
                  const active = settings.activePresetId === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => handleSelectBuiltInTemplate(tpl)}
                      className={`group flex flex-col gap-1 p-1.5 rounded-xl border text-left transition-colors ${
                        active
                          ? 'border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900'
                          : 'border-zinc-200/80 bg-white hover:bg-zinc-50'
                      }`}
                    >
                      <div
                        className="w-full h-5 rounded-md overflow-hidden border border-zinc-200/80"
                        style={CHECKERBOARD_STYLE}
                      >
                        <div
                          className="w-full h-full"
                          style={{
                            background: buildGradientCssBackground(
                              tpl.stops.map((s, i) => ({
                                id: `${tpl.id}-${i}`,
                                ...s,
                              })),
                              {shape: 'linear'}
                            ),
                          }}
                        />
                      </div>
                      <span className="text-[10px] font-medium text-zinc-700 truncate">
                        {tpl.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Saved My Presets */}
            <div className="pt-2 border-t border-zinc-100">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-medium text-zinc-500">
                  マイプリセット
                </span>
                <span className="text-[11px] font-mono tabular-nums text-zinc-400">
                  {customPresets.length} 件
                </span>
              </div>

              {customPresets.length === 0 ? (
                <p className="text-[11px] text-zinc-400 py-1.5">
                  「カスタム編集」で作成した配色を保存できます。
                </p>
              ) : (
                <div className="space-y-1.5">
                  {customPresets.map((preset) => {
                    const active = settings.activePresetId === preset.id;
                    return (
                      <div
                        key={preset.id}
                        className={`flex items-center gap-1.5 p-1.5 rounded-xl border transition-colors ${
                          active
                            ? 'border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900'
                            : 'border-zinc-200/80 bg-white hover:bg-zinc-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectCustomPreset(preset)}
                          className="flex-1 min-w-0 flex items-center gap-2 text-left min-h-[32px]"
                        >
                          <div
                            className="w-12 h-6 rounded-md overflow-hidden border border-zinc-200/80 shrink-0"
                            style={CHECKERBOARD_STYLE}
                          >
                            <div
                              className="w-full h-full"
                              style={{
                                background: buildGradientCssBackground(
                                  preset.stops,
                                  {shape: 'linear'}
                                ),
                              }}
                            />
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-800 truncate">
                              {preset.name}
                            </div>
                            <div className="text-[10px] font-mono tabular-nums text-zinc-400">
                              {preset.stops.length}色
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteCustomPreset(preset.id)}
                          aria-label={`${preset.name} を削除`}
                          title="削除"
                          className="w-8 h-8 flex items-center justify-center rounded-lg text-zinc-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Custom Multi-Stop Editor */
          <div className="space-y-3">
            <div>
              <div className="flex items-center justify-between text-[11px] mb-1.5">
                <span className="text-zinc-500">
                  バーをタップで色を追加（ドラッグで移動）
                </span>
                <span className="font-mono tabular-nums text-zinc-500">
                  {sortedStops.length}/{MAX_GRADIENT_STOPS}
                </span>
              </div>

              {/* Interactive Gradient Stop Bar */}
              <div className="relative pt-1 pb-6 select-none">
                <div
                  ref={barRef}
                  onPointerDown={handleBarPointerDown}
                  className="relative w-full h-9 rounded-xl overflow-hidden border border-zinc-300/90 cursor-crosshair"
                  style={CHECKERBOARD_STYLE}
                >
                  <div
                    className="w-full h-full"
                    style={{background: liveBarGradientCss}}
                  />
                </div>

                {/* Draggable Stop Thumbs */}
                <div className="relative w-full h-0">
                  {sortedStops.map((stop) => {
                    const isSelected = activeStop?.id === stop.id;
                    return (
                      <button
                        key={stop.id}
                        type="button"
                        onPointerDown={(e) =>
                          handleStopThumbPointerDown(stop.id, e)
                        }
                        onPointerMove={handleStopThumbPointerMove}
                        onPointerUp={handleStopThumbPointerUp}
                        onPointerCancel={handleStopThumbPointerUp}
                        style={{left: `${stop.offset * 100}%`}}
                        aria-label={`カラーストップ ${Math.round(stop.offset * 100)}%`}
                        className={`absolute top-1 -translate-x-1/2 w-6 h-6 flex items-center justify-center rounded-full touch-none transition-transform ${
                          isSelected ? 'z-20 scale-110' : 'z-10'
                        }`}
                      >
                        <span
                          className={`w-4 h-4 rounded-full border-2 shadow-sm ${
                            isSelected
                              ? 'border-zinc-900 ring-2 ring-zinc-900/20'
                              : 'border-white ring-1 ring-zinc-400'
                          }`}
                          style={{backgroundColor: stop.color}}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Selected Stop Inspector */}
            {activeStop && (
              <div className="space-y-2.5 p-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50/70">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <label className="relative w-9 h-9 rounded-lg border border-zinc-300 overflow-hidden shrink-0 cursor-pointer">
                      <input
                        type="color"
                        value={activeStop.color}
                        onChange={(e) =>
                          updateStopById(activeStop.id, {color: e.target.value})
                        }
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                        aria-label="ストップの色を選択"
                      />
                      <span
                        className="block w-full h-full"
                        style={{backgroundColor: activeStop.color}}
                      />
                    </label>
                    <div className="min-w-0">
                      <div className="text-[10px] text-zinc-500">
                        選択中の色
                      </div>
                      <div className="text-xs font-mono uppercase text-zinc-900">
                        {activeStop.color}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      updateStopById(activeStop.id, {color: foregroundColor})
                    }
                    className="min-h-[34px] px-2.5 rounded-lg border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    title="現在の描画色をこのストップに適用"
                  >
                    <Pipette className="w-3.5 h-3.5 shrink-0" />
                    <span>描画色</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="text-zinc-600">位置</span>
                      <span className="font-mono tabular-nums text-zinc-900">
                        {Math.round(activeStop.offset * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(activeStop.offset * 100)}
                      onChange={(e) =>
                        updateStopById(activeStop.id, {
                          offset: Number(e.target.value) / 100,
                        })
                      }
                      className="studio-slider w-full"
                      aria-label="ストップ位置"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="text-zinc-600">不透明度</span>
                      <span className="font-mono tabular-nums text-zinc-900">
                        {Math.round(activeStop.opacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(activeStop.opacity * 100)}
                      onChange={(e) =>
                        updateStopById(activeStop.id, {
                          opacity: Number(e.target.value) / 100,
                        })
                      }
                      className="studio-slider w-full"
                      aria-label="ストップ不透明度"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={handleReverseStops}
                    className="min-h-[32px] px-2 rounded-lg border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 flex items-center justify-center gap-1 whitespace-nowrap"
                  >
                    <ArrowLeftRight className="w-3 h-3 shrink-0" />
                    <span>反転</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDistributeStops}
                    className="min-h-[32px] px-2 rounded-lg border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 flex items-center justify-center gap-1 whitespace-nowrap"
                  >
                    <Equal className="w-3 h-3 shrink-0" />
                    <span>均等</span>
                  </button>
                  <button
                    type="button"
                    disabled={sortedStops.length <= MIN_GRADIENT_STOPS}
                    onClick={handleDeleteActiveStop}
                    className="min-h-[32px] px-2 rounded-lg border border-zinc-200 bg-white text-[11px] font-medium text-zinc-700 hover:bg-red-50 hover:text-red-600 hover:border-red-200 disabled:opacity-40 disabled:pointer-events-none flex items-center justify-center gap-1 whitespace-nowrap"
                  >
                    <Trash2 className="w-3 h-3 shrink-0" />
                    <span>削除</span>
                  </button>
                </div>
              </div>
            )}

            {/* Save Custom Gradient to My Presets */}
            <form
              onSubmit={handleSubmitSavePreset}
              className="flex items-center gap-1.5 pt-1"
            >
              <input
                type="text"
                maxLength={32}
                value={presetNameInput}
                onChange={(e) => setPresetNameInput(e.target.value)}
                placeholder="プリセット名（省略可）"
                className="flex-1 min-w-0 min-h-[38px] px-2.5 rounded-xl border border-zinc-200 bg-white text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-900"
              />
              <button
                type="submit"
                className="min-h-[38px] px-3 rounded-xl bg-zinc-900 text-white text-xs font-medium hover:bg-zinc-800 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <BookmarkPlus className="w-3.5 h-3.5 shrink-0" />
                <span>保存</span>
              </button>
            </form>
          </div>
        )}
      </div>

      <p className="text-[11px] text-zinc-400 leading-snug">
        キャンバスをドラッグして配置し、ハンドルで微調整してから「適用」を押してください。
      </p>
    </div>
  );
};
