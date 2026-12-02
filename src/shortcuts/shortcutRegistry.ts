export type ShortcutActionId =
  | 'eyedropperInstant'
  | 'toolPen'
  | 'toolWatercolor'
  | 'toolOil'
  | 'toolSpray'
  | 'toolFill'
  | 'toolEraser'
  | 'toolHand'
  | 'brushSmaller'
  | 'brushLarger'
  | 'layer1'
  | 'layer2'
  | 'layer3'
  | 'layer4'
  | 'toggleLayers'
  | 'zoomIn'
  | 'zoomOut'
  | 'rotateLeft'
  | 'rotateRight'
  | 'resetRotation'
  | 'resetView'
  | 'undo'
  | 'redo'
  | 'exportImage'
  | 'toggleShortcuts';

export type ShortcutCategory =
  | 'スポイト・ブラシ'
  | '描画ツール'
  | '固定4レイヤー'
  | 'キャンバス操作'
  | '編集・保存';

export interface KeyBinding {
  /** Normalized KeyboardEvent.code (or 'Alt' for either Alt/Option key) */
  code: string;
  /** Ctrl on Windows/Linux, Command (Meta) on macOS */
  mod: boolean;
  shift: boolean;
  alt: boolean;
}

export interface ShortcutMeta {
  id: ShortcutActionId;
  category: ShortcutCategory;
  label: string;
  description?: string;
  defaultBinding: KeyBinding;
}

export type ShortcutMap = Record<ShortcutActionId, KeyBinding>;

const STORAGE_KEY = 'shiroboard-shortcuts-v1';

export const SHORTCUT_CATEGORIES: readonly ShortcutCategory[] = [
  'スポイト・ブラシ',
  '描画ツール',
  '固定4レイヤー',
  'キャンバス操作',
  '編集・保存',
] as const;

export const SHORTCUT_DEFINITIONS: readonly ShortcutMeta[] = [
  {
    id: 'eyedropperInstant',
    category: 'スポイト・ブラシ',
    label: 'スポイト（カーソル下を即取得）',
    description: 'クリック不要でカーソル位置の色を即座に取得',
    defaultBinding: {code: 'Alt', mod: false, shift: false, alt: false},
  },
  {
    id: 'brushSmaller',
    category: 'スポイト・ブラシ',
    label: 'ブラシサイズを小さく',
    defaultBinding: {code: 'BracketLeft', mod: false, shift: false, alt: false},
  },
  {
    id: 'brushLarger',
    category: 'スポイト・ブラシ',
    label: 'ブラシサイズを大きく',
    defaultBinding: {
      code: 'BracketRight',
      mod: false,
      shift: false,
      alt: false,
    },
  },
  {
    id: 'toolPen',
    category: '描画ツール',
    label: 'ペン（鉛筆・インク）',
    defaultBinding: {code: 'KeyP', mod: false, shift: false, alt: false},
  },
  {
    id: 'toolWatercolor',
    category: '描画ツール',
    label: '水彩',
    defaultBinding: {code: 'KeyW', mod: false, shift: false, alt: false},
  },
  {
    id: 'toolOil',
    category: '描画ツール',
    label: '油彩',
    defaultBinding: {code: 'KeyO', mod: false, shift: false, alt: false},
  },
  {
    id: 'toolSpray',
    category: '描画ツール',
    label: 'スプレー',
    defaultBinding: {code: 'KeyA', mod: false, shift: false, alt: false},
  },
  {
    id: 'toolFill',
    category: '描画ツール',
    label: '塗りつぶし',
    defaultBinding: {code: 'KeyG', mod: false, shift: false, alt: false},
  },
  {
    id: 'toolEraser',
    category: '描画ツール',
    label: '消しゴム',
    defaultBinding: {code: 'KeyE', mod: false, shift: false, alt: false},
  },
  {
    id: 'toolHand',
    category: '描画ツール',
    label: '移動ツール（Space長押しでも可）',
    defaultBinding: {code: 'KeyH', mod: false, shift: false, alt: false},
  },
  {
    id: 'layer1',
    category: '固定4レイヤー',
    label: 'レイヤー 1 を選択',
    defaultBinding: {code: 'Digit1', mod: false, shift: false, alt: false},
  },
  {
    id: 'layer2',
    category: '固定4レイヤー',
    label: 'レイヤー 2 を選択',
    defaultBinding: {code: 'Digit2', mod: false, shift: false, alt: false},
  },
  {
    id: 'layer3',
    category: '固定4レイヤー',
    label: 'レイヤー 3 を選択',
    defaultBinding: {code: 'Digit3', mod: false, shift: false, alt: false},
  },
  {
    id: 'layer4',
    category: '固定4レイヤー',
    label: 'レイヤー 4 を選択',
    defaultBinding: {code: 'Digit4', mod: false, shift: false, alt: false},
  },
  {
    id: 'toggleLayers',
    category: '固定4レイヤー',
    label: 'レイヤー詳細パネルを開閉',
    defaultBinding: {code: 'KeyL', mod: false, shift: false, alt: false},
  },
  {
    id: 'zoomIn',
    category: 'キャンバス操作',
    label: 'キャンバスを拡大',
    defaultBinding: {code: 'Equal', mod: false, shift: false, alt: false},
  },
  {
    id: 'zoomOut',
    category: 'キャンバス操作',
    label: 'キャンバスを縮小',
    defaultBinding: {code: 'Minus', mod: false, shift: false, alt: false},
  },
  {
    id: 'rotateLeft',
    category: 'キャンバス操作',
    label: '左に15°回転',
    defaultBinding: {code: 'Comma', mod: false, shift: false, alt: false},
  },
  {
    id: 'rotateRight',
    category: 'キャンバス操作',
    label: '右に15°回転',
    defaultBinding: {code: 'Period', mod: false, shift: false, alt: false},
  },
  {
    id: 'resetRotation',
    category: 'キャンバス操作',
    label: '回転を0°に戻す',
    defaultBinding: {code: 'KeyR', mod: false, shift: false, alt: false},
  },
  {
    id: 'resetView',
    category: 'キャンバス操作',
    label: '表示をリセット（原点・100%・0°）',
    defaultBinding: {code: 'Digit0', mod: false, shift: false, alt: false},
  },
  {
    id: 'undo',
    category: '編集・保存',
    label: '元に戻す',
    defaultBinding: {code: 'KeyZ', mod: true, shift: false, alt: false},
  },
  {
    id: 'redo',
    category: '編集・保存',
    label: 'やり直す',
    defaultBinding: {code: 'KeyZ', mod: true, shift: true, alt: false},
  },
  {
    id: 'exportImage',
    category: '編集・保存',
    label: '画像保存モーダルを開く',
    defaultBinding: {code: 'KeyS', mod: true, shift: false, alt: false},
  },
  {
    id: 'toggleShortcuts',
    category: '編集・保存',
    label: 'ショートカット一覧を表示',
    defaultBinding: {code: 'Slash', mod: false, shift: true, alt: false},
  },
];

export function createDefaultShortcuts(): ShortcutMap {
  const map = {} as ShortcutMap;
  for (const def of SHORTCUT_DEFINITIONS) {
    map[def.id] = {...def.defaultBinding};
  }
  return map;
}

export function detectIsMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function loadShortcuts(): ShortcutMap {
  const defaults = createDefaultShortcuts();
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<ShortcutMap>;
    for (const def of SHORTCUT_DEFINITIONS) {
      const candidate = parsed[def.id];
      if (
        candidate &&
        typeof candidate.code === 'string' &&
        candidate.code.length > 0
      ) {
        defaults[def.id] = {
          code: candidate.code,
          mod: Boolean(candidate.mod),
          shift: Boolean(candidate.shift),
          alt: Boolean(candidate.alt),
        };
      }
    }
  } catch {
    // Fallback to defaults if storage is unavailable or corrupted
  }
  return defaults;
}

export function saveShortcuts(map: ShortcutMap): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function bindingsEqual(a: KeyBinding, b: KeyBinding): boolean {
  return (
    a.code === b.code &&
    a.mod === b.mod &&
    a.shift === b.shift &&
    a.alt === b.alt
  );
}

/**
 * Converts a KeyboardEvent into a normalized KeyBinding for recording custom shortcuts.
 * Supports standalone Alt/Option key (ideal for clickless instant eyedropper).
 * Returns null for unsupported standalone modifiers (Control/Meta/Shift/Escape).
 */
export function eventToKeyBinding(e: KeyboardEvent): KeyBinding | null {
  if (e.code === 'Escape' || e.code === 'Space' || e.code === 'Tab') {
    return null;
  }

  // Allow standalone Alt / Option key as a direct shortcut
  if (
    e.code === 'AltLeft' ||
    e.code === 'AltRight' ||
    e.key === 'Alt'
  ) {
    if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
      return {code: 'Alt', mod: false, shift: false, alt: false};
    }
    return null;
  }

  // Ignore other pure modifier presses while waiting for the actual key
  if (
    e.code === 'ControlLeft' ||
    e.code === 'ControlRight' ||
    e.code === 'MetaLeft' ||
    e.code === 'MetaRight' ||
    e.code === 'ShiftLeft' ||
    e.code === 'ShiftRight' ||
    e.code === 'CapsLock' ||
    !e.code
  ) {
    return null;
  }

  return {
    code: e.code,
    mod: e.ctrlKey || e.metaKey,
    shift: e.shiftKey,
    alt: e.altKey,
  };
}

/**
 * Matches a KeyboardEvent against a stored KeyBinding.
 * Uses physical KeyboardEvent.code so shortcuts work reliably even when Japanese IME is active.
 */
export function matchesKeyBinding(
  e: KeyboardEvent,
  binding: KeyBinding
): boolean {
  const isMod = e.ctrlKey || e.metaKey;

  if (binding.code === 'Alt') {
    return (
      (e.code === 'AltLeft' || e.code === 'AltRight' || e.key === 'Alt') &&
      !isMod &&
      !e.shiftKey
    );
  }

  // Support NumpadAdd / '+' naturally when bound to Equal
  if (
    binding.code === 'Equal' &&
    !binding.mod &&
    !binding.alt &&
    !isMod &&
    !e.altKey
  ) {
    if (e.code === 'Equal' || e.code === 'NumpadAdd' || e.key === '+') {
      return true;
    }
  }

  // Support NumpadSubtract when bound to Minus
  if (
    binding.code === 'Minus' &&
    !binding.mod &&
    !binding.alt &&
    !isMod &&
    !e.altKey
  ) {
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') {
      return true;
    }
  }

  // Support '?' directly regardless of keyboard layout
  if (
    binding.code === 'Slash' &&
    binding.shift &&
    !binding.mod &&
    !binding.alt
  ) {
    if (e.key === '?' && !isMod && !e.altKey) {
      return true;
    }
  }

  return (
    e.code === binding.code &&
    isMod === binding.mod &&
    e.shiftKey === binding.shift &&
    e.altKey === binding.alt
  );
}

const CODE_DISPLAY_MAP: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Minus: '-',
  Equal: '+',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Backspace: 'Backspace',
  Delete: 'Del',
  Enter: 'Enter',
};

export function formatKeyBinding(binding: KeyBinding, isMac: boolean): string {
  if (binding.code === 'Alt') {
    return isMac ? 'Option (⌥)' : 'Alt';
  }

  if (
    binding.code === 'Slash' &&
    binding.shift &&
    !binding.mod &&
    !binding.alt
  ) {
    return '?';
  }

  let keyLabel = binding.code;
  if (binding.code.startsWith('Key')) {
    keyLabel = binding.code.slice(3);
  } else if (binding.code.startsWith('Digit')) {
    keyLabel = binding.code.slice(5);
  } else if (binding.code.startsWith('Numpad')) {
    keyLabel = `Num ${binding.code.slice(6)}`;
  } else if (CODE_DISPLAY_MAP[binding.code]) {
    keyLabel = CODE_DISPLAY_MAP[binding.code];
  }

  const parts: string[] = [];
  if (binding.mod) parts.push(isMac ? '⌘' : 'Ctrl');
  if (binding.alt) parts.push(isMac ? '⌥' : 'Alt');
  if (binding.shift) parts.push(isMac ? '⇧' : 'Shift');
  parts.push(keyLabel);

  return isMac ? parts.join(' ') : parts.join('+');
}

export function findConflictingAction(
  map: ShortcutMap,
  candidate: KeyBinding,
  excludeId: ShortcutActionId
): ShortcutActionId | null {
  for (const def of SHORTCUT_DEFINITIONS) {
    if (def.id === excludeId) continue;
    if (bindingsEqual(map[def.id], candidate)) {
      return def.id;
    }
  }
  return null;
}
