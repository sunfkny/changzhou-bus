<script setup lang="ts">
import {
  ref,
  computed,
  watch,
  watchEffect,
  onMounted,
  onUnmounted,
  nextTick,
  useTemplateRef,
} from "vue";
import { useRouter, useRoute } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  useGeolocation,
  useDocumentVisibility,
  useIntervalFn,
  useTimestamp,
  useTimeoutFn,
} from "@vueuse/core";
import {
  getLineList,
  getLineInfo,
  matchesStop,
  getListByLine,
  resolveRoute,
  getDynamicVehicle,
  gpsMaxAge,
  getLineGPSList,
  getDayPlanTime,
  getSchedulePlates,
  getTimeList,
} from "../api/bus";
import { LineType } from "../types/bus";
import type { StationInfo, BusInfo, LineStop, LatLng } from "../types/bus";
import { planGpsPoll, type GpsPolling } from "../utils/gpsPolling";
import { loadAMap } from "../utils/amap";
import { nearestStation } from "../utils/haversine";
import {
  vehicleAngle,
  vehicleMotion,
  turn,
  routeBetween,
} from "../utils/vehicleDirection";
import { animate, currentView, moveView, type View } from "../utils/mapMotion";
import {
  stationArrival,
  scheduledDuration,
  scheduledArrival,
} from "../utils/estimateArrivalTime";
import { wgs84ToGcj02 } from "../utils/gcj02";
import { useFavorites } from "../composables/useFavorites";
import MapPanel from "../components/MapPanel.vue";
import busIconUrl from "../assets/busQuery/vehicle.svg";

const props = defineProps<{
  lineId: string;
  lineType: string;
}>();

const router = useRouter();
const queryClient = useQueryClient();
const route = useRoute();
const { isFavorited, toggleFavorite } = useFavorites();

// --- Queries ---

const lineOptions = {
  staleTime: 10 * 60 * 1000,
  enabled: computed(() => !!props.lineId && !!props.lineType),
  retry: 1,
};
const lineInfoQuery = useQuery({
  ...lineOptions,
  queryKey: computed(() => [
    "lineInfo",
    Number(props.lineId),
    Number(props.lineType),
  ]),
  queryFn: ({ signal }) =>
    getLineList(
      {
        Line_Id: Number(props.lineId),
        Line_Type: Number(props.lineType),
      },
      signal,
    ),
});

const stationsQuery = useQuery({
  ...lineOptions,
  queryKey: computed(() => [
    "stations",
    Number(props.lineId),
    Number(props.lineType),
  ]),
  queryFn: ({ signal }) =>
    getListByLine(Number(props.lineId), Number(props.lineType), signal),
});

const gpsQuery = useQuery({
  ...lineOptions,
  queryKey: computed(() => [
    "gps",
    Number(props.lineId),
    Number(props.lineType),
  ]),
  queryFn: ({ signal }) =>
    getLineGPSList(Number(props.lineId), Number(props.lineType), signal),
});

const showSchedule = ref(false);
const now = useTimestamp({
  scheduler: (update) => useIntervalFn(update, 1000),
});
const shanghaiTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const localMinute = computed(() => shanghaiTime.format(now.value));
const serviceDay = computed(() => localMinute.value.slice(0, 10));
const clock = computed(() => localMinute.value.slice(-5));
const scheduleQuery = useQuery({
  queryKey: computed(() => [
    "schedule",
    serviceDay.value,
    Number(props.lineId),
    Number(props.lineType),
  ]),
  queryFn: () => getDayPlanTime(Number(props.lineId), Number(props.lineType)),
  enabled: computed(() => showSchedule.value && lineInfoQuery.isSuccess.value),
});

const currentLine = computed(() => lineInfoQuery.data.value?.[0] ?? null);
function validRoutePoint(point?: LatLng) {
  return (
    !!point &&
    point.longitude > 0 &&
    point.longitude <= 180 &&
    point.latitude > 0 &&
    point.latitude <= 90
  );
}
const stations = computed(
  () =>
    stationsQuery.data.value?.filter((s) => validRoutePoint(s?.LatLng)) ?? [],
);
const visibility = useDocumentVisibility();
const realtimeOptions = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
};
const routeQuery = useQuery({
  ...realtimeOptions,
  queryKey: computed(() => [
    "stationRoute",
    props.lineId,
    props.lineType,
    currentLine.value?.Line_Name,
    currentLine.value?.Start_Station_Name,
    currentLine.value?.End_Station_Name,
  ]),
  enabled: computed(() => !!currentLine.value && stations.value.length > 0),
  queryFn: ({ signal }) =>
    resolveRoute(currentLine.value!, stations.value, signal),
  staleTime: 30 * 60 * 1000,
  refetchInterval: (q) => (q.state.error ? 30000 : false),
});
const detailQuery = useQuery({
  ...realtimeOptions,
  queryKey: computed(() => [
    "lineDetail",
    routeQuery.data.value?.routeId,
    routeQuery.data.value?.direction,
  ]),
  enabled: computed(
    () => routeQuery.isSuccess.value && visibility.value === "visible",
  ),
  queryFn: ({ signal }) => getLineInfo(routeQuery.data.value!, signal),
  refetchInterval: 30000,
});
const detail = computed(() =>
  detailQuery.isError.value ? undefined : detailQuery.data.value,
);
const sections = computed(() => {
  const result: Record<number, LineStop> = {};
  const data = detail.value;
  if (!data) return result;
  let previous = false;
  for (const station of stations.value) {
    const stop = data.stations[station.Sort];
    const valid =
      !!stop &&
      stop.seqNo === station.Sort &&
      matchesStop(stop.stopName, station, stop);
    if (valid && previous) result[station.Sort] = stop;
    previous = valid;
  }
  return result;
});
type VehicleSnapshot = { vehicles: BusInfo[]; polling: GpsPolling };
const busQuery = useQuery({
  ...realtimeOptions,
  queryKey: computed(() => [
    "buses",
    Number(props.lineId),
    Number(props.lineType),
    routeQuery.data.value?.routeId,
    routeQuery.data.value?.direction,
  ]),
  enabled: computed(
    () => routeQuery.isSuccess.value && visibility.value === "visible",
  ),
  queryFn: async ({ signal, queryKey }): Promise<VehicleSnapshot> => {
    const previous = queryClient.getQueryData<VehicleSnapshot>(queryKey);
    const started = Date.now();
    const vehicles = await getDynamicVehicle(
      routeQuery.data.value!,
      stations.value,
      signal,
      detail.value,
    );
    const timestamp = vehicles.reduce(
      (latest, bus) => Math.max(latest, bus.gpsTimestamp),
      0,
    );
    const tracked = trackedBus.value?.bus;
    const sample =
      tracked &&
      vehicles.find(
        (bus) => bus.BusId === tracked.BusId && bus.plateNo === tracked.plateNo,
      );
    const received = Date.now();
    const polling = planGpsPoll(
      previous?.polling,
      timestamp,
      started,
      received,
      sample,
    );
    return { vehicles, polling };
  },
  staleTime: ({ state }) =>
    state.data && !state.error
      ? Math.max(0, state.data.polling.nextAt - state.dataUpdatedAt)
      : 0,
  refetchInterval: ({ state }) => {
    if (state.fetchStatus !== "idle") return false;
    if (state.error) return 15000;
    if (!state.data) return false;
    return Math.max(500, state.data.polling.nextAt - Date.now());
  },
});
const realtimeError = computed(
  () => routeQuery.error.value ?? busQuery.error.value,
);

const buses = computed<BusInfo[]>((previous) => {
  const fresh =
    busQuery.data.value?.vehicles.filter(
      (b) => now.value - b.gpsTimestamp <= gpsMaxAge,
    ) ?? [];
  return previous?.length === fresh.length &&
    fresh.every((bus, i) => bus === previous[i])
    ? previous
    : fresh;
});

// --- Map state ---

const mapRef = useTemplateRef("mapRef");
const stationListEl = useTemplateRef("stationListEl");

// AMap 实例和覆盖物不可响应式 — Vue Proxy 会破坏 AMap 内部状态
let map: AMap.Map | null = null;
let markers: AMap.Marker[] = [];
type BusMarker = {
  marker: AMap.Marker;
  bus: BusInfo;
  position: LatLng;
  angle: number;
  destinationAngle: number;
  stop: () => void;
};
const busMarkers = new Map<string, BusMarker>();
let accuracyCircle: AMap.Circle | null = null;
let userMarker: AMap.Marker | null = null;
let polylines: AMap.Polyline[] = [];
let stationMarkerRefs: Array<{ marker: AMap.Marker; station: StationInfo }> =
  [];

const mapReady = ref(false);
const mapFailed = ref(false);
let hasDrawn = false;
const viewLabels = {
  overview: "全线",
  local: "局部",
  follow: "跟车",
  both: "同屏",
};
type ViewMode = keyof typeof viewLabels;
const viewMode = ref<ViewMode | "manual">("overview");
let localView: View | undefined;
let resizeFrame = 0;
let stopCamera = () => {};
let moving = false;
const mapZoom = ref(0);
const showNames = computed(
  () => mapZoom.value >= (viewMode.value === "both" ? 14.75 : 15),
);

const showStationList = ref(false);

const stationFilter = ref("");
const visibleStations = computed(() =>
  stations.value.filter(
    (s) =>
      s.Station_Name.includes(stationFilter.value.trim()) ||
      s.Sort.toString() === stationFilter.value.trim(),
  ),
);
function queryWithoutBus() {
  const query = { ...route.query };
  delete query.bus;
  return query;
}
function trackingOrigin() {
  return (
    trackedBus.value?.origin ?? {
      path: route.path,
      query: queryWithoutBus(),
    }
  );
}
function trackBus(bus: BusInfo, origin = trackingOrigin()) {
  stopLocating();
  const switching = !!trackedBus.value;
  trackedBus.value = {
    bus,
    origin,
  };
  followBus(!switching);
  const id = String(bus.BusId);
  if (route.query.bus !== id)
    router.replace({ query: { ...route.query, bus: id } });
}
async function cancelTracking() {
  const origin = trackedBus.value?.origin;
  pauseFollowing();
  trackedBus.value = null;
  if (origin && route.path !== origin.path) await router.replace(origin);
  else if (route.query.bus !== undefined)
    await router.replace({ query: queryWithoutBus() });
}

const geo = useGeolocation({ enableHighAccuracy: true, timeout: 10000 });
const userPosition = computed(() => {
  const { longitude, latitude } = geo.coords.value;
  if (
    geo.error.value ||
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    Math.abs(longitude) > 180 ||
    Math.abs(latitude) > 90 ||
    (longitude === 0 && latitude === 0)
  )
    return null;
  return wgs84ToGcj02(longitude, latitude);
});
const pinnedStationId = computed(() => route.query.station);
function unpinStation() {
  const query = { ...route.query };
  delete query.station;
  router.replace({ query });
}
const selectedStation = computed(() => {
  const id = pinnedStationId.value;
  if (id)
    return stations.value.find((s) => String(s.Station_Id) === id) ?? null;
  return nearestStation(stations.value, userPosition.value);
});

// --- Computed ---

const gpsData = computed(() => gpsQuery.data.value ?? []);
const routePaths = computed(() =>
  gpsData.value.map(({ gps }) =>
    (gps ?? "")
      .split(";")
      .map((pair) => {
        const [longitude, latitude] = pair.split(",").map(Number);
        return { longitude, latitude };
      })
      .filter(validRoutePoint),
  ),
);

const mapIssue = computed(() => {
  if (mapFailed.value) return { message: "地图加载失败", retry: initMap };
  if (
    stationsQuery.isError.value ||
    (stationsQuery.isSuccess.value && !stations.value.length)
  )
    return { message: "站点加载失败", retry: stationsQuery.refetch };
  if (
    gpsQuery.isError.value ||
    (gpsQuery.isSuccess.value &&
      !routePaths.value.some((path) => path.length >= 2))
  )
    return { message: "线路轨迹加载失败", retry: gpsQuery.refetch };
  if (
    lineInfoQuery.isError.value ||
    (lineInfoQuery.isSuccess.value && !currentLine.value)
  )
    return { message: "线路信息加载失败", retry: lineInfoQuery.refetch };
  if (routeQuery.isError.value)
    return { message: "实时线路查询失败", retry: routeQuery.refetch };
  if (busQuery.isError.value)
    return { message: "车辆位置更新失败", retry: busQuery.refetch };
  return null;
});

const timetableQuery = useQuery({
  ...realtimeOptions,
  queryKey: computed(() => [
    "timetable",
    props.lineId,
    props.lineType,
    serviceDay.value,
  ]),
  enabled: computed(() => showSchedule.value && !!currentLine.value),
  queryFn: ({ signal }) => getTimeList(currentLine.value!, signal),
  staleTime: 5 * 60 * 1000,
});
const fullDay = computed(() => !!timetableQuery.data.value?.times.length);
const duration = computed(() =>
  scheduledDuration(sections.value, selectedStation.value?.Sort ?? 0),
);
const plateQuery = useQuery({
  ...realtimeOptions,
  queryKey: computed(() => [
    "schedulePlates",
    routeQuery.data.value?.routeId,
    serviceDay.value,
  ]),
  enabled: computed(
    () =>
      showSchedule.value &&
      routeQuery.isSuccess.value &&
      !busQuery.isError.value &&
      !!scheduleQuery.data.value?.length,
  ),
  queryFn: ({ signal }) =>
    getSchedulePlates(routeQuery.data.value!.routeId, signal),
  staleTime: 60000,
});
const schedule = computed(() => {
  const plans = new Map(
    (scheduleQuery.data.value ?? [])
      .filter((p) => p.Plan_Time.startsWith(serviceDay.value + " "))
      .map((p) => [p.Plan_Time.slice(11, 16), p] as const),
  );
  const times = fullDay.value
    ? timetableQuery.data.value!.times
    : [...plans.keys()].sort();
  return times.map((time) => {
    const plan = plans.get(time);
    return {
      time,
      arrival:
        duration.value === null ? null : scheduledArrival(time, duration.value),
      plan,
      plate: plan && plateQuery.data.value?.get(String(plan.BusId)),
    };
  });
});
const locating = ref(false);
const locationMessage = ref("");
let lookup: AbortController | undefined;
watch(showSchedule, () => {
  lookup?.abort();
  locating.value = false;
  locationMessage.value = "";
});
onUnmounted(() => lookup?.abort());

async function locateScheduledBus(deviceNo: string, plate: string) {
  const line = currentLine.value;
  const active = routeQuery.data.value;
  if (!line || !active || locating.value) return;
  lookup = new AbortController();
  const { signal } = lookup;
  locating.value = true;
  locationMessage.value = "正在查询车辆位置…";
  try {
    const directions = [active.direction, 1 - active.direction];
    const results = await Promise.allSettled(
      directions.map(async (direction) => {
        const vehicles = await getDynamicVehicle(
          { ...active, direction },
          stations.value,
          signal,
        );
        return vehicles
          .filter((b) => b.deviceNo === deviceNo && b.plateNo === plate)
          .map((bus) => ({ bus, direction }));
      }),
    );
    if (signal.aborted) return;
    const matches = results
      .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
      .sort((a, b) => b.bus.gpsTimestamp - a.bus.gpsTimestamp);
    if (
      !matches.length ||
      matches[0].bus.gpsTimestamp === matches[1]?.bus.gpsTimestamp
    ) {
      locationMessage.value = results.some((r) => r.status === "rejected")
        ? "车辆位置查询失败"
        : plate + " 暂无可靠的实时定位";
      return;
    }
    const { bus, direction } = matches[0];
    const origin = trackingOrigin();
    if (direction !== active.direction) {
      const type =
        line.Line_Type === LineType.DOWN ? LineType.UP : LineType.DOWN;
      const lines = await getLineList({
        Line_Id: line.Line_Id,
        Line_Type: type,
      });
      const reverse = lines.find(
        (l) => l.Line_Type === type && l.Line_Id === line.Line_Id,
      );
      if (!reverse) throw Error();
      const stops = await getListByLine(reverse.Line_Id, type);
      const mapping = await resolveRoute(reverse, stops, signal);
      if (signal.aborted) return;
      if (mapping.routeId !== active.routeId || mapping.direction !== direction)
        throw Error();
      await router.replace({
        name: "map",
        params: { lineId: reverse.Line_Id, lineType: type },
      });
      await nextTick();
    }
    if (signal.aborted) return;
    showSchedule.value = false;
    trackBus(
      direction === active.direction
        ? bus
        : { ...bus, nextSort: null, nextEta: null, nextDistance: null },
      origin,
    );
  } catch {
    if (!signal.aborted) locationMessage.value = "无法确认车辆位置和方向";
  } finally {
    if (!signal.aborted) locating.value = false;
  }
}
const trackedBus = ref<{
  origin: {
    path: string;
    query: typeof route.query;
  };
  bus: BusInfo;
} | null>(null);
const viewOptions = computed<ViewMode[]>(() =>
  trackedBus.value ? ["overview", "follow", "both"] : ["overview", "local"],
);
watch(buses, (list) => {
  const target = trackedBus.value;
  if (!target) return;
  const bus = list.find(
    (b) => b.BusId === target.bus.BusId && b.plateNo === target.bus.plateNo,
  );
  if (bus && bus.gpsTimestamp >= target.bus.gpsTimestamp) {
    target.bus = bus;
  }
});
watchEffect(() => {
  if (
    trackedBus.value &&
    now.value - trackedBus.value.bus.gpsTimestamp > gpsMaxAge
  )
    cancelTracking();
});
const nextIndex = computed(() =>
  schedule.value.findIndex((item) => item.time >= clock.value),
);
const scheduleList = useTemplateRef("scheduleList");
watch(
  [scheduleList, fullDay],
  ([list]) => {
    if (!list || !fullDay.value) return;
    const row = list.querySelector<HTMLElement>("[data-next]");
    list.scrollTop = row
      ? Math.max(0, row.offsetTop - row.offsetHeight)
      : list.scrollHeight;
  },
  { flush: "post" },
);

const selectedBusForInfo = computed(() => trackedBus.value?.bus ?? null);
const gpsAge = computed(() =>
  Math.max(
    0,
    Math.floor(
      (now.value - (selectedBusForInfo.value?.gpsTimestamp ?? now.value)) /
        1000,
    ),
  ),
);
let swipeStart: Touch | undefined;
function swipeBus(event: TouchEvent) {
  const start = swipeStart;
  swipeStart = undefined;
  const end = event.changedTouches[0];
  if (!start || !end) return;
  const dx = end.clientX - start.clientX;
  if (
    Math.abs(dx) < 45 ||
    Math.abs(dx) < Math.abs(end.clientY - start.clientY) * 1.5
  )
    return;
  const current = trackedBus.value?.bus.BusId;
  const arrivals = selectedStationBuses.value.map((item) => item.bus);
  const list =
    arrivals.length > 1 && arrivals.some((b) => b.BusId === current)
      ? arrivals
      : buses.value;
  if (list.length < 2) return;
  const i = list.findIndex((b) => b.BusId === current);
  trackBus(
    list[(Math.max(0, i) + (dx < 0 ? 1 : -1) + list.length) % list.length],
  );
}

const selectedBusNextStationName = computed(
  () =>
    stations.value.find((s) => s.Sort === selectedBusForInfo.value?.nextSort)
      ?.Station_Name ?? "-",
);
function officialEta(bus: BusInfo) {
  const segment = detail.value;
  const sort = selectedStation.value?.Sort;
  if (
    !segment ||
    !sort ||
    sort !== segment.targetSeqNo ||
    sections.value[sort]?.stationId !== segment.targetStationId ||
    !bus.nextSort ||
    bus.nextSort <= 1 ||
    bus.nextSort >= sort
  )
    return null;
  const entry = segment.stations[bus.nextSort]?.buses?.find(
    (b) =>
      b.busId === bus.BusId &&
      b.direction === segment.direction &&
      b.nextSngSeqNo === bus.nextSort &&
      Date.parse(b.gpsTime?.replace(" ", "T") + "+08:00") === bus.gpsTimestamp,
  );
  const seconds = entry?.toEBoardEta;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0
    ? Math.ceil(seconds / 60)
    : null;
}
function arrivalForSelectedStation(bus: BusInfo) {
  const target = selectedStation.value;
  return target
    ? stationArrival(
        bus,
        stations.value,
        target.Sort,
        sections.value,
        officialEta(bus),
      )
    : null;
}
const selectedBusArrival = computed(() =>
  selectedBusForInfo.value
    ? arrivalForSelectedStation(selectedBusForInfo.value)
    : null,
);
const gpsTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour12: false,
  timeStyle: "medium",
});

const currentDirection = computed(() => {
  const s = stations.value;
  if (s.length === 0) return "--";
  return `${s[0].Station_Name} → ${s[s.length - 1].Station_Name}`;
});

const selectedStationBuses = computed(() => {
  if (!selectedStation.value) return [];

  const results = buses.value.flatMap((bus) => {
    const arrival = arrivalForSelectedStation(bus);
    return arrival?.time == null
      ? []
      : [{ bus, ...arrival, time: arrival.time }];
  });
  return results.sort((a, b) => a.time - b.time);
});

// --- Map helpers ---

function getStationMarkerContent(station: StationInfo) {
  const isTerminal =
    station.Sort === 1 || station.Sort === stations.value.length;
  const isSelected = selectedStation.value?.Station_Id === station.Station_Id;

  const content = document.createElement("div");
  content.className =
    "route-stop" +
    (isTerminal ? " terminal" : "") +
    (isSelected ? " selected" : "");
  if (isTerminal) content.textContent = String(station.Sort);
  const label = document.createElement("span");
  label.textContent = station.Station_Name;
  content.append(label);
  return {
    content,
    offset: new window.AMap.Pixel(
      isTerminal ? -12 : isSelected ? -8 : -6,
      isTerminal ? -12 : isSelected ? -8 : -6,
    ),
  };
}

function getBusMarkerContent() {
  const icon = document.createElement("img");
  icon.src = busIconUrl;
  icon.className = "vehicle-icon";
  icon.alt = "公交车";
  return icon;
}

// --- Watchers ---

watch(selectedStation, (current, previous) => {
  stationMarkerRefs.forEach(({ marker, station }) => {
    if (
      station.Station_Id !== current?.Station_Id &&
      station.Station_Id !== previous?.Station_Id
    )
      return;
    const { content, offset } = getStationMarkerContent(station);
    marker.setContent(content);
    marker.setOffset(offset);
  });
});

const trafficColors: Record<string, string> = {
  正常: "#16a34a",
  畅通: "#16a34a",
  缓行: "#eab308",
  拥堵: "#f97316",
  严重拥堵: "#dc2626",
};
watch([() => props.lineId, () => props.lineType], ([line], [previous]) => {
  stopCamera();
  moving = false;
  clearVehicles();
  stopLocating();
  trackedBus.value = null;
  if (line !== previous) {
    localView = undefined;
    hasDrawn = false;
    viewMode.value = "overview";
  } else if (viewMode.value === "follow" || viewMode.value === "both")
    viewMode.value = "manual";
});
watch(
  [stations, gpsData, mapReady],
  ([stops, paths, ready], [prevStops, prevPaths, wasReady]) => {
    if (!ready) return;
    if (!wasReady || stops !== prevStops) drawStations();
    if (!wasReady || paths !== prevPaths) drawPaths();
    if (!hasDrawn && viewMode.value === "overview" && !trackedBus.value)
      fitRoute();
  },
  { flush: "post" },
);
watch([buses, mapReady, routePaths, () => trackedBus.value?.bus.LatLng], () => {
  if (mapReady.value) updateBusMarkers();
});
watch(mapReady, (ready) => {
  if (ready && trackedBus.value) followBus(true);
});
watch(
  [selectedStation, stations],
  () => {
    if (viewMode.value !== "both") return;
    const view = followView();
    if (view) goToView(view, 300);
  },
  { flush: "post" },
);

watchEffect(() => {
  if (showStationList.value && selectedStation.value && stationListEl.value) {
    nextTick(() => {
      const el = stationListEl.value?.querySelector(
        `[data-station-id="${selectedStation.value?.Station_Id}"]`,
      );
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  }
});

// --- Lifecycle ---

watch([userPosition, mapReady], ([pos, ready]) => {
  if (!map || !ready) return;
  if (accuracyCircle) map.remove(accuracyCircle);
  accuracyCircle = null;
  if (!pos) {
    if (viewMode.value === "both") {
      viewMode.value = "follow";
      syncFollow();
    }
    if (userMarker) map.remove(userMarker);
    userMarker = null;
    return;
  }
  if (userMarker) {
    userMarker.setPosition([pos.lng, pos.lat]);
  } else {
    userMarker = new window.AMap.Marker({
      position: [pos.lng, pos.lat],
      content: `<div style="width:20px;height:20px;background:#3B82F6;border:3px solid white;border-radius:50%;box-shadow:0 2px 8px rgba(59,130,246,0.5)"></div>`,
      offset: new window.AMap.Pixel(-10, -10),
      zIndex: 300,
    });
    map.add(userMarker);
  }
  const accuracy = geo.coords.value.accuracy;
  if (Number.isFinite(accuracy) && accuracy > 0) {
    accuracyCircle = new window.AMap.Circle({
      center: [pos.lng, pos.lat],
      radius: accuracy,
      strokeColor: "#2563eb",
      strokeOpacity: 0.3,
      strokeWeight: 1,
      fillColor: "#3b82f6",
      fillOpacity: 0.12,
      bubble: true,
    });
    map.add(accuracyCircle);
  }
  if (waitingForLocation.value) centerOnUser(pos);
  else if (viewMode.value === "both") syncFollow();
});

onMounted(initMap);

onUnmounted(() => {
  cancelAnimationFrame(resizeFrame);
  stopCamera();
  clearVehicles();
  map?.destroy();
  map = null;
});

// --- Map ---

async function initMap() {
  if (map) return;
  mapFailed.value = false;
  try {
    await loadAMap();
    if (!mapRef.value) return;
    map = new window.AMap.Map(mapRef.value, {
      mapStyle: "amap://styles/normal",
      viewMode: "2D",
    });
    map.on("dragstart", () => {
      if (!pinch) pauseFollowing();
    });
    map.on("resize", () => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        if (viewMode.value === "overview") fitRoute();
        else syncFollow();
      });
    });
    map.on("zoomend", () => {
      mapZoom.value = map?.getZoom() ?? 0;
      if (viewMode.value === "follow") syncFollow();
    });
    mapReady.value = true;
  } catch {
    mapFailed.value = true;
    stopLocating();
  }
}

function drawPaths() {
  if (!map) return;
  if (polylines.length) map.remove(polylines);
  polylines = [];

  gpsData.value.forEach((route, index) => {
    const path = routePaths.value[index].map(
      (p) => new window.AMap.LngLat(p.longitude, p.latitude),
    );

    if (path.length < 2) return;
    const polyline = new window.AMap.Polyline({
      path,
      strokeColor: route.Type === 1 ? "#FF8853" : "#3B82F6",
      strokeWeight: 8,
      isOutline: true,
      outlineColor: "#ffffff",
      borderWeight: 2,
      strokeOpacity: 1,
      lineJoin: "round",
      lineCap: "round",
      showDir: true,
      strokeStyle: route.Type === 1 ? "dashed" : "solid",
      strokeDasharray: [10, 5],
    });
    polylines.push(polyline);
  });
  if (polylines.length) map.add(polylines);
}

function drawStations() {
  if (!map) return;
  if (markers.length) map.remove(markers);
  markers = [];
  stationMarkerRefs = [];

  stations.value.forEach((station) => {
    const { content, offset } = getStationMarkerContent(station);
    const marker = new window.AMap.Marker({
      position: [station.LatLng.longitude, station.LatLng.latitude],
      content,
      offset,
    });
    marker.on("click", () => onStationClick(station));
    markers.push(marker);
    stationMarkerRefs.push({ marker, station });
  });
  if (markers.length) map.add(markers);
}

function goToView(target: View, duration = 400) {
  if (!map) return;
  stopCamera();
  moving = true;
  const m = map;
  stopCamera = moveView(m, target, duration, () => {
    moving = false;
    syncFollow();
  });
}

function onManualZoom() {
  stopLocating();
  stopCamera();
  moving = false;
  if (viewMode.value !== "follow" && viewMode.value !== "local")
    viewMode.value = "manual";
}

function touchGeometry(touches: TouchList) {
  const [a, b] = [touches[0], touches[1]];
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    span: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  };
}
let pinch: ReturnType<typeof touchGeometry> | undefined;

function startPinch(event: TouchEvent) {
  if (event.touches.length !== 2) return;
  pinch = touchGeometry(event.touches);
  onManualZoom();
}

function movePinch(event: TouchEvent) {
  if (!pinch || event.touches.length !== 2) return;
  const point = touchGeometry(event.touches);
  const drift = Math.hypot(point.x - pinch.x, point.y - pinch.y);
  if (drift > 12 + Math.abs(point.span - pinch.span) * 0.5) {
    pinch = undefined;
    pauseFollowing();
  }
}

function endPinch() {
  if (!pinch) return;
  pinch = undefined;
  if (viewMode.value === "follow") syncFollow();
}

function pauseFollowing() {
  stopLocating();
  stopCamera();
  moving = false;
  viewMode.value = "manual";
}

const routeHeader = useTemplateRef("routeHeader");
const locationControl = useTemplateRef("locationControl");

function sidebarWidth() {
  if (!mapRef.value || !routeHeader.value) return 0;
  const header = routeHeader.value.getBoundingClientRect();
  const bounds = mapRef.value.getBoundingClientRect();
  return header.bottom > bounds.top ? header.right - bounds.left : 0;
}

function focusedView(center: View["center"], zoom: number): View {
  const offset = sidebarWidth() / 2;
  if (!map || !offset) return { center, zoom };
  const pixel = map.lngLatToPixel(center, zoom);
  const point = map.pixelToLngLat([pixel.getX() - offset, pixel.getY()], zoom);
  return { center: [point.getLng(), point.getLat()], zoom };
}

function fitPadding(height: number, both: boolean) {
  const controls =
    mapRef.value && locationControl.value
      ? mapRef.value.getBoundingClientRect().bottom -
        locationControl.value.getBoundingClientRect().top
      : 0;
  const margin = both ? 76 : 30;
  const sidebar = sidebarWidth();
  const width = (mapRef.value?.clientWidth ?? 0) - sidebar;
  const horizontal = both
    ? Math.min(margin, Math.max(48, width * 0.14))
    : margin;
  const bottom = Math.min(controls + (both ? 64 : 30), height * 0.55);
  return [
    Math.min(margin, height * 0.22),
    bottom,
    sidebar + horizontal,
    horizontal,
  ];
}

function fitRoute() {
  if (!map || (!markers.length && !polylines.length)) return;
  const fit = map.getFitZoomAndCenterByOverlays(
    [...markers, ...polylines],
    fitPadding(map.getSize().getHeight(), false),
    17,
  );
  if (!fit) return;
  const [zoom, center] = fit;
  viewMode.value = "overview";
  goToView(
    { center: [center.getLng(), center.getLat()], zoom },
    hasDrawn ? 400 : 0,
  );
  hasDrawn = true;
}

function selectView(mode: ViewMode) {
  if (!map) return;
  stopLocating();
  if (mode === "follow" || mode === "both") {
    chooseFollow(mode === "both");
    return;
  }
  if (mode === "overview") {
    if (!trackedBus.value && viewMode.value !== "overview")
      localView = currentView(map);
    fitRoute();
    return;
  }
  if (viewMode.value === "manual") localView = currentView(map);
  viewMode.value = "local";
  const station = selectedStation.value?.LatLng;
  const point = userPosition.value;
  const fallback = currentView(map);
  goToView(
    localView ??
      focusedView(
        point
          ? [point.lng, point.lat]
          : station
            ? [station.longitude, station.latitude]
            : fallback.center,
        16,
      ),
  );
}

// 取景用的折线不挂载到地图，车辆动画期间复用同一份区间数据。
const routeExtent = computed(() => {
  const bus = trackedBus.value?.bus;
  const stop = selectedStation.value;
  if (!mapReady.value || !bus || !stop) return;
  const points = routeBetween(
    bus.LatLng,
    bus.nextSort,
    stop,
    stations.value,
    routePaths.value,
  );
  if (points.length < 2) return;
  return new window.AMap.Polyline({
    path: points.map((p) => new window.AMap.LngLat(p.longitude, p.latitude)),
  });
});

const preferBoth = ref(true);
function followView(zoomLevel = 16): View | undefined {
  const target = trackedBus.value?.bus;
  if (!map || !target) return;
  const entry = busMarkers.get(target.BusId);
  const pos = entry?.position ?? target.LatLng;
  if (viewMode.value === "both" && userMarker && entry) {
    const stop = stationMarkerRefs.find(
      ({ station }) => station.Station_Id === selectedStation.value?.Station_Id,
    );
    const points: (AMap.Marker | AMap.Polyline)[] = [entry.marker, userMarker];
    if (stop) points.push(stop.marker);
    if (routeExtent.value) points.push(routeExtent.value);
    const fit = map.getFitZoomAndCenterByOverlays(
      points,
      fitPadding(map.getSize().getHeight(), true),
      17,
    );
    if (!fit) return;
    const [zoom, center] = fit;
    return {
      zoom: Math.min(17, zoom),
      center: [center.getLng(), center.getLat()],
    };
  }
  return focusedView([pos.longitude, pos.latitude], zoomLevel);
}
function syncFollow() {
  if (!map || moving || pinch || !["follow", "both"].includes(viewMode.value))
    return;
  const target = followView(map.getZoom());
  if (!target) return;
  if (
    viewMode.value === "both" &&
    (target.zoom < map.getZoom() - 0.06 || target.zoom > map.getZoom() + 0.5)
  ) {
    map.setZoomAndCenter(target.zoom, target.center, true);
  } else map.setCenter(target.center, true);
}
function followBus(initial = false) {
  if (!trackedBus.value) return;
  stopLocating();
  viewMode.value = preferBoth.value && userPosition.value ? "both" : "follow";
  const zoom = !initial && map && map.getZoom() >= 15 ? map.getZoom() : 16;
  const target = followView(zoom);
  if (target) goToView(target);
}
function chooseFollow(both: boolean) {
  preferBoth.value = both;
  if (both && !userPosition.value) {
    locateUser(true);
    return;
  }
  followBus();
}

function clearVehicles() {
  for (const entry of busMarkers.values()) {
    entry.stop();
    map?.remove(entry.marker);
  }
  busMarkers.clear();
}

function updateBusMarkers() {
  if (!map) return;
  const active = trackedBus.value?.bus;
  const list = new Map(buses.value.map((b) => [b.BusId, b]));
  if (active) list.set(active.BusId, active);
  for (const [id, entry] of busMarkers) {
    if (list.has(id)) continue;
    entry.stop();
    map.remove(entry.marker);
    busMarkers.delete(id);
  }
  for (const [id, bus] of list) {
    const selected = id === active?.BusId;
    let entry = busMarkers.get(id);
    const end = bus.LatLng;
    const angle = vehicleAngle(end, routePaths.value);
    if (!entry) {
      const marker = new window.AMap.Marker({
        position: [end.longitude, end.latitude],
        angle,
        content: getBusMarkerContent(),
        anchor: "center",
        zIndex: 110,
      });
      entry = {
        marker,
        bus,
        angle,
        destinationAngle: angle,
        position: end,
        stop: () => {},
      };
      busMarkers.set(id, entry);
      marker.on("click", () => {
        const current = busMarkers.get(id);
        if (current) trackBus(current.bus);
      });
      map.add(marker);
    }
    const { marker } = entry;
    const icon = marker.getContent() as HTMLElement;
    icon.classList.toggle("tracking-bus", selected);
    marker.setzIndex(selected ? 350 : 110);
    if (entry.bus.LatLng === end && entry.destinationAngle === angle) {
      entry.bus = bus;
      continue;
    }
    entry.destinationAngle = angle;
    entry.stop();
    const previous = entry.bus;
    entry.bus = bus;
    const path =
      bus.gpsTimestamp > previous.gpsTimestamp &&
      bus.gpsTimestamp - previous.gpsTimestamp < 30000
        ? vehicleMotion(entry.position, end, routePaths.value, entry.angle)
        : undefined;
    const startAngle = entry.angle;
    const change = turn(startAngle, angle);
    entry.stop = animate(path ? 1800 : change ? 300 : 0, (t) => {
      const frame = path?.(t);
      const pos = frame?.position ?? end;
      entry.position = pos;
      entry.angle = frame?.angle ?? startAngle + change * t;
      marker.setPosition([pos.longitude, pos.latitude]);
      marker.setAngle(entry.angle);
      if (trackedBus.value?.bus.BusId === id) syncFollow();
    });
  }
  syncFollow();
}

// --- Interactions ---

function onStationClick(station: StationInfo) {
  stopLocating();
  showStationList.value = false;
  router.replace({ query: { ...route.query, station: station.Station_Id } });
  if (!trackedBus.value && map) {
    viewMode.value = "local";
    goToView(
      focusedView(
        [station.LatLng.longitude, station.LatLng.latitude],
        Math.max(15, map.getZoom()),
      ),
      300,
    );
  }
}

const locateHint = ref("");
const { start: clearHintLater } = useTimeoutFn(
  () => {
    locateHint.value = "";
  },
  5000,
  { immediate: false },
);
function showLocateError(message: string) {
  stopLocating();
  locateHint.value = message;
  clearHintLater();
}
const {
  isPending: waitingForLocation,
  start: waitForLocation,
  stop: stopLocating,
} = useTimeoutFn(() => showLocateError("定位超时，请重试"), 12000, {
  immediate: false,
});
watch(geo.error, (error) => {
  if (!waitingForLocation.value || !error) return;
  showLocateError(
    error.code === 1
      ? "请在浏览器中允许访问位置后重试"
      : error.code === 3
        ? "定位超时，请重试"
        : "无法获取位置，请检查定位服务后重试",
  );
});

let locateBoth = false;
function centerOnUser(pos: { lng: number; lat: number }) {
  if (!map) return;
  stopLocating();
  if (locateBoth && trackedBus.value) {
    followBus();
    return;
  }
  const zoom =
    viewMode.value === "overview" && !trackedBus.value ? 16 : map.getZoom();
  viewMode.value = trackedBus.value ? "manual" : "local";
  goToView(focusedView([pos.lng, pos.lat], zoom));
}

function locateUser(both = false) {
  locateBoth = both;
  locateHint.value = "";
  if (map && userPosition.value) {
    centerOnUser(userPosition.value);
    return;
  }
  if (!geo.isSupported.value) {
    showLocateError("当前浏览器或页面不支持定位");
    return;
  }
  waitForLocation();
  if (!userPosition.value) {
    geo.pause();
    geo.resume();
  }
}

function goBack() {
  router.push("/");
}

const switchingDirection = ref(false);
async function switchDirection() {
  const line = currentLine.value;
  if (!line || switchingDirection.value) return;
  const id = line.Line_Id;
  const type = line.Line_Type === LineType.DOWN ? LineType.UP : LineType.DOWN;
  const origin = route.path;
  switchingDirection.value = true;
  try {
    const lines = await queryClient.fetchQuery({
      queryKey: ["lineInfo", id, type],
      staleTime: lineOptions.staleTime,
      queryFn: ({ signal }) =>
        getLineList({ Line_Id: id, Line_Type: type }, signal),
    });
    if (!lines.length) {
      showLocateError("暂无反向线路");
      return;
    }
    const [stops] = await Promise.all([
      queryClient.fetchQuery({
        queryKey: ["stations", id, type],
        staleTime: lineOptions.staleTime,
        queryFn: ({ signal }) => getListByLine(id, type, signal),
      }),
      queryClient.prefetchQuery({
        queryKey: ["gps", id, type],
        staleTime: lineOptions.staleTime,
        queryFn: ({ signal }) => getLineGPSList(id, type, signal),
      }),
    ]);
    if (!mapRef.value || route.path !== origin) return;
    const matches = stops.filter(
      (s) => s.Station_Name === selectedStation.value?.Station_Name,
    );
    showStationList.value = false;
    showSchedule.value = false;
    await router.replace({
      name: "map",
      query:
        pinnedStationId.value && matches.length === 1
          ? { station: matches[0].Station_Id }
          : {},
      params: { lineId: id, lineType: type },
    });
  } catch {
    showLocateError("换向失败，请重试");
  } finally {
    switchingDirection.value = false;
  }
}

watch(
  [() => route.query.bus, buses, busQuery.isSuccess, busQuery.isFetching],
  ([id, list, success, fetching]) => {
    const current = trackedBus.value?.bus;
    if (current && String(current.BusId) === id) return;
    if (current) {
      pauseFollowing();
      trackedBus.value = null;
    }
    if (id === undefined || !success || fetching) return;
    const bus = list.find((item) => String(item.BusId) === id);
    if (bus) trackBus(bus);
    else {
      showLocateError("该车辆暂无实时位置");
      router.replace({ query: queryWithoutBus() });
    }
  },
  { immediate: true, flush: "post" },
);
</script>

<template>
  <div class="relative min-w-0 min-h-0 flex-1 flex flex-col">
    <header
      ref="routeHeader"
      class="bg-white shadow-sm z-40 flex-shrink-0 md:relative md:ml-5 md:mt-5 md:w-96 md:rounded-2xl md:shadow-lg"
    >
      <div class="px-4 py-3 flex items-center gap-3">
        <button
          class="p-2 -ml-2 active:bg-gray-100 rounded-full"
          @click="goBack"
        >
          <svg
            class="w-5 h-5 text-gray-600"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M15 19l-7-7 7-7"
            />
          </svg>
        </button>
        <div class="flex-1 min-w-0">
          <div class="h-6 truncate font-medium leading-6 text-gray-800">
            {{ currentLine?.Line_Name }}
          </div>
          <div class="h-4 text-xs leading-4 text-gray-500 truncate">
            {{ currentDirection }}
          </div>
        </div>
        <button
          v-show="currentLine && currentLine.Line_Type !== LineType.CIRCLE"
          class="p-2 active:bg-gray-100 rounded-full"
          @click="currentLine && toggleFavorite(currentLine)"
        >
          <svg
            class="w-6 h-6"
            :class="
              currentLine && isFavorited(currentLine)
                ? 'text-yellow-400'
                : 'text-gray-400'
            "
            fill="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"
            />
          </svg>
        </button>
        <span
          v-if="currentLine?.Line_Type === LineType.CIRCLE"
          class="px-3 py-1.5 bg-blue-50 text-blue-500 rounded-full text-sm font-medium"
        >
          环线
        </span>
        <button
          v-else-if="currentLine"
          class="px-3 py-1.5 bg-blue-50 text-blue-500 rounded-full text-sm font-medium active:bg-blue-100"
          :disabled="switchingDirection"
          @click="switchDirection"
        >
          {{
            switchingDirection
              ? "换向中…"
              : currentLine.Line_Type === LineType.DOWN
                ? "上行"
                : "下行"
          }}
        </button>
      </div>
    </header>

    <!-- 地图 -->
    <div
      class="flex-1 min-h-0 relative md:absolute md:inset-0"
      :class="{ 'show-station-names': showNames }"
    >
      <div
        ref="mapRef"
        class="w-full h-full"
        @wheel.capture.passive="onManualZoom"
        @touchstart.capture.passive="startPinch"
        @touchmove.capture.passive="movePinch"
        @touchend.capture.passive="endPinch"
        @touchcancel.capture.passive="endPinch"
        @dblclick.capture="onManualZoom"
      ></div>
      <div
        v-if="mapIssue || !mapReady"
        class="absolute z-20 top-3 md:left-[calc(50%+12rem)] left-1/2 -translate-x-1/2 rounded-full bg-white px-4 py-2 shadow text-sm whitespace-nowrap"
        role="status"
      >
        {{ mapIssue?.message ?? "正在加载地图…" }}
        <button
          v-if="mapIssue"
          class="ml-2 text-blue-700"
          @click="mapIssue.retry()"
        >
          重试
        </button>
      </div>
    </div>
    <div class="relative shrink-0 z-20 md:contents">
      <div
        role="group"
        aria-label="地图视角"
        :class="{ 'md:hidden': showStationList || showSchedule }"
        class="absolute bottom-full mb-5 left-4 md:relative md:order-last md:bottom-auto md:left-auto md:ml-5 md:mt-3 md:mb-0 md:w-96 md:h-11 md:rounded-xl md:z-20 flex h-12 rounded-full bg-white p-1 shadow-md text-sm"
      >
        <button
          v-for="mode in viewOptions"
          :key="mode"
          type="button"
          class="rounded-full px-3 md:flex-1 md:rounded-lg md:cursor-pointer md:hover:bg-blue-50 md:aria-pressed:hover:bg-blue-600"
          :class="
            viewMode === mode ? 'bg-blue-600 text-white' : 'text-gray-700'
          "
          :aria-pressed="viewMode === mode"
          :disabled="!mapReady"
          @click="selectView(mode)"
        >
          {{ viewLabels[mode] }}
        </button>
      </div>
      <span
        v-if="waitingForLocation || locateHint"
        role="status"
        class="absolute bottom-full mb-19 right-4 md:bottom-0 md:right-5 left-3 md:left-[26rem] z-20 ml-auto w-fit rounded-xl bg-white px-3 py-2 text-sm text-gray-700 shadow"
        >{{ waitingForLocation ? "正在定位…" : locateHint }}</span
      >
      <button
        ref="locationControl"
        aria-label="定位到我的位置"
        :disabled="waitingForLocation || mapFailed"
        class="absolute bottom-full mb-5 right-4 md:bottom-0 md:right-5 md:z-20 w-12 h-12 bg-white rounded-full shadow-lg flex items-center justify-center z-20 active:bg-gray-100"
        @click="locateUser()"
      >
        <svg
          class="w-6 h-6 text-blue-500"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            stroke-width="2"
            d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"
          />
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            stroke-width="2"
            d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"
          />
        </svg>
      </button>
      <section
        aria-label="到站信息"
        :class="{ 'md:hidden': showStationList || showSchedule }"
        class="arrival-panel flow-root bg-white shadow-lg md:relative md:ml-5 md:mt-3 md:w-96 md:z-20 md:shrink-0 md:rounded-2xl md:shadow-lg"
      >
        <div class="flex h-10 items-center gap-2 mx-4 mt-2 mb-1">
          <h2 class="truncate font-medium text-gray-800">
            {{
              selectedStation?.Station_Name ??
              (stations.length
                ? "请选择站点"
                : stationsQuery.isLoading.value
                  ? "正在加载站点…"
                  : "暂无站点")
            }}
          </h2>
          <button
            v-if="pinnedStationId"
            type="button"
            aria-label="取消固定站点，恢复自动选站"
            title="取消固定站点，恢复自动选站"
            class="-mx-2 grid size-10 shrink-0 place-items-center rounded-full text-blue-600 hover:bg-blue-50 active:bg-blue-100 focus-visible:ring-2 focus-visible:ring-blue-500"
            @click="unpinStation"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              class="size-5 rotate-45"
              fill="currentColor"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M7 3h10v2l-2 1v5l3.5 3v1H5.5v-1L9 11V6L7 5Z" />
              <path d="M12 15v7" />
            </svg>
          </button>
          <span v-if="stations.length" class="shrink-0 text-xs text-gray-500">
            {{
              selectedStation
                ? "第" + selectedStation.Sort + "站"
                : "共" + stations.length + "站"
            }}
          </span>
          <button
            v-if="selectedBusForInfo"
            type="button"
            class="ml-auto shrink-0 h-full text-sm font-medium text-blue-600"
            @click="cancelTracking"
          >
            取消车辆定位
          </button>
        </div>

        <div class="arrival-content h-24 mx-4 mb-3 text-sm tabular-nums">
          <div
            v-if="selectedBusForInfo"
            class="h-full rounded-xl bg-gray-50 px-3 py-2 grid grid-cols-[auto_minmax(0,1fr)_auto_auto] grid-rows-3 items-center gap-x-2"
            @touchstart.passive="
              swipeStart =
                $event.touches.length === 1 ? $event.touches[0] : undefined
            "
            @touchend="swipeBus"
            @touchcancel="swipeStart = undefined"
          >
            <div
              class="col-span-4 flex items-center gap-2 text-xs text-gray-500"
            >
              <strong class="text-sm text-gray-900">{{
                selectedBusForInfo.plateNo || "暂无车牌"
              }}</strong>
              <span class="truncate"
                >编号 {{ selectedBusForInfo.BusNo || "—" }}</span
              >
              <span
                class="ml-auto flex shrink-0 items-center gap-1 font-mono tabular-nums"
                :class="{ 'text-orange-600': gpsAge > 30 }"
              >
                <span
                  >GPS
                  {{ gpsTime.format(selectedBusForInfo.gpsTimestamp) }}</span
                >
                <span
                  ><span class="inline-block w-[3ch] text-right">{{
                    gpsAge
                  }}</span
                  >秒前</span
                >
              </span>
            </div>
            <span class="text-xs text-gray-500">下一站</span>
            <span class="truncate font-medium">{{
              selectedBusNextStationName
            }}</span>
            <span class="text-right">{{
              selectedBusForInfo.nextDistance === null
                ? "—"
                : selectedBusForInfo.nextDistance + " 米"
            }}</span>
            <span class="text-right font-semibold text-blue-600">{{
              selectedBusForInfo.nextEta === null
                ? "—"
                : Math.ceil(selectedBusForInfo.nextEta / 60) + " 分钟"
            }}</span>
            <template v-if="selectedStation">
              <span class="text-xs text-gray-500">所选站</span>
              <span class="truncate font-medium">{{
                selectedStation.Station_Name
              }}</span>
              <button
                v-if="
                  selectedBusForInfo.nextSort !== null &&
                  selectedBusForInfo.nextSort > selectedStation.Sort
                "
                class="col-span-2 text-right text-sm text-blue-600"
                @click="
                  stationFilter = '';
                  showStationList = true;
                "
              >
                已过站 重新选站
              </button>
              <template v-else>
                <span class="text-right">{{
                  selectedBusArrival ? selectedBusArrival.stops + " 站" : "—"
                }}</span>
                <span class="text-right font-semibold text-orange-600">{{
                  selectedBusArrival?.time == null
                    ? "—"
                    : "约 " + selectedBusArrival.time + " 分钟"
                }}</span>
              </template>
            </template>
            <span v-else class="col-span-4 text-xs text-gray-500"
              >选择站点后可查看这辆车的预计到站时间</span
            >
          </div>
          <div
            v-show="!selectedBusForInfo && selectedStationBuses.length"
            :key="selectedStation?.Station_Id"
            class="h-full grid grid-flow-col auto-cols-[calc((100%_-_1rem)/3)] gap-2 overflow-x-auto snap-x snap-mandatory overscroll-x-contain"
          >
            <button
              v-for="item in selectedStationBuses"
              :key="item.bus.BusId"
              type="button"
              class="@container snap-start min-w-0 bg-gray-50 rounded-xl px-2 text-left active:bg-gray-100"
              @click="trackBus(item.bus)"
            >
              <span class="block font-medium text-gray-800 truncate">{{
                item.bus.BusNo || item.bus.BusId
              }}</span>
              <span class="block text-xs text-gray-500 truncate">{{
                item.bus.plateNo || "暂无车牌"
              }}</span>
              <span
                class="mt-1 flex flex-wrap items-center justify-between gap-x-1 whitespace-nowrap @max-[6rem]:flex-col @max-[6rem]:items-start"
              >
                <span class="text-xs text-gray-500">{{ item.stops }}站</span>
                <span class="font-bold text-orange-500 sm:text-base"
                  >{{ item.estimated ? "约" : "" }}{{ item.time }}分钟</span
                >
              </span>
            </button>
          </div>
          <p
            v-if="!selectedBusForInfo && !selectedStationBuses.length"
            class="h-full flex items-center justify-center rounded-xl bg-gray-50 px-2 text-center text-gray-500"
          >
            {{
              !selectedStation
                ? stations.length
                  ? "点选地图或列表中的站点查看到站时间"
                  : stationsQuery.isLoading.value
                    ? "正在查询线路…"
                    : "暂时无法显示到站时间"
                : (realtimeError?.message ??
                  (routeQuery.isLoading.value || busQuery.isLoading.value
                    ? "正在查询实时车辆…"
                    : "暂无到站预测"))
            }}
          </p>
        </div>
        <!-- 操作按钮 -->
        <div class="flex border-t border-gray-100">
          <button
            :disabled="!stations.length"
            class="flex-1 py-3 flex items-center justify-center gap-1.5 text-sm text-gray-600 active:bg-gray-50"
            @click="
              stationFilter = '';
              showStationList = true;
            "
          >
            <svg
              class="w-4 h-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"
              />
            </svg>
            全部站点
          </button>
          <div class="w-px bg-gray-100"></div>
          <button
            :disabled="!currentLine"
            class="flex-1 py-3 flex items-center justify-center gap-1.5 text-sm text-gray-600 active:bg-gray-50"
            @click="showSchedule = true"
          >
            <svg
              class="w-4 h-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
            发车时刻表
          </button>
        </div>
      </section>
    </div>

    <MapPanel v-model:open="showStationList" title="全部站点">
      <template #header>
        <p class="text-xs text-gray-500">
          共 {{ stations.length }} 站
          <span v-if="detail && Number(detail.distance) > 0">
            全程 {{ (Number(detail.distance) / 1000).toFixed(1) }} 公里
          </span>
        </p>
        <input
          v-model="stationFilter"
          placeholder="输入站名或站序"
          class="w-full rounded-xl bg-gray-100 px-4 py-3 text-sm outline-blue-500"
        />
        <p v-if="!visibleStations.length" class="text-gray-500 text-sm">
          没有匹配的站点
        </p>
      </template>
      <div
        ref="stationListEl"
        class="overflow-y-auto px-4 pb-6 max-h-[60dvh] md:max-h-none md:min-h-0 md:flex-1 md:overscroll-contain"
      >
        <div
          v-for="station in visibleStations"
          :key="station.Station_Id"
          :data-station-id="station.Station_Id"
          class="flex items-center gap-3 py-3 border-b border-gray-50"
          :class="{
            'bg-orange-50 -mx-4 px-4':
              selectedStation?.Station_Id === station.Station_Id,
          }"
          @click="onStationClick(station)"
        >
          <div
            class="w-6 h-6 rounded-full flex items-center justify-center text-xs flex-shrink-0"
            :class="
              selectedStation?.Station_Id === station.Station_Id
                ? 'bg-orange-500 text-white'
                : station.Sort === 1 || station.Sort === stations.length
                  ? 'bg-blue-500 text-white'
                  : 'border-2 border-blue-400 text-blue-500'
            "
          >
            {{ station.Sort }}
          </div>
          <div class="flex-1 min-w-0">
            <div class="text-sm text-gray-800 truncate">
              {{ station.Station_Name }}
            </div>
            <div
              v-if="sections[station.Sort]"
              class="text-xs text-gray-500 mt-1"
            >
              <span v-if="Number(sections[station.Sort].preStationDistance) > 0"
                >距上站
                {{
                  Math.round(Number(sections[station.Sort].preStationDistance))
                }}
                米
              </span>
              <span v-if="Number(sections[station.Sort].preStationEta) > 0"
                >约
                {{
                  Math.ceil(Number(sections[station.Sort].preStationEta) / 60)
                }}
                分钟
              </span>
              <span
                :style="{
                  color:
                    trafficColors[sections[station.Sort].trafficSpeed ?? ''],
                }"
                >{{ sections[station.Sort].trafficSpeed }}</span
              >
            </div>
          </div>
          <div
            class="flex flex-wrap justify-end max-w-[55%] items-center gap-1.5"
          >
            <div
              v-for="bus in buses.filter((b) => b.nextSort === station.Sort)"
              :key="bus.BusId"
              class="flex flex-col items-center gap-1 cursor-pointer"
              @click.stop="
                showStationList = false;
                trackBus(bus);
              "
            >
              <div
                class="bg-orange-100 w-10 h-6 rounded-full flex items-center justify-center"
              >
                <img :src="busIconUrl" alt="" class="w-8 h-4 object-contain" />
              </div>
              <span class="text-xs font-medium text-gray-800">{{
                bus.plateNo || bus.BusNo || "暂无车牌"
              }}</span>
              <div
                class="text-[10px] leading-none text-orange-600 whitespace-nowrap"
              >
                开往本站
              </div>
            </div>
          </div>
        </div>
      </div>
    </MapPanel>

    <MapPanel v-model:open="showSchedule" title="发车时刻表">
      <template #header>
        <p v-if="detail" class="text-xs text-gray-500">
          首班 {{ detail.startTime }} 末班 {{ detail.endTime }}
        </p>
        <p
          v-if="timetableQuery.data.value?.operator"
          class="text-xs text-gray-500"
        >
          {{ timetableQuery.data.value.operator }}
        </p>
        <p v-if="locationMessage" role="status" class="text-sm text-blue-600">
          {{ locationMessage }}
        </p>
        <p class="text-sm text-gray-500">
          {{ currentLine?.Start_Station_Name }} →
          {{ currentLine?.End_Station_Name }}
        </p>
        <p v-if="duration !== null" class="text-xs text-gray-500">
          始发站发车 → 预计到达{{ selectedStation?.Station_Name }}（约
          {{ duration }} 分钟）
        </p>
      </template>
      <div
        v-if="
          !fullDay &&
          (timetableQuery.isLoading.value || scheduleQuery.isLoading.value)
        "
        class="text-center py-8 text-sm text-gray-500"
      >
        正在查询时刻表…
      </div>
      <div
        v-else-if="!schedule.length"
        class="text-center py-8 text-sm text-gray-500"
      >
        {{
          timetableQuery.isError.value || scheduleQuery.isError.value
            ? "时刻表查询失败"
            : "暂无发车数据"
        }}
      </div>
      <template v-else>
        <p v-if="!fullDay" class="text-center text-sm text-gray-500">
          全天时刻表暂不可用，仅显示剩余班次
        </p>
        <div
          ref="scheduleList"
          class="relative overflow-y-auto px-4 pb-6 max-h-[60dvh] md:max-h-none md:min-h-0 md:flex-1 md:overscroll-contain"
        >
          <div
            v-for="(item, index) in schedule"
            :key="index + '-' + item.time"
            :data-next="index === nextIndex ? '' : undefined"
            class="flex items-center gap-3 py-3 px-2 border-b border-gray-100"
            :class="
              item.time < clock
                ? 'text-gray-400'
                : index === nextIndex
                  ? 'text-blue-700 bg-blue-50'
                  : 'text-gray-800'
            "
          >
            <div class="tabular-nums">
              <div class="font-semibold">{{ item.time }}</div>
              <div v-if="item.arrival" class="text-xs whitespace-nowrap">
                预计 {{ item.arrival }} 到站
              </div>
            </div>
            <span
              v-if="item.time < clock"
              class="rounded bg-gray-100 text-xs px-2 py-1"
              >发车时间已过</span
            >
            <span
              v-else-if="index === nextIndex"
              class="rounded bg-blue-100 text-xs px-2 py-1"
              >{{ item.time === clock ? "当前班次" : "下一班" }}</span
            >
            <div v-if="item.plan" class="ml-auto text-right text-xs">
              <button
                v-if="item.plate"
                :disabled="locating"
                class="font-medium py-1 text-blue-600 underline underline-offset-2"
                @click="locateScheduledBus(String(item.plan.BusId), item.plate)"
              >
                {{ item.plate }}
              </button>
              <div>{{ item.plan.driverName }} {{ item.plan.BusId }}</div>
            </div>
          </div>
        </div>
      </template>
    </MapPanel>
  </div>
</template>

<style>
.amap-container .vehicle-icon {
  display: block;
  width: 38px;
  height: 19px;
  max-width: none;
  filter: drop-shadow(0 1px 2px #18283c66);
}
.amap-container .tracking-bus {
  outline: 2px solid #2563eb;
  border-radius: 5px;
}
.route-stop {
  position: relative;
  width: 12px;
  height: 12px;
  background: white;
  border: 2px solid #3b82f6;
  border-radius: 50%;
  box-shadow: 0 1px 4px #0002;
}
.route-stop.selected {
  width: 16px;
  height: 16px;
  background: #f97316;
  border-color: white;
}
.route-stop.terminal {
  width: 24px;
  height: 24px;
  color: white;
  background: #3b82f6;
  border-color: white;
  text-align: center;
  font: bold 10px/20px sans-serif;
}
.route-stop.terminal.selected {
  background: #f97316;
}
.route-stop span {
  display: none;
  position: absolute;
  bottom: calc(100% + 6px);
  left: 50%;
  transform: translateX(-50%);
  color: #1e3a5f;
  font: 500 12px/20px sans-serif;
  white-space: nowrap;
  padding: 0 5px;
  border-radius: 5px;
  background: #fffe;
  box-shadow: 0 1px 4px #0002;
}
.show-station-names .route-stop span {
  display: block;
}
@media (prefers-reduced-motion: no-preference) {
  .route-stop.selected::before {
    content: "";
    position: absolute;
    inset: -2px;
    border-radius: 50%;
    background: #fb923c;
    animation: station-pulse 1.4s ease-out 3;
  }
}
@keyframes station-pulse {
  from {
    opacity: 0.5;
    transform: scale(1);
  }
  to {
    opacity: 0;
    transform: scale(2.2);
  }
}
</style>
<style scoped>
@media (min-width: 768px) and (max-height: 370px) {
  [aria-label="地图视角"] {
    position: absolute;
    left: 26rem;
    bottom: 1.25rem;
    margin: 0;
    width: 15rem;
  }
}

@media (min-width: 640px) and (max-width: 767px) and (max-height: 480px) {
  .arrival-panel {
    display: grid;
    grid-template-columns: 40% 60%;
    align-items: center;
  }
  .arrival-content {
    grid-area: 1 / 2 / 3 / 3;
    margin: 0.5rem 1rem;
  }
}

.slide-up-enter-active,
.slide-up-leave-active {
  transition:
    transform 0.3s ease,
    opacity 0.3s ease;
}
.slide-up-enter-from,
.slide-up-leave-to {
  transform: translateY(100%);
  opacity: 0;
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
