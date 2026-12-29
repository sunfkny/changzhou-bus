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
import { useQuery } from "@tanstack/vue-query";
import {
  useGeolocation,
  useDocumentVisibility,
  useElementSize,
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
import { loadAMap } from "../utils/amap";
import { nearestStation } from "../utils/haversine";
import { vehicleAngle } from "../utils/vehicleDirection";
import {
  estimateArrivalTime,
  scheduledDuration,
  scheduledArrival,
} from "../utils/estimateArrivalTime";
import { wgs84ToGcj02 } from "../utils/gcj02";
import { useFavorites } from "../composables/useFavorites";
import Drawer from "../components/ui/drawer/Drawer.vue";
import DrawerContent from "../components/ui/drawer/DrawerContent.vue";
import DrawerHeader from "../components/ui/drawer/DrawerHeader.vue";
import DrawerTitle from "../components/ui/drawer/DrawerTitle.vue";
import DrawerDescription from "../components/ui/drawer/DrawerDescription.vue";
import busIconUrl from "../assets/busQuery/ssgj.png";

const props = defineProps<{
  lineId: string;
  lineType: string;
}>();

const router = useRouter();
const route = useRoute();
const { isFavorited, toggleFavorite } = useFavorites();

// --- Queries ---

const lineOptions = {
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
  queryFn: ({ signal }) =>
    getDynamicVehicle(
      routeQuery.data.value!,
      stations.value,
      signal,
      detail.value,
    ),
  refetchInterval: (q) => (q.state.error ? 15000 : 5000),
});
const realtimeError = computed(
  () => routeQuery.error.value ?? busQuery.error.value,
);

const buses = computed<BusInfo[]>((previous) => {
  const fresh =
    busQuery.data.value?.filter(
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
let busMarkers: AMap.Marker[] = [];
let userMarker: AMap.Marker | null = null;
let polylines: AMap.Polyline[] = [];
let stationMarkerRefs: Array<{ marker: AMap.Marker; station: StationInfo }> =
  [];

const mapReady = ref(false);
const mapFailed = ref(false);
let hasDrawn = false;
const hasLocated = ref(false);

const showStationList = ref(false);

const stationFilter = ref("");
const visibleStations = computed(() =>
  stations.value.filter(
    (s) =>
      s.Station_Name.includes(stationFilter.value.trim()) ||
      s.Sort.toString() === stationFilter.value.trim(),
  ),
);
function trackingOrigin() {
  return (
    trackedBus.value?.origin ?? {
      path: route.path,
      query: {
        ...route.query,
        station: selectedStation.value?.Station_Id ?? route.query.station,
      },
    }
  );
}
function trackBus(bus: BusInfo, origin = trackingOrigin()) {
  stopLocating();
  hasLocated.value = false;
  trackedBus.value = {
    bus,
    origin,
  };
}
function cancelTracking() {
  const origin = trackedBus.value?.origin;
  trackedBus.value = null;
  if (origin && route.path !== origin.path) {
    void router.replace(origin);
  }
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
const selectedStation = computed(() => {
  const id = route.query.station;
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
  origin: { path: string; query: typeof route.query };
  bus: BusInfo;
} | null>(null);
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

const selectedBusNextStationName = computed(
  () =>
    stations.value.find((s) => s.Sort === selectedBusForInfo.value?.nextSort)
      ?.Station_Name ?? "-",
);
function remainingStops(bus: BusInfo) {
  const target = selectedStation.value?.Sort;
  return target && bus.nextSort !== null && target >= bus.nextSort
    ? target - bus.nextSort + 1
    : null;
}
const selectedBusRemainingStations = computed(() =>
  selectedBusForInfo.value ? remainingStops(selectedBusForInfo.value) : null,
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
const selectedBusArrivalTime = computed(() => {
  if (!selectedBusForInfo.value || !selectedStation.value) return null;

  return (
    officialEta(selectedBusForInfo.value) ??
    estimateArrivalTime(
      selectedBusForInfo.value,
      stations.value,
      selectedStation.value.Sort,
      sections.value,
    )
  );
});
const busDrawerOpen = computed({
  get: () => selectedBusForInfo.value !== null,
  set: (open: boolean) => {
    if (!open) cancelTracking();
  },
});
const busDetails = useTemplateRef("busDetails");
const { height: busDrawerHeight } = useElementSize(
  () => busDetails.value?.parentElement,
  undefined,
  { box: "border-box" },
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

  const results: Array<{ bus: BusInfo; time: number; estimated: boolean }> = [];

  for (const bus of buses.value) {
    const official = officialEta(bus);
    const time =
      official ??
      estimateArrivalTime(
        bus,
        stations.value,
        selectedStation.value.Sort,
        sections.value,
      );
    if (time !== null) {
      results.push({
        bus,
        time,
        estimated:
          official === null && bus.nextSort !== selectedStation.value.Sort,
      });
    }
  }

  return results.sort((a, b) => a.time - b.time);
});

// --- Map helpers ---

function getStationMarkerContent(station: StationInfo) {
  const isTerminal =
    station.Sort === 1 || station.Sort === stations.value.length;
  const isSelected = selectedStation.value?.Station_Id === station.Station_Id;

  return {
    content: isTerminal
      ? `<div style="width:24px;height:24px;background:${isSelected ? "#F97316" : "#3B82F6"};color:white;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:bold;border:2px solid white;box-shadow:0 2px 8px rgba(0,0,0,0.2)">${station.Sort}</div>`
      : `<div style="width:${isSelected ? 16 : 12}px;height:${isSelected ? 16 : 12}px;background:${isSelected ? "#F97316" : "white"};border:2px solid ${isSelected ? "#F97316" : "#3B82F6"};border-radius:50%;box-shadow:0 1px 4px rgba(0,0,0,0.15)"></div>`,
    offset: new window.AMap.Pixel(
      isTerminal ? -12 : isSelected ? -8 : -6,
      isTerminal ? -12 : isSelected ? -8 : -6,
    ),
  };
}

function getBusMarkerContent() {
  const icon = document.createElement("img");
  icon.src = busIconUrl;
  icon.className = "block w-10 h-5";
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
watch([() => props.lineId, () => props.lineType], () => {
  trackedBus.value = null;
  hasDrawn = false;
  hasLocated.value = false;
});
watch(
  [stations, gpsData, mapReady],
  ([stops, paths, ready], [prevStops, prevPaths, wasReady]) => {
    if (!ready) return;
    if (!wasReady || stops !== prevStops) drawStations();
    if (!wasReady || paths !== prevPaths) drawPaths();
    if (!hasDrawn && !hasLocated.value && !trackedBus.value) fitRoute();
  },
  { flush: "post" },
);
watch([buses, mapReady, routePaths, () => trackedBus.value?.bus.LatLng], () => {
  if (mapReady.value) updateBusMarkers();
});
watch(
  [trackedBus, () => trackedBus.value?.bus.LatLng, mapReady, busDrawerHeight],
  ([target, pos, ready], [previous, , wasReady]) => {
    if (!ready || !map || !target || !pos) return;
    const center: [number, number] = [pos.longitude, pos.latitude];
    if (!wasReady || target !== previous)
      map.setZoomAndCenter(16, center, true);
    else map.setCenter(center, true);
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
  if (!pos) {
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
  if (waitingForLocation.value) centerOnUser(pos);
});

onMounted(initMap);

onUnmounted(() => {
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

function fitRoute() {
  hasLocated.value = false;
  if (!map || (!markers.length && !polylines.length)) return;
  map.setFitView([...markers, ...polylines], true, [20, 20, 40, 20]);
  hasDrawn = true;
}

function updateBusMarkers() {
  if (!map) return;
  const m = map;
  busMarkers.forEach((mk) => m.remove(mk));
  busMarkers = [];

  const target = trackedBus.value;
  if (target) {
    const icon = getBusMarkerContent();
    icon.className += " rounded-full ring-4 ring-blue-600 bg-white";
    const marker = new window.AMap.Marker({
      position: [target.bus.LatLng.longitude, target.bus.LatLng.latitude],
      angle: vehicleAngle(target.bus.LatLng, routePaths.value),
      content: icon,
      anchor: "center",
      zIndex: 350,
    });
    marker.on("click", () => {
      const bus = buses.value.find((b) => b.BusId === target.bus.BusId);
      if (bus) trackBus(bus);
    });
    m.add(marker);
    busMarkers.push(marker);
  }
  buses.value.forEach((bus) => {
    if (!bus.LatLng || bus.BusId === target?.bus.BusId) return;
    const marker = new window.AMap.Marker({
      position: [bus.LatLng.longitude, bus.LatLng.latitude],
      angle: vehicleAngle(bus.LatLng, routePaths.value),
      content: getBusMarkerContent(),
      anchor: "center",
      zIndex: 99,
      extData: bus.BusId,
      clickable: true,
    });
    marker.on("click", () => trackBus(bus));
    m.add(marker);
    busMarkers.push(marker);
  });
}

// --- Interactions ---

function onStationClick(station: StationInfo) {
  stopLocating();
  hasLocated.value = false;
  showStationList.value = false;
  router.replace({ query: { ...route.query, station: station.Station_Id } });
  if (!trackedBus.value)
    map?.setCenter([station.LatLng.longitude, station.LatLng.latitude], true);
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

function centerOnUser(pos: { lng: number; lat: number }) {
  if (!map) return;
  stopLocating();
  map.setZoomAndCenter(16, [pos.lng, pos.lat], true);
  hasLocated.value = true;
}

function locateUser() {
  cancelTracking();
  locateHint.value = "";
  if (hasLocated.value) {
    fitRoute();
    return;
  }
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

async function switchDirection() {
  if (!currentLine.value) return;
  const newType =
    currentLine.value.Line_Type === LineType.DOWN ? LineType.UP : LineType.DOWN;
  const lines = await getLineList({
    Line_Id: currentLine.value.Line_Id,
    Line_Type: newType,
  });
  if (lines.length > 0) {
    showStationList.value = false;
    showSchedule.value = false;
    hasLocated.value = false;
    router.replace({
      name: "map",
      params: { lineId: lines[0].Line_Id, lineType: lines[0].Line_Type },
    });
  }
}
</script>

<template>
  <div class="min-w-0 flex-1 flex flex-col">
    <header class="bg-white shadow-sm z-40 flex-shrink-0">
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
        <button
          v-show="currentLine"
          class="px-3 py-1.5 bg-blue-50 text-blue-500 rounded-full text-sm font-medium active:bg-blue-100"
          @click="switchDirection"
        >
          {{ currentLine?.Line_Type === LineType.DOWN ? "上行" : "下行" }}
        </button>
      </div>
    </header>

    <!-- 地图 -->
    <div class="flex-1 min-h-0 relative">
      <div ref="mapRef" class="w-full h-full"></div>
      <button
        v-if="trackedBus"
        class="absolute z-20 top-3 left-1/2 -translate-x-1/2 rounded-full bg-white px-4 py-2 shadow text-blue-700 text-sm whitespace-nowrap"
        @click="cancelTracking"
      >
        取消车辆定位
      </button>
      <div
        v-else-if="mapIssue || !mapReady"
        class="absolute z-20 top-3 left-1/2 -translate-x-1/2 rounded-full bg-white px-4 py-2 shadow text-sm whitespace-nowrap"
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

      <!-- 定位按钮 -->
      <span
        v-if="waitingForLocation || locateHint"
        role="status"
        class="absolute bottom-5 right-18 left-3 z-20 ml-auto w-fit rounded-xl bg-white px-3 py-2 text-sm text-gray-700 shadow"
        >{{ waitingForLocation ? "正在定位…" : locateHint }}</span
      >
      <button
        :aria-label="hasLocated ? '返回线路' : '定位到我的位置'"
        :disabled="waitingForLocation || mapFailed"
        class="absolute bottom-4 right-4 w-12 h-12 bg-white rounded-full shadow-lg flex items-center justify-center z-20 active:bg-gray-100"
        @click="locateUser"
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
    </div>

    <Drawer v-model:open="busDrawerOpen" :modal="false">
      <DrawerContent class="data-[vaul-drawer-direction=bottom]:max-h-[55dvh]">
        <div
          ref="busDetails"
          class="min-h-0 overflow-y-auto px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        >
          <DrawerHeader class="flex-row items-center gap-2 px-0 py-2.5">
            <DrawerTitle>{{
              selectedBusForInfo?.plateNo || "公交车信息"
            }}</DrawerTitle>
            <DrawerDescription
              class="flex flex-1 items-center justify-between gap-1 text-xs text-gray-500 tabular-nums"
            >
              <span>编号 {{ selectedBusForInfo?.BusNo || "—" }}</span>
              <span v-if="selectedBusForInfo" title="GPS 时间（北京时间）"
                >GPS {{ gpsTime.format(selectedBusForInfo.gpsTimestamp) }}</span
              >
            </DrawerDescription>
          </DrawerHeader>
          <p v-if="mapIssue" role="status" class="mb-2 text-xs text-orange-700">
            {{ mapIssue.message }}
            <button class="ml-2 text-blue-700" @click="mapIssue.retry()">
              重试
            </button>
          </p>
          <div
            v-if="selectedBusForInfo"
            class="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-3 rounded-xl bg-gray-50 px-3 py-2.5 text-sm text-gray-800 tabular-nums"
          >
            <span class="text-xs text-gray-500">下一站</span>
            <span class="font-medium">{{ selectedBusNextStationName }}</span>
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
            <span class="text-xs text-gray-500">所选站</span>
            <span class="font-medium">{{
              selectedStation?.Station_Name ?? "未选择"
            }}</span>
            <span class="text-right">{{
              selectedBusRemainingStations === null
                ? "—"
                : selectedBusRemainingStations + " 站"
            }}</span>
            <span class="text-right font-semibold text-orange-600">{{
              selectedBusArrivalTime === null
                ? "—"
                : "约 " + selectedBusArrivalTime + " 分钟"
            }}</span>
          </div>
        </div>
      </DrawerContent>
    </Drawer>

    <!-- 车辆详情通过 Portal 渲染，地图下方按抽屉实际高度留出空间。 -->
    <div
      v-if="trackedBus"
      class="shrink-0"
      :style="{ height: busDrawerHeight + 'px' }"
    ></div>
    <div v-else class="flex-shrink-0 bg-white shadow-lg z-20">
      <!-- 到站信息 -->
      <div v-if="selectedStation" class="p-4">
        <div class="mb-1">
          <div class="font-medium text-gray-800">
            {{ selectedStation.Station_Name }}
          </div>
        </div>
        <div class="text-xs text-gray-400 mb-3">
          第{{ selectedStation.Sort }}站
        </div>

        <div
          v-if="selectedStationBuses.length > 0"
          :key="selectedStation.Station_Id"
          class="grid grid-flow-col auto-cols-[calc((100%_-_1rem)/3)] gap-2 overflow-x-auto snap-x snap-mandatory overscroll-x-contain"
        >
          <div
            v-for="item in selectedStationBuses"
            :key="item.bus.BusId"
            class="snap-start min-w-0 bg-gray-50 rounded-xl px-2 py-3 cursor-pointer active:bg-gray-100"
            @click="trackBus(item.bus)"
          >
            <div class="text-sm font-medium text-gray-800 truncate">
              {{ item.bus.BusNo || item.bus.BusId }}
            </div>
            <div class="text-xs text-gray-500 truncate">
              {{ item.bus.plateNo || "暂无车牌" }}
            </div>
            <div
              class="mt-2 flex flex-wrap items-center justify-between gap-x-1"
            >
              <div class="text-xs text-gray-500 whitespace-nowrap">
                {{ remainingStops(item.bus) }}站
              </div>
              <div
                class="text-base font-bold text-orange-500 whitespace-nowrap"
              >
                {{ item.estimated ? "约" : "" }}{{ item.time }}分钟
              </div>
            </div>
          </div>
        </div>
        <div v-else class="text-center text-gray-400 py-3 text-sm">
          {{
            realtimeError?.message ??
            (routeQuery.isLoading.value || busQuery.isLoading.value
              ? "正在查询实时车辆…"
              : "暂无到站预测")
          }}
        </div>
      </div>
      <p v-else class="px-4 py-3 text-center text-sm text-gray-500">
        {{
          stations.length
            ? "点选地图或列表中的站点查看到站时间"
            : stationsQuery.isLoading.value
              ? "正在加载站点…"
              : "暂无站点"
        }}
      </p>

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
    </div>

    <!-- 全部站点 Drawer -->
    <Drawer v-model:open="showStationList">
      <DrawerContent @close-auto-focus.prevent>
        <DrawerHeader>
          <DrawerTitle>全部站点</DrawerTitle>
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
        </DrawerHeader>
        <div
          ref="stationListEl"
          class="overflow-y-auto px-4 pb-6 max-h-[60dvh]"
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
                <span
                  v-if="Number(sections[station.Sort].preStationDistance) > 0"
                  >距上站
                  {{
                    Math.round(
                      Number(sections[station.Sort].preStationDistance),
                    )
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
                  <img
                    :src="busIconUrl"
                    alt=""
                    class="w-8 h-4 object-contain"
                  />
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
      </DrawerContent>
    </Drawer>

    <!-- 发车时刻表 Drawer -->
    <Drawer v-model:open="showSchedule">
      <DrawerContent @close-auto-focus.prevent>
        <DrawerHeader>
          <DrawerTitle>发车时刻表</DrawerTitle>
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
        </DrawerHeader>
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
            class="relative overflow-y-auto px-4 pb-6 max-h-[60dvh]"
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
                  @click="
                    locateScheduledBus(String(item.plan.BusId), item.plate)
                  "
                >
                  {{ item.plate }}
                </button>
                <div>{{ item.plan.driverName }} {{ item.plan.BusId }}</div>
              </div>
            </div>
          </div>
        </template>
      </DrawerContent>
    </Drawer>
  </div>
</template>

<style scoped>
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
