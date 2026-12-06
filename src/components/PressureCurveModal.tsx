import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Plus, RotateCcw, Trash2, X} from 'lucide-react';
import {
  BrushSettings,
  GlobalPressureSettings,
  MAX_PRESSURE_CURVE_POINTS,
  MIN_PRESSURE_CURVE_POINTS,
  MIN_PRESSURE_POINT_GAP,
  PressureCurvePoint,
  PressureCurvePreset,
  StrokeResponsePriority,
} from '../types/board';
import {clamp} from '../engine/cameraMath';
import {
  OneEuroPointFilter,
  PRESSURE_CURVE_PRESETS,
  StylusTiltInput,
  buildPressureCurveSvgPath,
  buildPressureSegmentSvgPath,
  clonePressurePoints,
  computeStrokeDynamicsFactors,
  createDefaultGlobalPressureSettings,
  deriveLegacyBeziersFromPoints,
  evaluatePressureFromSettings,
  evaluatePressureSpline,
  expSmoothingAlpha,
  extractStylusTilt,
  fillVariableWidthCapsule,
  sanitizePressureCurvePoints,
} from '../engine/strokeDynamics';
import {
  PENCIL_HARDNESS_SPECS,
  PencilGraphiteRenderer,
  computePencilDabSample,
} from '../engine/pencilEngine';

interface PressureCurveModalProps {
  isOpen: boolean;
  globalPressure: GlobalPressureSettings;
  activeBrush: BrushSettings;
  onChangeGlobalPressure: (next: GlobalPressureSettings) => void;
  onClose: () => void;
}

const PRESET_ORDER: ReadonlyArray<Exclude<PressureCurvePreset, 'custom'>> = [
  'soft',
  'standard',
  'firm',
  's-curve',
];

const RESPONSE_PRIORITY_OPTIONS: ReadonlyArray<{
  id: StrokeResponsePriority;
  label: string;
  desc: string;
}> = [
  {
    id: 'low-latency',
    label: '低遅延優先',
    desc: '高レート入力と即応フィルタで液タブのペン先追従を最優先',
  },
  {
    id: 'balanced',
    label: '標準バランス',
    desc: '滑らかな曲線補正と追従レスポンスのバランスを重視',
  },
];

const GRAPH_W = 316;
const GRAPH_H = 204;
const PAD_L = 32;
const PAD_R = 16;
const PAD_T = 16;
const PAD_B = 28;
const PLOT_W = GRAPH_W - PAD_L - PAD_R;
const PLOT_H = GRAPH_H - PAD_T - PAD_B;

function normToSvg(x: number, y: number): {sx: number; sy: number} {
  return {
    sx: PAD_L + clamp(x, 0, 1) * PLOT_W,
    sy: PAD_T + (1 - clamp(y, 0, 1)) * PLOT_H,
  };
}

function getPointLabel(index: number, total: number): string {
  if (index === 0) return '始点（入り）';
  if (index === total - 1) return '終点（最大圧）';
  return `調整点 #${index}`;
}

function describePointImpact(
  point: PressureCurvePoint,
  index: number,
  total: number
): string {
  const xPct = Math.round(point.x * 100);
  const yPct = Math.round(point.y * 100);

  if (index === 0) {
    if (point.x > 0.02 && point.y > 0.02) {
      return `入力 ${xPct}% 未満を出力 ${yPct}% に固定し、軽い誤接触を抑えつつ最小太さを確保します`;
    }
    if (point.x > 0.02) {
      return `入力 ${xPct}% 未満の微弱な接触を抑え、しっかりペンを当ててから反応させます`;
    }
    if (point.y > 0.02) {
      return `ごく軽いタッチでも最小 ${yPct}% から描き始め、細い線の途切れを防ぎます`;
    }
    return '始点（0% → 0%）：右へ動かすと軽い接触の閾値、上へ動かすと最小出力の底上げになります';
  }

  if (index === total - 1) {
    if (point.x < 0.98 && point.y < 0.98) {
      return `入力 ${xPct}% で上限出力 ${yPct}% に到達し、弱い力でも安定した最大幅を保ちます`;
    }
    if (point.x < 0.98) {
      return `入力 ${xPct}% で最大出力 100% に到達し、強く押し込まずに最大の太さ・濃さを出せます`;
    }
    if (point.y < 0.98) {
      return `強く押し込んでも出力を ${yPct}% までに抑え、繊細なタッチを保ちやすくします`;
    }
    return '終点（100% → 100%）：左へ動かすと軽い力で最大到達、下へ動かすと最大出力の上限を抑えます';
  }

  const zone =
    point.x < 0.35
      ? '弱圧帯（入り・淡い描写）'
      : point.x <= 0.7
        ? '中圧帯（普段の主線）'
        : '強圧帯（メリハリ・強調）';
  const diff = yPct - xPct;
  if (diff >= 5) {
    return `${zone}でリニアより +${diff}% 強く反応し、軽い力でも太く・濃く出やすくなります`;
  }
  if (diff <= -5) {
    return `${zone}でリニアより ${diff}% 控えめに反応し、細線や淡い階調を制御しやすくなります`;
  }
  return `${zone}で入力どおり素直に反応します（上下ドラッグで強弱を微調整）`;
}

export const PressureCurveModal: React.FC<PressureCurveModalProps> = ({
  isOpen,
  globalPressure,
  activeBrush,
  onChangeGlobalPressure,
  onClose,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const testCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pencilRendererRef = useRef<PencilGraphiteRenderer | null>(null);
  const lastPointTapRef = useRef<{index: number; time: number} | null>(null);

  const points = useMemo(
    () =>
      globalPressure.points &&
      globalPressure.points.length >= MIN_PRESSURE_CURVE_POINTS
        ? globalPressure.points
        : clonePressurePoints(PRESSURE_CURVE_PRESETS.standard.points),
    [globalPressure.points]
  );

  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [hoverAddPoint, setHoverAddPoint] = useState<PressureCurvePoint | null>(
    null
  );
  const [liveSample, setLiveSample] = useState<{
    input: number;
    output: number;
    isStylus: boolean;
    isDrawing: boolean;
    tiltDeg: number | null;
    sizePx: number;
    opacityPct: number;
  } | null>(null);
  const [recentStrokeRange, setRecentStrokeRange] = useState<{
    min: number;
    max: number;
  } | null>(null);
  const [hasTestStrokes, setHasTestStrokes] = useState(false);

  const testStrokeRef = useRef<{
    active: boolean;
    pointerId: number | null;
    hasRealPressure: boolean;
    stabilizer: OneEuroPointFilter | null;
    lastPoint: {x: number; y: number};
    lastRadius: number;
    rawSmoothedPressure: number;
    lastTiltAmount: number;
    lastTiltAzimuth: number;
    hasTilt: boolean;
    totalDist: number;
    residualDist: number;
    minInput: number;
    maxInput: number;
  }>({
    active: false,
    pointerId: null,
    hasRealPressure: false,
    stabilizer: null,
    lastPoint: {x: 0, y: 0},
    lastRadius: 3,
    rawSmoothedPressure: 0.5,
    lastTiltAmount: 0,
    lastTiltAzimuth: 0,
    hasTilt: false,
    totalDist: 0,
    residualDist: 0,
    minInput: 0,
    maxInput: 0,
  });

  // Keep selected index valid if points shrink
  useEffect(() => {
    if (selectedIndex !== null && selectedIndex >= points.length) {
      setSelectedIndex(null);
    }
  }, [points.length, selectedIndex]);

  const getPencilRenderer = useCallback(() => {
    if (!pencilRendererRef.current) {
      pencilRendererRef.current = new PencilGraphiteRenderer();
    }
    return pencilRendererRef.current;
  }, []);

  const commitPoints = useCallback(
    (nextRaw: PressureCurvePoint[]) => {
      const clean = sanitizePressureCurvePoints(nextRaw, points);
      const {cp1, cp2} = deriveLegacyBeziersFromPoints(clean);
      onChangeGlobalPressure({
        ...globalPressure,
        preset: 'custom',
        points: clean,
        cp1,
        cp2,
      });
    },
    [globalPressure, onChangeGlobalPressure, points]
  );

  const deletePointAt = useCallback(
    (index: number) => {
      if (index <= 0 || index >= points.length - 1) return;
      if (points.length <= MIN_PRESSURE_CURVE_POINTS) return;
      const next = points.filter((_, i) => i !== index);
      commitPoints(next);
      setDraggingIndex(null);
      setSelectedIndex(null);
    },
    [commitPoints, points]
  );

  // Keyboard shortcuts: Escape closes modal, Delete/Backspace removes selected intermediate point
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedIndex !== null &&
        selectedIndex > 0 &&
        selectedIndex < points.length - 1
      ) {
        e.preventDefault();
        e.stopPropagation();
        deletePointAt(selectedIndex);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose, selectedIndex, points.length, deletePointAt]);

  const initTestCanvas = useCallback(() => {
    const canvas = testCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);
    }
    setHasTestStrokes(false);
    setLiveSample(null);
    setRecentStrokeRange(null);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const raf = window.requestAnimationFrame(initTestCanvas);
    return () => window.cancelAnimationFrame(raf);
  }, [isOpen, initTestCanvas]);

  const clientToNormalized = useCallback(
    (clientX: number, clientY: number): {nx: number; ny: number} | null => {
      const svg = svgRef.current;
      if (!svg) return null;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const svgX = ((clientX - rect.left) / rect.width) * GRAPH_W;
      const svgY = ((clientY - rect.top) / rect.height) * GRAPH_H;
      return {
        nx: clamp((svgX - PAD_L) / PLOT_W, 0, 1),
        ny: clamp(1 - (svgY - PAD_T) / PLOT_H, 0, 1),
      };
    },
    []
  );

  const updatePointFromClient = useCallback(
    (index: number, clientX: number, clientY: number) => {
      const norm = clientToNormalized(clientX, clientY);
      if (!norm || index < 0 || index >= points.length) return;

      const minX =
        index === 0 ? 0 : points[index - 1].x + MIN_PRESSURE_POINT_GAP;
      const maxX =
        index === points.length - 1
          ? 1
          : points[index + 1].x - MIN_PRESSURE_POINT_GAP;

      const nextX = Number(clamp(norm.nx, minX, maxX).toFixed(3));
      const nextY = Number(clamp(norm.ny, 0, 1).toFixed(3));
      const next = points.map((pt, i) =>
        i === index ? {x: nextX, y: nextY} : pt
      );
      commitPoints(next);
    },
    [clientToNormalized, commitPoints, points]
  );

  const canInsertAtX = useCallback(
    (nx: number): boolean => {
      if (points.length >= MAX_PRESSURE_CURVE_POINTS) return false;
      for (const pt of points) {
        if (Math.abs(nx - pt.x) < MIN_PRESSURE_POINT_GAP + 0.012) {
          return false;
        }
      }
      return true;
    },
    [points]
  );

  const insertPointAtX = useCallback(
    (nx: number): number | null => {
      const clampedX = Number(clamp(nx, 0, 1).toFixed(3));
      if (!canInsertAtX(clampedX)) return null;
      const ny = Number(
        evaluatePressureSpline(clampedX, points).toFixed(3)
      );
      const next = [...points, {x: clampedX, y: ny}].sort((a, b) => a.x - b.x);
      const insertedIdx = next.findIndex(
        (pt) => Math.abs(pt.x - clampedX) < 1e-4
      );
      commitPoints(next);
      return insertedIdx >= 0 ? insertedIdx : null;
    },
    [canInsertAtX, commitPoints, points]
  );

  const handleAddPointInLargestGap = () => {
    if (points.length >= MAX_PRESSURE_CURVE_POINTS) return;
    let bestMid = 0.5;
    let bestSpan = -1;
    for (let i = 0; i < points.length - 1; i++) {
      const span = points[i + 1].x - points[i].x;
      if (span > bestSpan) {
        bestSpan = span;
        bestMid = (points[i].x + points[i + 1].x) * 0.5;
      }
    }
    const insertedIdx = insertPointAtX(bestMid);
    if (insertedIdx !== null) {
      setSelectedIndex(insertedIdx);
    }
  };

  const handleResetSelectedEndpoint = () => {
    if (selectedIndex === null) return;
    if (selectedIndex === 0) {
      const next = points.map((pt, i) => (i === 0 ? {x: 0, y: 0} : pt));
      commitPoints(next);
    } else if (selectedIndex === points.length - 1) {
      const next = points.map((pt, i) =>
        i === points.length - 1 ? {x: 1, y: 1} : pt
      );
      commitPoints(next);
    }
  };

  const handleSelectPreset = (
    preset: Exclude<PressureCurvePreset, 'custom'>
  ) => {
    const def = PRESSURE_CURVE_PRESETS[preset];
    onChangeGlobalPressure({
      ...globalPressure,
      preset,
      points: clonePressurePoints(def.points),
      cp1: {...def.cp1},
      cp2: {...def.cp2},
    });
    setSelectedIndex(null);
    setDraggingIndex(null);
  };

  const handleResetAll = () => {
    onChangeGlobalPressure(createDefaultGlobalPressureSettings());
    setSelectedIndex(null);
    setDraggingIndex(null);
  };

  // Compute SVG geometry for multi-point PCHIP curve, plateaus, and active influence segment
  const {
    curvePath,
    areaPath,
    activeSegmentPath,
    activeInfluenceBounds,
    svgPoints,
    startPt,
    endPt,
  } = useMemo(() => {
    const path = buildPressureCurveSvgPath(points, normToSvg, 72);
    const bottomLeft = normToSvg(0, 0);
    const bottomRight = normToSvg(1, 0);
    const area = `${path} L ${bottomRight.sx.toFixed(1)} ${bottomRight.sy.toFixed(1)} L ${bottomLeft.sx.toFixed(1)} ${bottomLeft.sy.toFixed(1)} Z`;

    const focusIdx = draggingIndex ?? selectedIndex;
    let segPath = '';
    let bounds: {x0: number; x1: number} | null = null;
    if (focusIdx !== null && focusIdx >= 0 && focusIdx < points.length) {
      const leftX = focusIdx === 0 ? 0 : points[focusIdx - 1].x;
      const rightX =
        focusIdx === points.length - 1 ? 1 : points[focusIdx + 1].x;
      segPath = buildPressureSegmentSvgPath(
        points,
        leftX,
        rightX,
        normToSvg,
        36
      );
      bounds = {x0: leftX, x1: rightX};
    }

    return {
      curvePath: path,
      areaPath: area,
      activeSegmentPath: segPath,
      activeInfluenceBounds: bounds,
      svgPoints: points.map((pt) => normToSvg(pt.x, pt.y)),
      startPt: points[0],
      endPt: points[points.length - 1],
    };
  }, [points, draggingIndex, selectedIndex]);

  const computeEstimatedBrushOutput = useCallback(
    (outP: number, hasRealPressure: boolean) => {
      const {sizeFactor, opacityFactor} = computeStrokeDynamicsFactors({
        curvedPressure: outP,
        hasRealPressure,
        pressureEnabled: true,
        pressureSizeEnabled: activeBrush.pressureSizeEnabled,
        pressureMinSize: activeBrush.pressureMinSize,
        pressureOpacityEnabled: activeBrush.pressureOpacityEnabled,
        pressureMinOpacity: activeBrush.pressureMinOpacity,
        taperFactor: 1,
        taperEnabled: false,
      });
      return {
        sizePx: Math.max(0.5, Number((activeBrush.size * sizeFactor).toFixed(1))),
        opacityPct: Math.round(clamp(activeBrush.opacity * opacityFactor, 0.02, 1) * 100),
      };
    },
    [activeBrush]
  );

  const isPencilMode = activeBrush.penVariant === 'pencil';

  // Interactive test pad handlers
  const handleTestPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = testCanvasRef.current;
    if (!canvas) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const nativeEvent = e.nativeEvent as PointerEvent;
    const hasRealPressure =
      e.pointerType === 'pen' ||
      (e.pointerType === 'touch' && e.pressure > 0 && e.pressure !== 0.5);
    const rawP = hasRealPressure ? clamp(e.pressure || 0.22, 0.015, 1) : 0.72;
    const outP = evaluatePressureFromSettings(rawP, globalPressure);
    const tilt: StylusTiltInput = extractStylusTilt(nativeEvent, 0);

    const testSize = clamp(activeBrush.size, 4, 24);
    const startTaper =
      activeBrush.taperEnabled && activeBrush.taperStrength > 0.01
        ? Math.max(0.28, 1 - 0.62 * activeBrush.taperStrength)
        : 1;
    const {sizeFactor, opacityFactor} = computeStrokeDynamicsFactors({
      curvedPressure: outP,
      hasRealPressure,
      pressureEnabled: true,
      pressureSizeEnabled: activeBrush.pressureSizeEnabled,
      pressureMinSize: activeBrush.pressureMinSize,
      pressureOpacityEnabled: activeBrush.pressureOpacityEnabled,
      pressureMinOpacity: activeBrush.pressureMinOpacity,
      taperFactor: startTaper,
      taperEnabled: activeBrush.taperEnabled,
    });
    const radius = Math.max(0.6, testSize * 0.5 * sizeFactor);
    const ts =
      typeof nativeEvent.timeStamp === 'number' && nativeEvent.timeStamp > 0
        ? nativeEvent.timeStamp
        : performance.now();

    testStrokeRef.current = {
      active: true,
      pointerId: e.pointerId,
      hasRealPressure,
      stabilizer: new OneEuroPointFilter(
        {x, y},
        ts,
        activeBrush.smoothing,
        globalPressure.responsePriority
      ),
      lastPoint: {x, y},
      lastRadius: radius,
      rawSmoothedPressure: rawP,
      lastTiltAmount: tilt.hasTilt ? tilt.tiltAmount : 0,
      lastTiltAzimuth: tilt.hasTilt ? tilt.azimuthRad : 0,
      hasTilt: tilt.hasTilt,
      totalDist: 0,
      residualDist: 0,
      minInput: rawP,
      maxInput: rawP,
    };

    const drawColor =
      activeBrush.color === '#FFFFFF' ? '#18181B' : activeBrush.color;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.save();
      if (isPencilMode) {
        const dab = computePencilDabSample({
          x,
          y,
          baseRadius: radius,
          stepDist: Math.max(0.6, radius * 0.72),
          curvedPressure: outP,
          hasRealPressure,
          pressureEnabled: true,
          pressureOpacityEnabled: activeBrush.pressureOpacityEnabled,
          pressureMinOpacity: activeBrush.pressureMinOpacity,
          toolOpacity: activeBrush.opacity,
          taperFactor: startTaper,
          taperEnabled: activeBrush.taperEnabled,
          hardness: activeBrush.pencilHardness,
          grainStrength: activeBrush.pencilGrain,
          tiltEnabled: activeBrush.pencilTiltEnabled,
          tiltAmount: tilt.hasTilt ? tilt.tiltAmount : 0,
          azimuthRad: tilt.hasTilt ? tilt.azimuthRad : 0,
          strokeAngle: 0,
        });
        getPencilRenderer().renderDabBatch(
          ctx,
          drawColor,
          activeBrush.pencilGrain,
          [dab]
        );
      } else {
        ctx.globalAlpha = clamp(activeBrush.opacity * opacityFactor, 0.08, 1);
        ctx.fillStyle = drawColor;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    const est = computeEstimatedBrushOutput(outP, true);
    setHasTestStrokes(true);
    setRecentStrokeRange(hasRealPressure ? {min: rawP, max: rawP} : null);
    setLiveSample({
      input: rawP,
      output: outP,
      isStylus: hasRealPressure,
      isDrawing: true,
      tiltDeg: tilt.hasTilt ? Math.round(tilt.tiltDeg) : null,
      sizePx: est.sizePx,
      opacityPct: est.opacityPct,
    });
  };

  const handleTestPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const state = testStrokeRef.current;
    const canvas = testCanvasRef.current;
    if (!state.active || state.pointerId !== e.pointerId || !canvas) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext('2d');
    if (!ctx || !state.stabilizer) return;

    const nativeEvent = e.nativeEvent as PointerEvent;
    const events =
      typeof nativeEvent.getCoalescedEvents === 'function'
        ? nativeEvent.getCoalescedEvents()
        : [nativeEvent];
    const list = events.length > 0 ? events : [nativeEvent];
    const testSize = clamp(activeBrush.size, 4, 24);
    const drawColor =
      activeBrush.color === '#FFFFFF' ? '#18181B' : activeBrush.color;
    const isLowLatency = globalPressure.responsePriority === 'low-latency';

    let latestIn = state.rawSmoothedPressure;
    let latestOut = evaluatePressureFromSettings(latestIn, globalPressure);
    let latestTiltDeg: number | null = state.hasTilt ? 0 : null;

    for (const ev of list) {
      const rx = ev.clientX - rect.left;
      const ry = ev.clientY - rect.top;
      const ts =
        typeof ev.timeStamp === 'number' && ev.timeStamp > 0
          ? ev.timeStamp
          : performance.now();
      const {point: filtered, dtSec} = state.stabilizer.filter(
        {x: rx, y: ry},
        ts,
        1
      );

      const tilt = extractStylusTilt(ev, 0);
      if (tilt.hasTilt) {
        if (!state.hasTilt) {
          state.hasTilt = true;
          state.lastTiltAmount = tilt.tiltAmount;
          state.lastTiltAzimuth = tilt.azimuthRad;
        } else {
          const magA = expSmoothingAlpha(dtSec, 0.014);
          state.lastTiltAmount +=
            (tilt.tiltAmount - state.lastTiltAmount) * magA;
          let azDiff = (tilt.azimuthRad - state.lastTiltAzimuth) % (Math.PI * 2);
          if (azDiff > Math.PI) azDiff -= Math.PI * 2;
          if (azDiff < -Math.PI) azDiff += Math.PI * 2;
          state.lastTiltAzimuth += azDiff * expSmoothingAlpha(dtSec, 0.018);
        }
        latestTiltDeg = Math.round(tilt.tiltDeg);
      }

      // Always update pressure tracking even during stationary press-testing
      if (state.hasRealPressure) {
        const rawP = clamp(ev.pressure > 0 ? ev.pressure : 0.015, 0.015, 1);
        const tau =
          rawP >= state.rawSmoothedPressure
            ? isLowLatency
              ? 0.005
              : 0.009
            : isLowLatency
              ? 0.011
              : 0.017;
        const alpha = expSmoothingAlpha(dtSec, tau);
        state.rawSmoothedPressure =
          state.rawSmoothedPressure +
          (rawP - state.rawSmoothedPressure) * alpha;
        latestIn = state.rawSmoothedPressure;
        state.minInput = Math.min(state.minInput, latestIn);
        state.maxInput = Math.max(state.maxInput, latestIn);
      } else {
        latestIn = 0.72;
      }
      const outP = evaluatePressureFromSettings(latestIn, globalPressure);
      latestOut = outP;

      const dx = filtered.x - state.lastPoint.x;
      const dy = filtered.y - state.lastPoint.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.35) continue;

      if (isPencilMode) {
        const baseR = Math.max(0.5, testSize * 0.5);
        const tiltBoost =
          activeBrush.pencilTiltEnabled && state.lastTiltAmount > 0.05
            ? 1 + state.lastTiltAmount * 0.35
            : 1;
        const stepDist = clamp(baseR * 0.34 * tiltBoost, 0.5, 3.6);
        const strokeAngle = Math.atan2(dy, dx);
        const dabs = [];
        let cursor = stepDist - state.residualDist;
        if (cursor < 0) cursor = 0;

        let sampled = false;
        while (cursor <= dist) {
          const t = clamp(cursor / dist, 0, 1);
          const sx = state.lastPoint.x + dx * t;
          const sy = state.lastPoint.y + dy * t;
          state.totalDist += stepDist;

          let startTaper = 1;
          if (activeBrush.taperEnabled && activeBrush.taperStrength > 0.01) {
            const taperLen = Math.max(
              10,
              testSize * (1.5 + activeBrush.taperStrength * 3.4)
            );
            const p = clamp(state.totalDist / taperLen, 0, 1);
            const smooth = p * p * (3 - 2 * p);
            const minTip = Math.max(0.16, 1 - 0.82 * activeBrush.taperStrength);
            startTaper = minTip + (1 - minTip) * smooth;
          }

          const {sizeFactor} = computeStrokeDynamicsFactors({
            curvedPressure: outP,
            hasRealPressure: state.hasRealPressure,
            pressureEnabled: true,
            pressureSizeEnabled: activeBrush.pressureSizeEnabled,
            pressureMinSize: activeBrush.pressureMinSize,
            pressureOpacityEnabled: activeBrush.pressureOpacityEnabled,
            pressureMinOpacity: activeBrush.pressureMinOpacity,
            taperFactor: startTaper,
            taperEnabled: activeBrush.taperEnabled,
          });
          const nextR = Math.max(0.55, testSize * 0.5 * sizeFactor);
          dabs.push(
            computePencilDabSample({
              x: sx,
              y: sy,
              baseRadius: nextR,
              stepDist,
              curvedPressure: outP,
              hasRealPressure: state.hasRealPressure,
              pressureEnabled: true,
              pressureOpacityEnabled: activeBrush.pressureOpacityEnabled,
              pressureMinOpacity: activeBrush.pressureMinOpacity,
              toolOpacity: activeBrush.opacity,
              taperFactor: startTaper,
              taperEnabled: activeBrush.taperEnabled,
              hardness: activeBrush.pencilHardness,
              grainStrength: activeBrush.pencilGrain,
              tiltEnabled: activeBrush.pencilTiltEnabled,
              tiltAmount: state.lastTiltAmount,
              azimuthRad: state.lastTiltAzimuth,
              strokeAngle,
            })
          );
          state.lastRadius = nextR;
          sampled = true;
          cursor += stepDist;
        }
        if (sampled) {
          state.residualDist = clamp(dist - (cursor - stepDist), 0, stepDist);
        } else {
          state.residualDist = clamp(state.residualDist + dist, 0, stepDist);
        }
        if (dabs.length > 0) {
          ctx.save();
          getPencilRenderer().renderDabBatch(
            ctx,
            drawColor,
            activeBrush.pencilGrain,
            dabs
          );
          ctx.restore();
        }
        state.lastPoint = filtered;
      } else {
        state.totalDist += dist;
        let startTaper = 1;
        if (activeBrush.taperEnabled && activeBrush.taperStrength > 0.01) {
          const taperLen = Math.max(
            10,
            testSize * (1.5 + activeBrush.taperStrength * 3.4)
          );
          const p = clamp(state.totalDist / taperLen, 0, 1);
          const smooth = p * p * (3 - 2 * p);
          const minTip = Math.max(0.16, 1 - 0.82 * activeBrush.taperStrength);
          startTaper = minTip + (1 - minTip) * smooth;
        }

        const {sizeFactor, opacityFactor} = computeStrokeDynamicsFactors({
          curvedPressure: outP,
          hasRealPressure: state.hasRealPressure,
          pressureEnabled: true,
          pressureSizeEnabled: activeBrush.pressureSizeEnabled,
          pressureMinSize: activeBrush.pressureMinSize,
          pressureOpacityEnabled: activeBrush.pressureOpacityEnabled,
          pressureMinOpacity: activeBrush.pressureMinOpacity,
          taperFactor: startTaper,
          taperEnabled: activeBrush.taperEnabled,
        });
        const nextRadius = Math.max(0.55, testSize * 0.5 * sizeFactor);

        ctx.save();
        ctx.globalAlpha = clamp(activeBrush.opacity * opacityFactor, 0.08, 1);
        ctx.fillStyle = drawColor;
        fillVariableWidthCapsule(
          ctx,
          state.lastPoint.x,
          state.lastPoint.y,
          state.lastRadius,
          filtered.x,
          filtered.y,
          nextRadius
        );
        ctx.restore();

        state.lastPoint = filtered;
        state.lastRadius = nextRadius;
      }
    }

    const est = computeEstimatedBrushOutput(latestOut, true);
    if (state.hasRealPressure) {
      setRecentStrokeRange({min: state.minInput, max: state.maxInput});
    }
    setLiveSample({
      input: latestIn,
      output: latestOut,
      isStylus: state.hasRealPressure,
      isDrawing: true,
      tiltDeg: latestTiltDeg,
      sizePx: est.sizePx,
      opacityPct: est.opacityPct,
    });
  };

  const handleTestPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (testStrokeRef.current.pointerId === e.pointerId) {
      testStrokeRef.current.active = false;
      testStrokeRef.current.pointerId = null;
      setLiveSample((prev) => (prev ? {...prev, isDrawing: false} : null));
    }
  };

  if (!isOpen) return null;

  const activePresetMeta =
    globalPressure.preset !== 'custom'
      ? PRESSURE_CURVE_PRESETS[globalPressure.preset]
      : null;

  const activeResponseMeta = RESPONSE_PRIORITY_OPTIONS.find(
    (opt) => opt.id === globalPressure.responsePriority
  );

  // Re-evaluate live sample output dynamically when curve changes while idle
  const effectiveLiveOutput = liveSample
    ? liveSample.isDrawing
      ? liveSample.output
      : evaluatePressureSpline(liveSample.input, points)
    : null;
  const effectiveLiveEst =
    liveSample && effectiveLiveOutput !== null
      ? computeEstimatedBrushOutput(effectiveLiveOutput, true)
      : null;
  const liveSvgDot =
    liveSample && effectiveLiveOutput !== null
      ? normToSvg(liveSample.input, effectiveLiveOutput)
      : null;

  const activePointIndex = draggingIndex ?? selectedIndex;
  const activePoint =
    activePointIndex !== null && activePointIndex < points.length
      ? points[activePointIndex]
      : null;
  const isSelectedEndpoint =
    activePointIndex === 0 || activePointIndex === points.length - 1;
  const isSelectedEndpointAtDefault =
    (activePointIndex === 0 &&
      Math.abs(points[0].x) < 0.005 &&
      Math.abs(points[0].y) < 0.005) ||
    (activePointIndex === points.length - 1 &&
      Math.abs(points[points.length - 1].x - 1) < 0.005 &&
      Math.abs(points[points.length - 1].y - 1) < 0.005);

  const diagStart = normToSvg(0, 0);
  const diagEnd = normToSvg(1, 1);
  const startThresholdWidth = startPt.x > 0.005 ? startPt.x * PLOT_W : 0;
  const endCeilingWidth = endPt.x < 0.995 ? (1 - endPt.x) * PLOT_W : 0;
  const hoverAddSvg = hoverAddPoint
    ? normToSvg(hoverAddPoint.x, hoverAddPoint.y)
    : null;
  const canAddMorePoints = points.length < MAX_PRESSURE_CURVE_POINTS;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/35 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pressure-curve-modal-title"
        className="w-full max-w-[480px] max-h-[92dvh] overflow-y-auto rounded-2xl bg-white border border-zinc-200 shadow-2xl text-zinc-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-100">
          <div>
            <h2
              id="pressure-curve-modal-title"
              className="text-sm font-semibold text-zinc-900"
            >
              筆圧カーブ・描画追従設定
            </h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              曲線上タップで調整点を追加（最大{MAX_PRESSURE_CURVE_POINTS}点）・両端も調整できます
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* 4 One-Tap Presets */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-medium text-zinc-500">
                プリセット
              </span>
              <button
                type="button"
                onClick={handleResetAll}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-500 hover:text-zinc-900 transition-colors py-1 px-1.5 rounded-lg hover:bg-zinc-100 whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>初期値に戻す</span>
              </button>
            </div>
            <div className="grid grid-cols-4 gap-1.5 p-1 rounded-xl bg-zinc-100">
              {PRESET_ORDER.map((presetId) => {
                const preset = PRESSURE_CURVE_PRESETS[presetId];
                const active = globalPressure.preset === presetId;
                return (
                  <button
                    key={presetId}
                    type="button"
                    onClick={() => handleSelectPreset(presetId)}
                    className={`min-h-[38px] px-2 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-zinc-900 text-white shadow-xs'
                        : 'text-zinc-600 hover:text-zinc-900 hover:bg-white/60'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-500">
              {activePresetMeta
                ? activePresetMeta.desc
                : `カスタムカーブ · ${points.length}点（単調スプライン補間）`}
            </p>
          </div>

          {/* Interactive Multi-Point SVG Pressure Curve Graph + Selected Point Inspector */}
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3">
            <div className="flex items-center justify-between text-[11px] text-zinc-500 mb-2 gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-medium text-zinc-700 whitespace-nowrap">
                  筆圧カーブ
                </span>
                <span className="font-mono tabular-nums text-zinc-400 whitespace-nowrap">
                  {points.length}/{MAX_PRESSURE_CURVE_POINTS}点
                </span>
              </div>
              <div className="flex items-center gap-2 min-w-0">
                {liveSample && effectiveLiveOutput !== null && effectiveLiveEst ? (
                  <span className="font-mono tabular-nums text-blue-700 truncate">
                    入力 {Math.round(liveSample.input * 100)}% → 出力{' '}
                    {Math.round(effectiveLiveOutput * 100)}% ·{' '}
                    {effectiveLiveEst.sizePx}px · {effectiveLiveEst.opacityPct}%
                    {liveSample.tiltDeg !== null
                      ? ` · ${liveSample.tiltDeg}°`
                      : ''}
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={!canAddMorePoints}
                    onClick={handleAddPointInLargestGap}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-700 hover:text-zinc-950 disabled:opacity-40 transition-colors py-0.5 px-1.5 rounded-md hover:bg-zinc-200/70 whitespace-nowrap"
                  >
                    <Plus className="w-3 h-3" />
                    <span>点を追加</span>
                  </button>
                )}
              </div>
            </div>

            <svg
              ref={svgRef}
              viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`}
              className="w-full h-auto select-none touch-none block"
              onPointerMove={(e) => {
                if (draggingIndex !== null) {
                  e.preventDefault();
                  updatePointFromClient(draggingIndex, e.clientX, e.clientY);
                }
              }}
              onPointerUp={(e) => {
                if (draggingIndex !== null) {
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {
                    // ignore
                  }
                  setDraggingIndex(null);
                }
              }}
              onPointerCancel={() => setDraggingIndex(null)}
            >
              {/* Plot background */}
              <rect
                x={PAD_L}
                y={PAD_T}
                width={PLOT_W}
                height={PLOT_H}
                rx={6}
                fill="#FFFFFF"
                stroke="#E4E4E7"
                strokeWidth={1}
              />

              {/* Start deadzone / threshold region shading when start x > 0 */}
              {startThresholdWidth > 0 && (
                <g>
                  <rect
                    x={PAD_L}
                    y={PAD_T}
                    width={startThresholdWidth}
                    height={PLOT_H}
                    fill="rgba(113, 113, 122, 0.08)"
                  />
                  <line
                    x1={PAD_L + startThresholdWidth}
                    y1={PAD_T}
                    x2={PAD_L + startThresholdWidth}
                    y2={PAD_T + PLOT_H}
                    stroke="#A1A1AA"
                    strokeWidth={1}
                    strokeDasharray="2 2"
                  />
                </g>
              )}

              {/* End max-saturation plateau shading when end x < 1 */}
              {endCeilingWidth > 0 && (
                <g>
                  <rect
                    x={PAD_L + PLOT_W - endCeilingWidth}
                    y={PAD_T}
                    width={endCeilingWidth}
                    height={PLOT_H}
                    fill="rgba(37, 99, 235, 0.06)"
                  />
                  <line
                    x1={PAD_L + PLOT_W - endCeilingWidth}
                    y1={PAD_T}
                    x2={PAD_L + PLOT_W - endCeilingWidth}
                    y2={PAD_T + PLOT_H}
                    stroke="#93C5FD"
                    strokeWidth={1}
                    strokeDasharray="2 2"
                  />
                </g>
              )}

              {/* Active point influence span soft band */}
              {activeInfluenceBounds && (
                <rect
                  x={PAD_L + activeInfluenceBounds.x0 * PLOT_W}
                  y={PAD_T}
                  width={
                    (activeInfluenceBounds.x1 - activeInfluenceBounds.x0) *
                    PLOT_W
                  }
                  height={PLOT_H}
                  fill="rgba(37, 99, 235, 0.045)"
                />
              )}

              {/* 25 / 50 / 75% grid lines */}
              {[0.25, 0.5, 0.75].map((step) => {
                const gx = PAD_L + step * PLOT_W;
                const gy = PAD_T + (1 - step) * PLOT_H;
                return (
                  <g key={step}>
                    <line
                      x1={gx}
                      y1={PAD_T}
                      x2={gx}
                      y2={PAD_T + PLOT_H}
                      stroke="#F4F4F5"
                      strokeWidth={1}
                    />
                    <line
                      x1={PAD_L}
                      y1={gy}
                      x2={PAD_L + PLOT_W}
                      y2={gy}
                      stroke="#F4F4F5"
                      strokeWidth={1}
                    />
                  </g>
                );
              })}

              {/* Quiet corner visual reading hints */}
              <text
                x={PAD_L + 6}
                y={PAD_T + 12}
                fontSize={8.5}
                fill="#A1A1AA"
                className="pointer-events-none"
              >
                ↑ 軽圧で太く・濃く
              </text>
              <text
                x={PAD_L + PLOT_W - 6}
                y={PAD_T + PLOT_H - 6}
                textAnchor="end"
                fontSize={8.5}
                fill="#A1A1AA"
                className="pointer-events-none"
              >
                ↓ 強押しで太く
              </text>

              {/* Linear diagonal reference y = x */}
              <line
                x1={diagStart.sx}
                y1={diagStart.sy}
                x2={diagEnd.sx}
                y2={diagEnd.sy}
                stroke="#D4D4D8"
                strokeWidth={1}
                strokeDasharray="4 4"
              />

              {/* Subtle area tint under curve */}
              <path d={areaPath} fill="rgba(24, 24, 27, 0.04)" />

              {/* Recent test-stroke used pressure range strip along bottom of plot */}
              {recentStrokeRange && recentStrokeRange.max > recentStrokeRange.min + 0.005 && (
                <g className="pointer-events-none">
                  <rect
                    x={PAD_L + recentStrokeRange.min * PLOT_W}
                    y={PAD_T + PLOT_H - 5}
                    width={Math.max(
                      3,
                      (recentStrokeRange.max - recentStrokeRange.min) * PLOT_W
                    )}
                    height={5}
                    rx={2}
                    fill="rgba(37, 99, 235, 0.28)"
                  />
                </g>
              )}

              {/* Main monotone spline curve */}
              <path
                d={curvePath}
                fill="none"
                stroke="#18181B"
                strokeWidth={2.4}
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* Highlighted active influence segment for selected/dragged point */}
              {activeSegmentPath && (
                <path
                  d={activeSegmentPath}
                  fill="none"
                  stroke="#2563EB"
                  strokeWidth={3.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Wide invisible hit path along curve for 1-tap point insertion */}
              <path
                d={curvePath}
                fill="none"
                stroke="transparent"
                strokeWidth={22}
                className={canAddMorePoints ? 'cursor-copy' : 'cursor-default'}
                onPointerMove={(e) => {
                  if (draggingIndex !== null || !canAddMorePoints) {
                    setHoverAddPoint(null);
                    return;
                  }
                  const norm = clientToNormalized(e.clientX, e.clientY);
                  if (!norm || !canInsertAtX(norm.nx)) {
                    setHoverAddPoint(null);
                    return;
                  }
                  setHoverAddPoint({
                    x: norm.nx,
                    y: evaluatePressureSpline(norm.nx, points),
                  });
                }}
                onPointerLeave={() => setHoverAddPoint(null)}
                onPointerDown={(e) => {
                  if (e.button === 2) return;
                  const norm = clientToNormalized(e.clientX, e.clientY);
                  if (!norm) return;
                  const insertedIdx = insertPointAtX(norm.nx);
                  if (insertedIdx !== null) {
                    e.preventDefault();
                    e.stopPropagation();
                    setHoverAddPoint(null);
                    setSelectedIndex(insertedIdx);
                    setDraggingIndex(insertedIdx);
                    try {
                      svgRef.current?.setPointerCapture(e.pointerId);
                    } catch {
                      // ignore
                    }
                  }
                }}
              />

              {/* Hover preview "+" marker when hovering along curve */}
              {hoverAddSvg && draggingIndex === null && (
                <g className="pointer-events-none">
                  <circle
                    cx={hoverAddSvg.sx}
                    cy={hoverAddSvg.sy}
                    r={6.5}
                    fill="#EFF6FF"
                    stroke="#2563EB"
                    strokeWidth={1.5}
                    strokeDasharray="2 1.5"
                  />
                  <line
                    x1={hoverAddSvg.sx - 2.8}
                    y1={hoverAddSvg.sy}
                    x2={hoverAddSvg.sx + 2.8}
                    y2={hoverAddSvg.sy}
                    stroke="#2563EB"
                    strokeWidth={1.3}
                    strokeLinecap="round"
                  />
                  <line
                    x1={hoverAddSvg.sx}
                    y1={hoverAddSvg.sy - 2.8}
                    x2={hoverAddSvg.sx}
                    y2={hoverAddSvg.sy + 2.8}
                    stroke="#2563EB"
                    strokeWidth={1.3}
                    strokeLinecap="round"
                  />
                </g>
              )}

              {/* Real-time test-pad crosshair & tracking dot on curve */}
              {liveSvgDot && liveSample && effectiveLiveOutput !== null && (
                <g className="pointer-events-none">
                  <line
                    x1={liveSvgDot.sx}
                    y1={PAD_T + PLOT_H}
                    x2={liveSvgDot.sx}
                    y2={liveSvgDot.sy}
                    stroke="rgba(37, 99, 235, 0.55)"
                    strokeWidth={1.2}
                    strokeDasharray="3 2.5"
                  />
                  <line
                    x1={PAD_L}
                    y1={liveSvgDot.sy}
                    x2={liveSvgDot.sx}
                    y2={liveSvgDot.sy}
                    stroke="rgba(37, 99, 235, 0.55)"
                    strokeWidth={1.2}
                    strokeDasharray="3 2.5"
                  />
                  {/* Axis projections */}
                  <circle
                    cx={liveSvgDot.sx}
                    cy={PAD_T + PLOT_H}
                    r={2.5}
                    fill="#2563EB"
                  />
                  <circle
                    cx={PAD_L}
                    cy={liveSvgDot.sy}
                    r={2.5}
                    fill="#2563EB"
                  />
                  {/* Tracking halo + core dot */}
                  <circle
                    cx={liveSvgDot.sx}
                    cy={liveSvgDot.sy}
                    r={liveSample.isDrawing ? 10 : 7.5}
                    fill="rgba(37, 99, 235, 0.2)"
                  />
                  <circle
                    cx={liveSvgDot.sx}
                    cy={liveSvgDot.sy}
                    r={4.2}
                    fill="#2563EB"
                    stroke="#FFFFFF"
                    strokeWidth={1.6}
                  />
                </g>
              )}

              {/* All Draggable Control Points (Start / Intermediate / End) */}
              {svgPoints.map((sp, idx) => {
                const isEndpoint = idx === 0 || idx === points.length - 1;
                const isDragging = draggingIndex === idx;
                const isSelected = selectedIndex === idx;
                const active = isDragging || isSelected;
                return (
                  <g
                    key={idx}
                    className="cursor-grab active:cursor-grabbing"
                    onContextMenu={(e) => {
                      if (!isEndpoint) {
                        e.preventDefault();
                        e.stopPropagation();
                        deletePointAt(idx);
                      }
                    }}
                    onPointerDown={(e) => {
                      if (e.button === 2) return;
                      e.preventDefault();
                      e.stopPropagation();
                      setHoverAddPoint(null);

                      // Double-tap / double-click on intermediate point deletes it
                      const now = performance.now();
                      if (
                        !isEndpoint &&
                        lastPointTapRef.current &&
                        lastPointTapRef.current.index === idx &&
                        now - lastPointTapRef.current.time < 320
                      ) {
                        lastPointTapRef.current = null;
                        deletePointAt(idx);
                        return;
                      }
                      lastPointTapRef.current = {index: idx, time: now};

                      setSelectedIndex(idx);
                      setDraggingIndex(idx);
                      try {
                        svgRef.current?.setPointerCapture(e.pointerId);
                      } catch {
                        // ignore
                      }
                    }}
                  >
                    {/* Generous 44px-equivalent invisible touch/stylus hit target */}
                    <circle cx={sp.sx} cy={sp.sy} r={19} fill="transparent" />
                    {isEndpoint ? (
                      <rect
                        x={sp.sx - (isDragging ? 6.5 : 5.5)}
                        y={sp.sy - (isDragging ? 6.5 : 5.5)}
                        width={isDragging ? 13 : 11}
                        height={isDragging ? 13 : 11}
                        rx={3}
                        fill={active ? '#2563EB' : '#18181B'}
                        stroke="#FFFFFF"
                        strokeWidth={2}
                      />
                    ) : (
                      <circle
                        cx={sp.sx}
                        cy={sp.sy}
                        r={isDragging ? 7.5 : isSelected ? 6.8 : 5.8}
                        fill={active ? '#2563EB' : '#FFFFFF'}
                        stroke={active ? '#1D4ED8' : '#18181B'}
                        strokeWidth={2}
                      />
                    )}
                  </g>
                );
              })}

              {/* Axis labels */}
              <text
                x={PAD_L - 6}
                y={PAD_T + 5}
                textAnchor="end"
                fontSize={9}
                fill="#71717A"
                className="font-mono"
              >
                100
              </text>
              <text
                x={PAD_L - 6}
                y={PAD_T + PLOT_H * 0.5 + 3}
                textAnchor="end"
                fontSize={8.5}
                fill="#A1A1AA"
                className="font-mono"
              >
                50
              </text>
              <text
                x={PAD_L - 6}
                y={PAD_T + PLOT_H}
                textAnchor="end"
                fontSize={9}
                fill="#71717A"
                className="font-mono"
              >
                0
              </text>
              <text
                x={PAD_L + PLOT_W * 0.5}
                y={GRAPH_H - 7}
                textAnchor="middle"
                fontSize={9}
                fill="#71717A"
              >
                入力筆圧（弱 → 強）
              </text>
              <text
                x={PAD_L + PLOT_W}
                y={GRAPH_H - 7}
                textAnchor="end"
                fontSize={8.5}
                fill="#A1A1AA"
                className="font-mono"
              >
                100%
              </text>
            </svg>

            {/* Selected Point Inspector & Live Cause-and-Effect Guide */}
            <div className="mt-2.5 pt-2.5 border-t border-zinc-200/80 space-y-1.5">
              {activePoint && activePointIndex !== null ? (
                <>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold text-zinc-900 whitespace-nowrap">
                        {getPointLabel(activePointIndex, points.length)}
                      </span>
                      <span className="font-mono tabular-nums text-zinc-600 whitespace-nowrap">
                        入力 {Math.round(activePoint.x * 100)}% → 出力{' '}
                        {Math.round(activePoint.y * 100)}%
                      </span>
                    </div>
                    {isSelectedEndpoint ? (
                      <button
                        type="button"
                        disabled={isSelectedEndpointAtDefault}
                        onClick={handleResetSelectedEndpoint}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/70 disabled:opacity-35 transition-colors whitespace-nowrap shrink-0"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>初期端へ</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => deletePointAt(activePointIndex)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-red-600 hover:bg-red-50 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>この点を削除</span>
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-zinc-600 leading-relaxed">
                    {describePointImpact(
                      activePoint,
                      activePointIndex,
                      points.length
                    )}
                  </p>
                </>
              ) : (
                <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500">
                  <p className="leading-relaxed">
                    線上タップで点追加 · ダブルタップ/右クリックで削除 ·
                    試し描きで現在筆圧をリアルタイム追従
                  </p>
                  {canAddMorePoints && liveSample && (
                    <button
                      type="button"
                      onClick={handleAddPointInLargestGap}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-700 hover:text-zinc-950 hover:bg-zinc-200/70 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Plus className="w-3 h-3" />
                      <span>点追加</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Live Test-Stroke Canvas Pad */}
          <div>
            <div className="flex items-center justify-between mb-1.5 gap-2">
              <span className="text-[11px] font-medium text-zinc-500 truncate">
                試し書きパッド
                {isPencilMode
                  ? ` · 鉛筆 ${PENCIL_HARDNESS_SPECS[activeBrush.pencilHardness].label}`
                  : ''}
                {recentStrokeRange && recentStrokeRange.max > recentStrokeRange.min + 0.01
                  ? ` · 使用筆圧 ${Math.round(recentStrokeRange.min * 100)}–${Math.round(recentStrokeRange.max * 100)}%`
                  : liveSample && !liveSample.isStylus
                    ? ' · マウス／タッチ'
                    : ''}
              </span>
              <button
                type="button"
                onClick={initTestCanvas}
                disabled={!hasTestStrokes}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-500 hover:text-zinc-900 disabled:opacity-40 transition-colors py-1 px-1.5 rounded-lg hover:bg-zinc-100 shrink-0 whitespace-nowrap"
              >
                <Trash2 className="w-3 h-3" />
                <span>クリア</span>
              </button>
            </div>
            <div className="relative h-[112px] rounded-xl border border-zinc-200 bg-white overflow-hidden">
              {!hasTestStrokes && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-4 text-center">
                  <span className="text-xs text-zinc-400">
                    {isPencilMode
                      ? '軽く塗って重ねると鉛筆の濃淡と現在筆圧を上のグラフで確認できます'
                      : 'ここに線を引くと現在の筆圧位置が上のグラフをリアルタイム追従します'}
                  </span>
                </div>
              )}
              <canvas
                ref={testCanvasRef}
                onPointerDown={handleTestPointerDown}
                onPointerMove={handleTestPointerMove}
                onPointerUp={handleTestPointerUp}
                onPointerCancel={handleTestPointerUp}
                className="block w-full h-full touch-none cursor-crosshair"
              />
            </div>
          </div>

          {/* Pen Display Low-Latency Tuning Section */}
          <div className="pt-3 border-t border-zinc-100 space-y-3.5">
            <div>
              <span className="block text-[11px] font-medium text-zinc-500 mb-1.5">
                ペンタブレット追従レスポンス
              </span>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-zinc-100">
                {RESPONSE_PRIORITY_OPTIONS.map((opt) => {
                  const active = globalPressure.responsePriority === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        onChangeGlobalPressure({
                          ...globalPressure,
                          responsePriority: opt.id,
                        })
                      }
                      className={`min-h-[38px] px-2.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                        active
                          ? 'bg-zinc-900 text-white shadow-xs'
                          : 'text-zinc-600 hover:text-zinc-900 hover:bg-white/60'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {activeResponseMeta && (
                <p className="mt-1.5 text-[11px] text-zinc-500 leading-snug">
                  {activeResponseMeta.desc}
                </p>
              )}
            </div>

            {/* Low-Latency Chase Preview Toggle */}
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-zinc-800">
                  高速追従プレビュー
                </div>
                <p className="text-[11px] text-zinc-500 mt-0.5 leading-snug">
                  手ぶれ補正中でもペン先の予測位置まで先行表示し、遅延感を抑えます
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={globalPressure.lowLatencyPreview}
                onClick={() =>
                  onChangeGlobalPressure({
                    ...globalPressure,
                    lowLatencyPreview: !globalPressure.lowLatencyPreview,
                  })
                }
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                  globalPressure.lowLatencyPreview ? 'bg-zinc-900' : 'bg-zinc-200'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                    globalPressure.lowLatencyPreview
                      ? 'translate-x-6'
                      : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Desynchronized Low-Latency Canvas Toggle */}
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-zinc-800">
                  低遅延キャンバス直接描画（実験的）
                </div>
                <p className="text-[11px] text-zinc-500 mt-0.5 leading-snug">
                  標準OFF（UI表示の安定性優先）。ONにすると液タブ遅延を抑えますが、macOS Chrome/PWA等でオーバーレイ表示が乱れる場合があります
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={globalPressure.desynchronizedCanvas}
                onClick={() => {
                  const nextVal = !globalPressure.desynchronizedCanvas;
                  onChangeGlobalPressure({
                    ...globalPressure,
                    desynchronizedCanvas: nextVal,
                    desynchronizedCanvasOptIn: nextVal,
                  });
                }}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                  globalPressure.desynchronizedCanvas
                    ? 'bg-zinc-900'
                    : 'bg-zinc-200'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                    globalPressure.desynchronizedCanvas
                      ? 'translate-x-6'
                      : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-zinc-100 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-5 rounded-xl bg-zinc-900 text-white text-xs font-medium hover:bg-zinc-800 transition-colors whitespace-nowrap"
          >
            完了
          </button>
        </div>
      </div>
    </div>
  );
};
