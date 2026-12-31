import type { StationInfo, BusInfo, LineStop } from "@/types/bus";
import { haversineDistance } from "./haversine.ts";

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

export function scheduledDuration(
  sections: Record<number, LineStop>,
  target: number,
) {
  if (target <= 1) return null;
  let seconds = 0;
  for (let i = 2; i <= target; i++) {
    const eta = sections[i]?.preStationEta;
    if (typeof eta !== "number" || !Number.isFinite(eta) || eta <= 0)
      return null;
    seconds += eta;
  }
  return Math.ceil(seconds / 60);
}

export function scheduledArrival(departure: string, minutes: number) {
  const [h, m] = departure.split(":").map(Number);
  const total = h * 60 + m + minutes;
  const hour = String(Math.floor(total / 60) % 24).padStart(2, "0");
  return (
    (total >= 1440 ? "次日 " : "") +
    hour +
    ":" +
    String(total % 60).padStart(2, "0")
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
  // 始发站停场时的零秒到站时间无法确定发车时间。
  if (next === 0 && target > next && bus.nextEta === 0) return null;
  let seconds = bus.nextEta;
  for (let i = next + 1; i <= target; i++) {
    const section = sections?.[ordered[i].Sort];
    const eta = Number(section?.preStationEta);
    if (Number.isFinite(eta) && eta > 0) {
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

export function stationArrival(
  bus: BusInfo,
  stations: StationInfo[],
  targetSort: number,
  sections: Record<number, LineStop>,
  officialMinutes: number | null,
) {
  if (bus.nextSort === null || bus.nextSort > targetSort) return null;
  const time =
    officialMinutes ?? estimateArrivalTime(bus, stations, targetSort, sections);
  return {
    time,
    stops: targetSort - bus.nextSort + 1,
    estimated: officialMinutes === null && bus.nextSort !== targetSort,
  };
}
