import type { LatLng } from "../types/bus";

export function vehicleAngle(
  { longitude, latitude }: LatLng,
  paths: LatLng[][],
) {
  let nearest = Infinity;
  let angle = 0;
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
      angle = (Math.atan2(east, north) / rad + 270) % 360;
    }
  }
  return angle;
}
