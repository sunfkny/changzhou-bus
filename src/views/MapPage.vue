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
import type { StationInfo, BusInfo, LineStop } from "../types/bus";
import { haversineDistance } from "../utils/haversine";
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
import busIconUrl from "../assets/busQuery/ssgj.png";

const props = defineProps<{
  lineId: string;
  lineType: string;
}>();

const router = useRouter();
const route = useRoute();
const queryClient = useQueryClient();
const { isFavorited, toggleFavorite } = useFavorites();

// --- Queries ---

const lineInfoQuery = useQuery({
  queryKey: computed(() => [
    "lineInfo",
    Number(props.lineId),
    Number(props.lineType),
  ]),
  queryFn: () =>
    getLineList({
      Line_Id: Number(props.lineId),
      Line_Type: Number(props.lineType),
    }),
  enabled: computed(() => !!props.lineId && !!props.lineType),
});

const stationsQuery = useQuery({
  queryKey: computed(() => [
    "stations",
    Number(props.lineId),
    Number(props.lineType),
  ]),
  queryFn: () => getListByLine(Number(props.lineId), Number(props.lineType)),
  enabled: lineInfoQuery.isSuccess,
});

const gpsQuery = useQuery({
  queryKey: computed(() => [
    "gps",
    Number(props.lineId),
    Number(props.lineType),
  ]),
  queryFn: () => getLineGPSList(Number(props.lineId), Number(props.lineType)),
  enabled: lineInfoQuery.isSuccess,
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
const stations = computed(() => stationsQuery.data.value ?? []);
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
  enabled: computed(() => !!currentLine.value && stationsQuery.isSuccess.value),
  queryFn: ({ signal }) =>
    resolveRoute(currentLine.value!, stations.value, signal),
  staleTime: 30 * 60 * 1000,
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
  refetchInterval: (q) => (q.state.error ? false : 30000),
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
  refetchInterval: (q) => (q.state.error ? false : 5000),
});
const realtimeError = computed(
  () => routeQuery.error.value ?? busQuery.error.value,
);

const buses = computed<BusInfo[]>((previous) => {
  const fresh = realtimeError.value
    ? []
    : (busQuery.data.value?.filter(
        (b) => now.value - b.gpsTimestamp <= gpsMaxAge,
      ) ?? []);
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
const hasDrawn = ref(false);
const hasLocated = ref(false);

const selectedStation = ref<StationInfo | null>(null);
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

const { coords: geoCoords } = useGeolocation({ enableHighAccuracy: true });
const userPosition = computed(() => {
  if (geoCoords.value.latitude === 0 && geoCoords.value.longitude === 0)
    return null;
  const converted = wgs84ToGcj02(
    geoCoords.value.longitude,
    geoCoords.value.latitude,
  );
  return { lng: converted.lng, lat: converted.lat };
});

// --- Computed ---

const gpsData = computed(() => gpsQuery.data.value ?? []);
const routePaths = computed(() =>
  gpsData.value.map(({ gps }) =>
    gps
      .split(";")
      .map((pair) => {
        const [longitude, latitude] = pair.split(",").map(Number);
        return { longitude, latitude };
      })
      .filter(
        (p) => Number.isFinite(p.longitude) && Number.isFinite(p.latitude),
      ),
  ),
);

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

watch(selectedStation, () => {
  stationMarkerRefs.forEach(({ marker, station }) => {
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
watch([stations, gpsData, mapReady], ([s, g, ready]) => {
  if (ready && s.length && g.length) drawMap(g);
});
watch([buses, mapReady, routePaths, () => trackedBus.value?.bus.LatLng], () => {
  if (mapReady.value) updateBusMarkers();
});
watch([trackedBus, mapReady, hasDrawn], () => {
  const target = trackedBus.value;
  if (!mapReady.value || !map || !target) return;
  map.setZoomAndCenter(
    16,
    [target.bus.LatLng.longitude, target.bus.LatLng.latitude],
    true,
  );
});

let autoSelected = false;
watch([() => props.lineId, () => props.lineType], () => {
  autoSelected = false;
  trackedBus.value = null;
  hasDrawn.value = false;
  selectedStation.value = null;
});
watchEffect(() => {
  const s = stations.value;
  const p = userPosition.value;
  const queryStation = route.query.station as string | undefined;
  if (s.length === 0) return;

  // 有 URL query 时直接选中对应站点，不再自动选
  if (queryStation) {
    const found = s.find((st) => st.Station_Id === queryStation);
    if (found) {
      selectedStation.value = found;
    }
    return;
  }

  if (!autoSelected) {
    autoSelected = true;
    autoSelectNearestStation();
  } else if (p && selectedStation.value?.Station_Id === s[0]?.Station_Id) {
    // userPosition 延迟到达，重新选最近站点
    autoSelectNearestStation();
  }
});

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

watchEffect(() => {
  const bus = selectedBusForInfo.value;
  if (!map || !bus?.LatLng) return;

  map.panTo([bus.LatLng.longitude, bus.LatLng.latitude]);
});

// --- Lifecycle ---

watch(userPosition, (pos) => {
  if (!pos || !map) return;
  const m = map;
  if (userMarker) m.remove(userMarker);
  userMarker = new window.AMap.Marker({
    position: [pos.lng, pos.lat],
    content: `<div style="width:20px;height:20px;background:#3B82F6;border:3px solid white;border-radius:50%;box-shadow:0 2px 8px rgba(59,130,246,0.5)"></div>`,
    offset: new window.AMap.Pixel(-10, -10),
    zIndex: 300,
  });
  m.add(userMarker);
});

onMounted(async () => {
  await nextTick();
  await initMap();
});

onUnmounted(() => {
  queryClient.cancelQueries({
    queryKey: ["buses", Number(props.lineId), Number(props.lineType)],
  });
});

// --- Map ---

async function initMap() {
  if (map) return;

  await new Promise<void>((resolve) => {
    if (window.AMap) {
      resolve();
      return;
    }
    const script = document.createElement("script");
    script.src =
      "https://webapi.amap.com/maps?v=2.0&key=95a273969365aef06b70c7fa84375718&plugin=AMap.Geolocation";
    script.onload = () => resolve();
    document.head.appendChild(script);
  });

  await nextTick();
  if (!mapRef.value) return;

  map = new window.AMap.Map(mapRef.value, {
    mapStyle: "amap://styles/normal",
    viewMode: "2D",
  });
  mapReady.value = true;
}

function drawMap(gpsList: { Type: number; gps: string }[]) {
  if (!map) return;
  const m = map;

  markers.forEach((mk) => m.remove(mk));

  polylines.forEach((p) => m.remove(p));
  markers = [];

  polylines = [];
  stationMarkerRefs = [];

  gpsList.forEach((route, index) => {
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
    m.add(polyline);
    polylines.push(polyline);
  });

  stations.value.forEach((station) => {
    const { content, offset } = getStationMarkerContent(station);
    const marker = new window.AMap.Marker({
      position: [station.LatLng.longitude, station.LatLng.latitude],
      content,
      offset,
    });
    marker.on("click", () => onStationClick(station));
    m.add(marker);
    markers.push(marker);
    stationMarkerRefs.push({ marker, station });
  });

  if (!hasDrawn.value) {
    m.setFitView([...markers, ...polylines], true, [20, 20, 40, 20]);
    hasDrawn.value = true;
  }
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
    marker.on("click", () => {
      m.setCenter([bus.LatLng!.longitude, bus.LatLng!.latitude]);
      trackBus(bus);
    });
    m.add(marker);
    busMarkers.push(marker);
  });
}

// --- Interactions ---

function selectStation(station: StationInfo) {
  selectedStation.value = station;
  router.replace({ query: { ...route.query, station: station.Station_Id } });
}

function onStationClick(station: StationInfo) {
  selectStation(station);
  map?.panTo([station.LatLng.longitude, station.LatLng.latitude]);
}

function selectStationFromList(station: StationInfo) {
  selectStation(station);
  showStationList.value = false;
  nextTick(() => {
    map?.panTo([station.LatLng.longitude, station.LatLng.latitude]);
  });
}

function autoSelectNearestStation() {
  if (stations.value.length === 0) return;
  if (userPosition.value) {
    let nearest: StationInfo | null = null;
    let minDist = Infinity;
    for (const s of stations.value) {
      const d = haversineDistance(
        userPosition.value.lng,
        userPosition.value.lat,
        s.LatLng.longitude,
        s.LatLng.latitude,
      );
      if (d < minDist) {
        minDist = d;
        nearest = s;
      }
    }
    if (nearest && minDist < 2000) {
      selectedStation.value = nearest;
      return;
    }
  }
  selectedStation.value = stations.value[0];
}

function locateUser() {
  cancelTracking();
  if (!map) return;
  const m = map;
  if (!hasLocated.value && userPosition.value) {
    m.setCenter([userPosition.value.lng, userPosition.value.lat]);
    m.setZoom(16, false);
    hasLocated.value = true;
  } else {
    try {
      m.setFitView(undefined, false, [20, 20, 40, 20]);
    } catch (e) {
      console.error(e);
    }
    hasLocated.value = false;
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

      <!-- 定位按钮 -->
      <button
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
      <DrawerContent>
        <DrawerHeader class="shrink-0">
          <div class="flex items-center justify-between gap-3 px-4">
            <DrawerTitle>{{
              selectedBusForInfo?.plateNo || "公交车信息"
            }}</DrawerTitle>
          </div>
        </DrawerHeader>
        <div
          v-if="selectedBusForInfo"
          class="min-h-0 overflow-y-auto px-4 pb-6"
        >
          <div class="grid grid-cols-2 gap-3 text-sm">
            <div class="bg-gray-50 rounded-xl p-3">
              <div class="text-gray-500 text-xs mb-1">编号</div>
              <div class="font-medium text-gray-800">
                {{ selectedBusForInfo.BusNo || "-" }}
              </div>
            </div>
            <div class="bg-gray-50 rounded-xl p-3">
              <div class="text-gray-500 text-xs mb-1">GPS 时间（北京时间）</div>
              <div>
                {{
                  new Date(selectedBusForInfo.gpsTimestamp).toLocaleTimeString(
                    "zh-CN",
                    {
                      timeZone: "Asia/Shanghai",
                      hour12: false,
                    },
                  )
                }}
              </div>
            </div>
            <div class="bg-gray-50 rounded-xl p-3">
              <div class="text-gray-500 text-xs mb-1">距下一站</div>
              <div>
                {{
                  selectedBusForInfo.nextDistance === null
                    ? "-"
                    : selectedBusForInfo.nextDistance + " 米"
                }}
              </div>
            </div>
            <div class="bg-gray-50 rounded-xl p-3">
              <div class="text-gray-500 text-xs mb-1">下一站</div>
              <div class="font-medium text-gray-800">
                {{ selectedBusNextStationName }}
              </div>
            </div>
            <div class="bg-gray-50 rounded-xl p-3">
              <div class="text-gray-500 text-xs mb-1">下一站预计到达</div>
              <div>
                {{
                  selectedBusForInfo.nextEta === null
                    ? "-"
                    : Math.ceil(selectedBusForInfo.nextEta / 60) + "分钟"
                }}
              </div>
            </div>
            <div class="bg-gray-50 rounded-xl p-3">
              <div class="text-gray-500 text-xs mb-1">剩余站数</div>
              <div class="font-medium text-gray-800">
                {{
                  selectedBusRemainingStations === null
                    ? "-"
                    : `${selectedBusRemainingStations}站`
                }}
              </div>
            </div>
            <div class="bg-gray-50 rounded-xl p-3">
              <div class="text-gray-500 text-xs mb-1">到所选站（估算）</div>
              <div class="font-medium text-gray-800">
                {{
                  selectedBusArrivalTime === null
                    ? "-"
                    : `${selectedBusArrivalTime}分钟`
                }}
              </div>
            </div>
          </div>
        </div>
      </DrawerContent>
    </Drawer>

    <!-- 底部面板 -->
    <div v-if="selectedStation" class="flex-shrink-0 bg-white shadow-lg z-20">
      <!-- 到站信息 -->
      <div class="p-4">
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

      <!-- 操作按钮 -->
      <div class="flex border-t border-gray-100">
        <button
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
            @click="selectStationFromList(station)"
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
