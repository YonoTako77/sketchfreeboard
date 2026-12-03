import React, {useState} from 'react';
import {Check, Eye, EyeOff, Lock, LockOpen, Pencil, Trash2, X} from 'lucide-react';
import {CANVAS_BG_PRESETS, LayerConfig, LayerId} from '../types/board';

interface LayerPanelProps {
  layers: [LayerConfig, LayerConfig, LayerConfig, LayerConfig];
  activeLayerId: LayerId;
  backgroundColor: string;
  onSelectLayer: (id: LayerId) => void;
  onToggleVisibility: (id: LayerId) => void;
  onToggleLock: (id: LayerId) => void;
  onChangeOpacity: (id: LayerId, opacity: number) => void;
  onRenameLayer: (id: LayerId, newName: string) => void;
  onClearLayer: (id: LayerId) => void;
  onChangeBackgroundColor: (color: string) => void;
  onClose?: () => void;
}

export const LayerPanel: React.FC<LayerPanelProps> = ({
  layers,
  activeLayerId,
  backgroundColor,
  onSelectLayer,
  onToggleVisibility,
  onToggleLock,
  onChangeOpacity,
  onRenameLayer,
  onClearLayer,
  onChangeBackgroundColor,
  onClose,
}) => {
  const [editingId, setEditingId] = useState<LayerId | null>(null);
  const [draftName, setDraftName] = useState('');
  const [confirmClearId, setConfirmClearId] = useState<LayerId | null>(null);

  // Display top-to-bottom: Layer 4 -> Layer 3 -> Layer 2 -> Layer 1
  const orderedLayers = [...layers].reverse();
  const activeLayer =
    layers.find((l) => l.id === activeLayerId) ?? layers[0];

  const startEditing = (layer: LayerConfig) => {
    setEditingId(layer.id);
    setDraftName(layer.name);
  };

  const commitEdit = () => {
    if (!editingId) return;
    const trimmed = draftName.trim();
    if (trimmed.length > 0) {
      onRenameLayer(editingId, trimmed.slice(0, 24));
    }
    setEditingId(null);
  };

  return (
    <div className="w-[272px] sm:w-[288px] max-h-[calc(100dvh-148px)] overflow-y-auto rounded-2xl bg-white/95 backdrop-blur-md border border-zinc-200/90 shadow-xl shadow-zinc-900/8 p-4 text-zinc-900">
      <div className="flex items-center justify-between pb-3 border-b border-zinc-100">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-zinc-900">
            レイヤー
          </h2>
          <p className="text-[11px] text-zinc-500 mt-0.5">
            固定 4 層 · 名称変更のみ可能
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="レイヤーパネルを閉じる"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Fixed 4 layers stack (top to bottom) */}
      <div className="mt-2.5 flex flex-col gap-1.5">
        {orderedLayers.map((layer) => {
          const isActive = layer.id === activeLayerId;
          const isEditing = editingId === layer.id;

          return (
            <div
              key={layer.id}
              onClick={() => {
                if (!isEditing) onSelectLayer(layer.id);
              }}
              className={`group flex items-center gap-2 rounded-xl px-2.5 py-1.5 min-h-[46px] border transition-colors cursor-pointer ${
                isActive
                  ? 'bg-zinc-900 text-white border-zinc-900'
                  : 'bg-zinc-50/70 text-zinc-800 border-transparent hover:bg-zinc-100'
              }`}
            >
              {/* Fixed Layer Number */}
              <span
                className={`w-6 h-6 shrink-0 rounded-md flex items-center justify-center text-xs font-mono font-semibold tabular-nums ${
                  isActive
                    ? 'bg-white/15 text-white'
                    : 'bg-zinc-200/80 text-zinc-700'
                }`}
              >
                {layer.index}
              </span>

              {/* Layer Name or Inline Rename Input */}
              <div className="flex-1 min-w-0">
                {isEditing ? (
                  <div
                    className="flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="text"
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitEdit();
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      onBlur={commitEdit}
                      autoFocus
                      maxLength={24}
                      className="w-full rounded-md bg-white px-2 py-1 text-xs text-zinc-900 border border-zinc-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={commitEdit}
                      aria-label="名称を確定"
                      className="p-1 rounded-md bg-blue-600 text-white hover:bg-blue-700"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div
                    className="flex items-center gap-1.5 min-w-0"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      startEditing(layer);
                    }}
                  >
                    <span
                      className={`text-xs font-medium truncate ${
                        !layer.visible ? 'opacity-45 line-through' : ''
                      }`}
                    >
                      {layer.name}
                    </span>
                    <span
                      className={`text-[10px] font-mono tabular-nums shrink-0 ${
                        isActive ? 'text-zinc-300' : 'text-zinc-400'
                      }`}
                    >
                      {Math.round(layer.opacity * 100)}%
                    </span>
                  </div>
                )}
              </div>

              {/* Rename Trigger */}
              {!isEditing && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    startEditing(layer);
                  }}
                  aria-label={`${layer.name}の名称を変更`}
                  title="名称を変更"
                  className={`min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg transition-colors ${
                    isActive
                      ? 'text-zinc-300 hover:text-white hover:bg-white/10'
                      : 'text-zinc-400 hover:text-zinc-800 hover:bg-zinc-200/70'
                  }`}
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              )}

              {/* Lock Toggle */}
              {!isEditing && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleLock(layer.id);
                  }}
                  aria-label={
                    layer.locked
                      ? `${layer.name}のロックを解除`
                      : `${layer.name}をロック`
                  }
                  aria-pressed={Boolean(layer.locked)}
                  title={
                    layer.locked
                      ? 'ロック中（編集・複数選択の対象外）'
                      : 'タップでロック'
                  }
                  className={`min-w-[34px] min-h-[36px] flex items-center justify-center rounded-lg transition-colors ${
                    layer.locked
                      ? isActive
                        ? 'text-amber-300 bg-white/10 hover:bg-white/15'
                        : 'text-amber-700 bg-amber-50 hover:bg-amber-100'
                      : isActive
                        ? 'text-zinc-400 hover:text-white hover:bg-white/10'
                        : 'text-zinc-400 hover:text-zinc-800 hover:bg-zinc-200/70'
                  }`}
                >
                  {layer.locked ? (
                    <Lock className="w-3.5 h-3.5" />
                  ) : (
                    <LockOpen className="w-3.5 h-3.5" />
                  )}
                </button>
              )}

              {/* Visibility Toggle */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleVisibility(layer.id);
                }}
                aria-label={
                  layer.visible
                    ? `${layer.name}を非表示`
                    : `${layer.name}を表示`
                }
                title={layer.visible ? '表示中（タップで非表示）' : '非表示'}
                className={`min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg transition-colors ${
                  isActive
                    ? layer.visible
                      ? 'text-white hover:bg-white/10'
                      : 'text-zinc-400 hover:bg-white/10'
                    : layer.visible
                      ? 'text-zinc-700 hover:bg-zinc-200/70'
                      : 'text-zinc-400 hover:bg-zinc-200/70'
                }`}
              >
                {layer.visible ? (
                  <Eye className="w-4 h-4" />
                ) : (
                  <EyeOff className="w-4 h-4" />
                )}
              </button>
            </div>
          );
        })}
      </div>

      {/* Selected Layer Opacity & Clear Controls */}
      <div className="mt-3.5 pt-3 border-t border-zinc-100 space-y-3">
        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-zinc-600 font-medium truncate pr-2">
              {activeLayer.name} の不透明度
            </span>
            <span className="font-mono tabular-nums text-zinc-900 font-medium">
              {Math.round(activeLayer.opacity * 100)}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(activeLayer.opacity * 100)}
            onChange={(e) =>
              onChangeOpacity(activeLayer.id, Number(e.target.value) / 100)
            }
            className="studio-slider w-full"
            aria-label="選択レイヤーの不透明度"
          />
        </div>

        {confirmClearId === activeLayer.id && !activeLayer.locked ? (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2">
            <span className="text-[11px] font-medium text-red-700">
              描画をすべて消去しますか？
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmClearId(null)}
                className="px-2 py-1 text-[11px] font-medium text-zinc-700 rounded-md hover:bg-white transition-colors"
              >
                戻る
              </button>
              <button
                type="button"
                onClick={() => {
                  onClearLayer(activeLayer.id);
                  setConfirmClearId(null);
                }}
                className="px-2.5 py-1 text-[11px] font-semibold text-white bg-red-600 rounded-md hover:bg-red-700 transition-colors"
              >
                消去
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={Boolean(activeLayer.locked)}
            onClick={() => setConfirmClearId(activeLayer.id)}
            className={`w-full min-h-[38px] flex items-center justify-center gap-1.5 rounded-xl border text-xs font-medium transition-colors ${
              activeLayer.locked
                ? 'border-zinc-200 text-zinc-400 bg-zinc-50 cursor-not-allowed'
                : 'border-zinc-200 text-zinc-600 hover:text-red-600 hover:border-red-200 hover:bg-red-50/50'
            }`}
          >
            {activeLayer.locked ? (
              <>
                <Lock className="w-3.5 h-3.5" />
                <span>ロック中のためクリア不可</span>
              </>
            ) : (
              <>
                <Trash2 className="w-3.5 h-3.5" />
                <span>このレイヤーの描画をクリア</span>
              </>
            )}
          </button>
        )}
      </div>

      {/* Board Background Color (Paper Base — Non-Drawable) */}
      <div className="mt-3.5 pt-3 border-t border-zinc-100">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold text-zinc-700">
            背景カラー
          </span>
          <label
            className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-600 hover:text-zinc-900 cursor-pointer"
            title="自由な背景色を選択"
          >
            <span>{backgroundColor.toUpperCase()}</span>
            <input
              type="color"
              value={backgroundColor}
              onChange={(e) => onChangeBackgroundColor(e.target.value)}
              aria-label="自由な背景カラーを選択"
              className="w-6 h-6 rounded-md border border-zinc-200 cursor-pointer bg-transparent p-0"
            />
          </label>
        </div>

        <div className="flex items-center justify-between gap-1.5">
          {CANVAS_BG_PRESETS.map((preset) => {
            const selected =
              backgroundColor.toLowerCase() === preset.color.toLowerCase();
            return (
              <button
                key={preset.color}
                type="button"
                onClick={() => onChangeBackgroundColor(preset.color)}
                title={preset.name}
                aria-label={`背景色を${preset.name}に変更`}
                aria-pressed={selected}
                className={`w-7 h-7 rounded-full border transition-transform active:scale-95 ${
                  selected
                    ? 'ring-2 ring-offset-2 ring-zinc-900 border-zinc-400 scale-105'
                    : 'border-zinc-300/90 hover:scale-105'
                }`}
                style={{backgroundColor: preset.color}}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
};
