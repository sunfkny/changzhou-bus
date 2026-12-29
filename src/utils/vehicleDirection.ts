import type { LatLng, StationInfo } from "../types/bus";

function project({ longitude, latitude }: LatLng, paths: LatLng[][]) {
  let nearest = Infinity;
  let match:
    | {
        path: LatLng[];
        index: number;
        fraction: number;
        angle: number;
        distance: number;
      }
    | undefined;
  const rad = Math.PI / 180;
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1],
        b = path[i];
      const dx = b.longitude - a.longitude,
        dy = b.latitude - a.latitude;
      const lengthSquared = dx * dx + dy * dy;
      if (!lengthSquared) continue;
      const x = longitude - a.longitude,
        y = latitude - a.latitude;
      const t = Math.max(0, Math.min(1, (x * dx + y * dy) / lengthSquared));
      const distance = (x - t * dx) ** 2 + (y - t * dy) ** 2;
      if (distance >= nearest) continue;
      nearest = distance;
      const from = a.latitude * rad,
        to = b.latitude * rad;
      const east = Math.sin(dx * rad) * Math.cos(to);
      const north =
        Math.cos(from) * Math.sin(to) -
        Math.sin(from) * Math.cos(to) * Math.cos(dx * rad);
      // 方位角以正北为零，公交图标的车头朝右。
      const angle = (Math.atan2(east, north) / rad + 270) % 360;
      match = {
        path,
        index: i,
        fraction: t,
        angle,
        distance: Math.sqrt(distance) * 111000,
      };
    }
  }
  return match;
}

export function vehicleAngle(point: LatLng, paths: LatLng[][]) {
  return project(point, paths)?.angle ?? 0;
}

export function turn(from: number, to: number) {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

function meters(a: LatLng, b: LatLng) {
  return (
    Math.hypot(
      (a.longitude - b.longitude) * Math.cos((a.latitude * Math.PI) / 180),
      a.latitude - b.latitude,
    ) * 111000
  );
}

// 仅在同一段轨迹上按站序前进，避免在环线交叉处绕行整圈。
export function vehicleMotion(
  start: LatLng,
  end: LatLng,
  paths: LatLng[][],
  initialAngle: number,
) {
  const distance = meters(start, end);
  if (distance < 1 || distance > 350) return;
  const a = project(start, paths),
    b = project(end, paths);
  if (
    !a ||
    !b ||
    a.path !== b.path ||
    a.distance > 50 ||
    b.distance > 50 ||
    b.index + b.fraction < a.index + a.fraction
  )
    return;
  const points = [start, ...a.path.slice(a.index, b.index), end];
  const lengths = points.slice(1).map((p, i) => meters(points[i], p));
  const total = lengths.reduce((sum, x) => sum + x, 0);
  if (total > Math.min(450, distance * 2 + 40)) return;
  return (progress: number) => {
    let remaining = total * progress;
    let i = 0;
    while (i < lengths.length - 1 && remaining >= lengths[i])
      remaining -= lengths[i++];
    const p = points[i],
      q = points[i + 1];
    const t = lengths[i] ? Math.min(1, remaining / lengths[i]) : 1;
    const position = {
      longitude: p.longitude + (q.longitude - p.longitude) * t,
      latitude: p.latitude + (q.latitude - p.latitude) * t,
    };
    const angle = initialAngle + turn(initialAngle, b.angle) * progress;
    return { position: progress === 1 ? end : position, angle };
  };
}

export function routeBetween(
  vehicle: LatLng,
  nextSort: number | null,
  target: Pick<StationInfo, "LatLng" | "Sort">,
  stations: Pick<StationInfo, "LatLng" | "Sort">[],
  paths: LatLng[][],
) {
  const points = [target.LatLng];
  if (nextSort !== null) {
    for (const stop of stations) {
      if (
        (nextSort <= stop.Sort && stop.Sort < target.Sort) ||
        (target.Sort < stop.Sort && stop.Sort < nextSort)
      )
        points.push(stop.LatLng);
    }
  }

  const from = project(vehicle, paths);
  const to = project(target.LatLng, paths);
  if (!from || !to || from.distance > 100 || to.distance > 100) return points;
  // 只取两个投影之间的折点，避免把前后无关路段也纳入视野。
  const first = paths.indexOf(from.path);
  const last = paths.indexOf(to.path);
  const forward = first < last || (first === last && from.index <= to.index);
  const [a, b] = forward ? [from, to] : [to, from];
  for (let i = Math.min(first, last); i <= Math.max(first, last); i++) {
    const path = paths[i];
    const start = path === a.path ? a.index : 0;
    const end = path === b.path ? b.index : path.length;
    for (let j = start; j < end; j++) points.push(path[j]);
  }
  return points;
}
