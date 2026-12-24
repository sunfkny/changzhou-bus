import type { StationInfo, BusInfo, LineStop } from "@/types/bus";
import { haversineDistance } from "./haversine";

function getSegmentDistance(
  stationList: StationInfo[],
  currentIndex: number,
  nextIndex: number,
) {
  const nextStation = stationList[nextIndex];
  if (!nextStation) return 0;

  if (typeof nextStation.Distance === "number" && nextStation.Distance > 0) {
    return nextStation.Distance;
  }

  const currentStation = stationList[currentIndex];
  if (!currentStation) return 0;

  return haversineDistance(
    currentStation.LatLng.longitude,
    currentStation.LatLng.latitude,
    nextStation.LatLng.longitude,
    nextStation.LatLng.latitude,
  );
}

/**
 * 估算公交到站时间（分钟）
 */
export function estimateArrivalTime(
  bus: BusInfo,
  stationList: StationInfo[],
  targetSort: number,
  sections?: Record<number, LineStop>,
): number | null {
  if (bus.nextSort === null || bus.nextEta === null) return null;
  const ordered = [...stationList].sort((a, b) => a.Sort - b.Sort);
  const next = ordered.findIndex((s) => s.Sort === bus.nextSort);
  const target = ordered.findIndex((s) => s.Sort === targetSort);
  if (next < 0 || target < next) return null;
  // 始发站的到站时间不代表发车时间，无法据此预测后续站点。
  if (next === 0 && target > next) return null;
  let seconds = bus.nextEta;
  for (let i = next + 1; i <= target; i++) {
    const section = sections?.[ordered[i].Sort];
    const eta = section?.preStationEta;
    if (typeof eta === "number" && Number.isFinite(eta) && eta > 0) {
      seconds += eta;
    } else {
      const distance = Number(section?.preStationDistance);
      seconds +=
        ((Number.isFinite(distance) && distance > 0
          ? distance
          : getSegmentDistance(ordered, i - 1, i)) *
          60) /
          500 +
        30;
    }
  }
  return Math.ceil(seconds / 60);
}
