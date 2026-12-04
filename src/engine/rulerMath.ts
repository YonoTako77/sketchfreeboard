import {RulerSettings, SymmetryCount} from '../types/board';
import {Point2D} from './cameraMath';
import {StylusTiltInput} from './strokeDynamics';

export const SNAP_STEP_RAD = (15 * Math.PI) / 180;

export interface SymmetryTransform {
  kind: 'rotate' | 'reflect';
  center: Point2D;
  /** For 'rotate': rotation angle in radians. For 'reflect': reflection axis angle in radians. */
  angleRad: number;
}

export interface StraightLineEndpointResult {
  end: Point2D;
  angleRad: number;
  angleDeg: number;
  lengthWorld: number;
  snapped: boolean;
}

export interface StrokeGuideSession {
  mode: 'none' | 'straight-realtime' | 'line' | 'parallel' | 'ellipse';
  origin: Point2D;
  angleRad: number;
  angleSnap15: boolean;
  /** For straight-realtime: true once direction ray has been locked after movement threshold */
  directionLocked: boolean;
  /** Ellipse guide params */
  ellipseRx: number;
  ellipseRy: number;
  ellipseLastTheta: number | null;
}

export function snapAngleRad(
  angleRad: number,
  stepRad = SNAP_STEP_RAD
): number {
  return Math.round(angleRad / stepRad) * stepRad;
}

export function normalizeAngleDeg(angleRad: number): number {
  const deg = ((angleRad * 180) / Math.PI) % 360;
  return deg < 0 ? deg + 360 : deg;
}

export function projectPointOntoLine(
  point: Point2D,
  origin: Point2D,
  angleRad: number
): Point2D {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const dx = point.x - origin.x;
  const dy = point.y - origin.y;
  const t = dx * cos + dy * sin;
  return {
    x: origin.x + t * cos,
    y: origin.y + t * sin,
  };
}

export function computeStraightLineEndpoint(
  start: Point2D,
  current: Point2D,
  angleSnap15: boolean
): StraightLineEndpointResult {
  const dx = current.x - start.x;
  const dy = current.y - start.y;
  const rawDist = Math.hypot(dx, dy);
  if (rawDist < 1e-4) {
    return {
      end: {...start},
      angleRad: 0,
      angleDeg: 0,
      lengthWorld: 0,
      snapped: false,
    };
  }
  const rawAngle = Math.atan2(dy, dx);
  const angleRad = angleSnap15 ? snapAngleRad(rawAngle) : rawAngle;
  // When snapping, project onto the snapped unit vector so length feels tightly anchored to cursor
  const projLen = angleSnap15
    ? Math.max(0, dx * Math.cos(angleRad) + dy * Math.sin(angleRad))
    : rawDist;
  return {
    end: {
      x: start.x + Math.cos(angleRad) * projLen,
      y: start.y + Math.sin(angleRad) * projLen,
    },
    angleRad,
    angleDeg: normalizeAngleDeg(angleRad),
    lengthWorld: projLen,
    snapped: angleSnap15,
  };
}

export function evaluateEllipsePoint(
  center: Point2D,
  rx: number,
  ry: number,
  angleRad: number,
  theta: number
): Point2D {
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const lx = rx * Math.cos(theta);
  const ly = ry * Math.sin(theta);
  return {
    x: center.x + lx * cosA - ly * sinA,
    y: center.y + lx * sinA + ly * cosA,
  };
}

export function projectPointOntoEllipse(
  point: Point2D,
  center: Point2D,
  rx: number,
  ry: number,
  angleRad: number
): {point: Point2D; theta: number} {
  const safeRx = Math.max(4, rx);
  const safeRy = Math.max(4, ry);
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  // World -> Ellipse local frame
  const lx = dx * cosA + dy * sinA;
  const ly = -dx * sinA + dy * cosA;
  const theta = Math.atan2(ly / safeRy, lx / safeRx);
  return {
    point: evaluateEllipsePoint(center, safeRx, safeRy, angleRad, theta),
    theta,
  };
}

export function sampleEllipseArcPoints(
  center: Point2D,
  rx: number,
  ry: number,
  angleRad: number,
  fromTheta: number,
  toTheta: number,
  maxStepWorld: number
): Point2D[] {
  let delta = toTheta - fromTheta;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  const approxArcLen = Math.abs(delta) * Math.max(rx, ry, 4);
  const safeStep = Math.max(2, maxStepWorld);
  const steps = Math.max(1, Math.min(48, Math.ceil(approxArcLen / safeStep)));
  const out: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const theta = fromTheta + (delta * i) / steps;
    out.push(evaluateEllipsePoint(center, rx, ry, angleRad, theta));
  }
  return out;
}

/**
 * Generates the secondary symmetry transforms (excluding the identity primary stroke)
 * for a symmetry ruler centered at `center` with primary axis `angleRad`.
 */
export function computeSymmetryTransforms(
  center: Point2D,
  angleRad: number,
  count: SymmetryCount,
  mirror: boolean
): SymmetryTransform[] {
  const transforms: SymmetryTransform[] = [];
  if (count === 2) {
    // Classic bilateral mirror across the axis line at angleRad
    transforms.push({
      kind: 'reflect',
      center: {...center},
      angleRad,
    });
    return transforms;
  }

  // Rotational copies (indices 1..count-1)
  for (let k = 1; k < count; k++) {
    transforms.push({
      kind: 'rotate',
      center: {...center},
      angleRad: (k * Math.PI * 2) / count,
    });
  }

  // Optional kaleidoscope mirror copies (one reflected branch per sector)
  if (mirror) {
    for (let k = 0; k < count; k++) {
      transforms.push({
        kind: 'reflect',
        center: {...center},
        angleRad: angleRad + (k * Math.PI) / count,
      });
    }
  }

  return transforms;
}

export function applySymmetryToPoint(
  point: Point2D,
  transform: SymmetryTransform
): Point2D {
  const dx = point.x - transform.center.x;
  const dy = point.y - transform.center.y;
  if (transform.kind === 'rotate') {
    const c = Math.cos(transform.angleRad);
    const s = Math.sin(transform.angleRad);
    return {
      x: transform.center.x + dx * c - dy * s,
      y: transform.center.y + dx * s + dy * c,
    };
  }
  // Reflection across line through center at transform.angleRad
  const twoA = transform.angleRad * 2;
  const c2 = Math.cos(twoA);
  const s2 = Math.sin(twoA);
  return {
    x: transform.center.x + dx * c2 + dy * s2,
    y: transform.center.y + dx * s2 - dy * c2,
  };
}

export function applySymmetryToTilt(
  tilt: StylusTiltInput,
  transform: SymmetryTransform
): StylusTiltInput {
  if (!tilt.hasTilt) return tilt;
  const nextAzimuth =
    transform.kind === 'rotate'
      ? tilt.azimuthRad + transform.angleRad
      : transform.angleRad * 2 - tilt.azimuthRad;
  return {
    ...tilt,
    azimuthRad: nextAzimuth,
  };
}

export function getActiveSymmetryTransforms(
  ruler: RulerSettings
): SymmetryTransform[] {
  if (!ruler.enabled || ruler.type !== 'symmetry') return [];
  return computeSymmetryTransforms(
    {x: ruler.centerX, y: ruler.centerY},
    ruler.angleRad,
    ruler.symmetryCount,
    ruler.symmetryMirror
  );
}

/**
 * Initializes per-stroke geometric guide state on pointerdown.
 * Straight-line hold key takes priority over line/parallel/ellipse rulers.
 */
export function createStrokeGuideSession(
  startWorld: Point2D,
  ruler: RulerSettings,
  straightLineRealtimeActive: boolean
): {session: StrokeGuideSession; initialWorld: Point2D} {
  if (straightLineRealtimeActive) {
    return {
      session: {
        mode: 'straight-realtime',
        origin: {...startWorld},
        angleRad: 0,
        angleSnap15: ruler.straightLineAngleSnap15,
        directionLocked: false,
        ellipseRx: 0,
        ellipseRy: 0,
        ellipseLastTheta: null,
      },
      initialWorld: {...startWorld},
    };
  }

  if (!ruler.enabled || ruler.type === 'symmetry') {
    return {
      session: {
        mode: 'none',
        origin: {...startWorld},
        angleRad: 0,
        angleSnap15: false,
        directionLocked: false,
        ellipseRx: 0,
        ellipseRy: 0,
        ellipseLastTheta: null,
      },
      initialWorld: {...startWorld},
    };
  }

  if (ruler.type === 'line') {
    const origin = {x: ruler.centerX, y: ruler.centerY};
    return {
      session: {
        mode: 'line',
        origin,
        angleRad: ruler.angleRad,
        angleSnap15: false,
        directionLocked: true,
        ellipseRx: 0,
        ellipseRy: 0,
        ellipseLastTheta: null,
      },
      initialWorld: projectPointOntoLine(startWorld, origin, ruler.angleRad),
    };
  }

  if (ruler.type === 'parallel') {
    return {
      session: {
        mode: 'parallel',
        origin: {...startWorld},
        angleRad: ruler.angleRad,
        angleSnap15: false,
        directionLocked: true,
        ellipseRx: 0,
        ellipseRy: 0,
        ellipseLastTheta: null,
      },
      initialWorld: {...startWorld},
    };
  }

  // Ellipse ruler
  const center = {x: ruler.centerX, y: ruler.centerY};
  let rx = ruler.ellipseRx;
  let ry = ruler.ellipseLockCircle ? ruler.ellipseRx : ruler.ellipseRy;

  if (ruler.ellipseConcentric) {
    const cosA = Math.cos(ruler.angleRad);
    const sinA = Math.sin(ruler.angleRad);
    const dx = startWorld.x - center.x;
    const dy = startWorld.y - center.y;
    const lx = dx * cosA + dy * sinA;
    const ly = -dx * sinA + dy * cosA;
    const normR = Math.hypot(lx / Math.max(4, rx), ly / Math.max(4, ry));
    const scale = Math.max(0.08, normR);
    rx = Math.max(6, rx * scale);
    ry = Math.max(6, ry * scale);
  }

  const proj = projectPointOntoEllipse(
    startWorld,
    center,
    rx,
    ry,
    ruler.angleRad
  );
  return {
    session: {
      mode: 'ellipse',
      origin: center,
      angleRad: ruler.angleRad,
      angleSnap15: false,
      directionLocked: true,
      ellipseRx: rx,
      ellipseRy: ry,
      ellipseLastTheta: proj.theta,
    },
    initialWorld: proj.point,
  };
}

/**
 * Constrains an incoming raw world sample using the active StrokeGuideSession.
 * May return multiple interpolated points (e.g. smooth arc sub-steps on fast ellipse drag).
 */
export function constrainStrokePoint(
  session: StrokeGuideSession,
  rawWorld: Point2D,
  zoom: number,
  brushSizeWorld: number
): Point2D[] {
  if (session.mode === 'none') {
    return [rawWorld];
  }

  if (session.mode === 'line' || session.mode === 'parallel') {
    return [projectPointOntoLine(rawWorld, session.origin, session.angleRad)];
  }

  if (session.mode === 'straight-realtime') {
    if (!session.directionLocked) {
      const dx = rawWorld.x - session.origin.x;
      const dy = rawWorld.y - session.origin.y;
      const screenDist = Math.hypot(dx, dy) * Math.max(0.1, zoom);
      if (screenDist < 6) {
        // Hold still until clear stroke direction emerges
        return [];
      }
      const rawAngle = Math.atan2(dy, dx);
      session.angleRad = session.angleSnap15
        ? snapAngleRad(rawAngle)
        : rawAngle;
      session.directionLocked = true;
    }
    return [projectPointOntoLine(rawWorld, session.origin, session.angleRad)];
  }

  // Ellipse mode with smooth arc interpolation
  const proj = projectPointOntoEllipse(
    rawWorld,
    session.origin,
    session.ellipseRx,
    session.ellipseRy,
    session.angleRad
  );
  const prevTheta = session.ellipseLastTheta;
  session.ellipseLastTheta = proj.theta;
  if (prevTheta === null) {
    return [proj.point];
  }
  const maxStep = Math.max(3, Math.min(18, brushSizeWorld * 0.65));
  return sampleEllipseArcPoints(
    session.origin,
    session.ellipseRx,
    session.ellipseRy,
    session.angleRad,
    prevTheta,
    proj.theta,
    maxStep
  );
}
