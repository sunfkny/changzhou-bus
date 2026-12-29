export interface View {
  center: [number, number];
  zoom: number;
}

export function currentView(map: AMap.Map): View {
  const p = map.getCenter();
  return { center: [p.getLng(), p.getLat()], zoom: map.getZoom() };
}

export function easeInOut(t: number) {
  return t * t * (3 - 2 * t);
}

export function animate(duration: number, update: (progress: number) => void) {
  if (!duration || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update(1);
    return () => {};
  }
  const start = performance.now();
  let frame = requestAnimationFrame(tick);
  function tick(now: number) {
    const t = Math.max(0, Math.min(1, (now - start) / duration));
    update(easeInOut(t));
    if (t < 1) frame = requestAnimationFrame(tick);
  }
  return () => cancelAnimationFrame(frame);
}

export function moveView(
  map: AMap.Map,
  target: View,
  duration: number,
  done: () => void,
) {
  const origin = currentView(map);
  const [x, y] = origin.center;
  // 跨城市定位时直接切换，避免沿途请求大量无关地图瓦片。
  const far = Math.hypot(target.center[0] - x, target.center[1] - y) > 0.5;
  return animate(far ? 0 : duration, (f) => {
    const zoom = origin.zoom + (target.zoom - origin.zoom) * f;
    const center: [number, number] = [
      x + (target.center[0] - x) * f,
      y + (target.center[1] - y) * f,
    ];
    if (origin.zoom === target.zoom) map.setCenter(center, true);
    else map.setZoomAndCenter(zoom, center, true);
    if (f === 1) done();
  });
}
