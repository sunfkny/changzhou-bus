/**
 * 常州公交API封装 (TypeScript)
 * API文档: https://github.com/sunfkny/czx-bus-api
 */

import type {
  LineInfo,
  LineStop,
  LineSegment,
  StationInfo,
  NearStation,
  BusInfo,
  StationLine,
  DynamicVehicle,
  ApiResponse,
} from "@/types/bus";

const BASE_URL = "https://nczxserv.czsmk.com:8444";
const requestTimeout = 8000;

function requestSignal(signal?: AbortSignal) {
  if (signal?.aborted) return signal;
  if (
    typeof AbortSignal.timeout === "function" &&
    typeof AbortSignal.any === "function"
  ) {
    const deadline = AbortSignal.timeout(requestTimeout);
    return signal ? AbortSignal.any([signal, deadline]) : deadline;
  }

  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", cancel);
    controller.abort(new DOMException("请求超时", "TimeoutError"));
  }, requestTimeout);
  signal?.addEventListener("abort", cancel, { once: true });
  controller.signal.onabort = () => clearTimeout(timer);
  return controller.signal;
}

/**
 * 封装请求方法
 */
async function request<T>(
  path: string,
  params: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  const url = new URL(`${BASE_URL}${path}`);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== null && value !== undefined) {
      url.searchParams.append(key, String(value));
    }
  });

  const response = await fetch(url, { signal: requestSignal(signal) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const data: ApiResponse<T> = await response.json();
  if (data.resCode !== 10000) {
    throw new Error(data.resMsg || "请求失败");
  }
  return data.value;
}

/**
 * 查询线路列表
 * @param params - 查询参数
 * @returns 线路列表
 */
export async function getLineList(
  params: {
    Line_Id?: number;
    Line_Type?: number;
    Line_Name?: string;
  } = {},
  signal?: AbortSignal,
): Promise<LineInfo[]> {
  return request<LineInfo[]>("/dgbus/xzBusLine/cz/getLineList", params, signal);
}

/**
 * 查询线路站点
 * @param lineId - 线路ID
 * @param lineType - 线路类型 (1=下行, 2=上行, 3=环线)
 * @returns 站点列表
 */
export async function getListByLine(
  lineId: number,
  lineType: number,
  signal?: AbortSignal,
): Promise<StationInfo[]> {
  return request<StationInfo[]>(
    "/dgbus/xzBusLine/cz/getListByLine",
    { Line_Id: lineId, Line_Type: lineType },
    signal,
  );
}

/**
 * 附近站点搜索
 * @param lng - 经度
 * @param lat - 纬度
 * @param distance - 搜索半径(米)，默认500
 * @returns 附近站点列表
 */
export async function getNearList(
  lng: number,
  lat: number,
  distance = 500,
): Promise<NearStation[]> {
  return request<NearStation[]>("/dgbus/xzBusLine/cz/getNearList", {
    Lng: lng,
    Lat: lat,
    Distance: distance,
  });
}

/**
 * 站点搜索
 * @param stationName - 站点名称关键词
 * @returns 站点列表
 */
export async function getStationList(
  stationName: string,
): Promise<NearStation[]> {
  return request<NearStation[]>("/dgbus/xzBusLine/cz/getStationList", {
    Station_Name: stationName,
  });
}

async function stationRequest<T>(
  method: string,
  params: Record<string, string>,
  signal: AbortSignal,
  verb: "GET" | "POST" = "GET",
): Promise<T> {
  const url = new URL(
    method,
    "https://wdzzp.czgj.cn:11060/cz-bus-mp/stationLineInfo/",
  );
  if (verb === "GET") url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    method: verb,
    headers:
      verb === "POST" ? { "Content-Type": "application/json" } : undefined,
    body: verb === "POST" ? JSON.stringify(params) : undefined,
    signal: requestSignal(signal),
  }).catch((error) => {
    if (signal.aborted) throw error;
    throw new Error(
      error.name === "TimeoutError"
        ? "实时查询超时"
        : "实时查询失败，请检查网络或跨域限制",
    );
  });
  if (!response.ok) throw new Error("实时查询失败 HTTP " + response.status);
  const result: { code: number; msg: string; data: T } = await response
    .json()
    .catch(() => {
      throw new Error("站牌未返回 JSON，可能被拦截");
    });
  if (!(result?.code >= 200 && result.code < 300) || !result.data)
    throw new Error(result?.msg || "站牌数据异常");
  return result.data;
}

function normalize(name: string) {
  return name.trim().replaceAll("（", "(").replaceAll("）", ")");
}

export async function getTimeList(line: LineInfo, signal: AbortSignal) {
  const data = await stationRequest<{
    timeList: string[];
    routeOrgName?: string;
  }>(
    "getTimeList",
    {
      routeName: line.Line_Name,
      origin: line.Start_Station_Name,
      terminal: line.End_Station_Name,
    },
    signal,
    "POST",
  );
  if (!Array.isArray(data.timeList)) throw new Error("全天时刻表格式异常");
  const times = data.timeList
    .filter((time) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))
    .sort();
  return { times, operator: data.routeOrgName };
}

export async function getStationLines(
  station: Pick<StationInfo, "stationCode" | "Station_Name">,
  signal: AbortSignal,
) {
  const { lineInfo } = await stationRequest<{ lineInfo: StationLine[] }>(
    "getStationLineInfo",
    { stationCode: station.stationCode, stationName: station.Station_Name },
    signal,
  );
  return lineInfo ?? [];
}
export function matchesLine(line: LineInfo, r: StationLine) {
  return (
    normalize(r.routeName) === normalize(line.Line_Name) &&
    normalize(r.origin) === normalize(line.Start_Station_Name) &&
    normalize(r.terminal) === normalize(line.End_Station_Name)
  );
}

export function findLineStop(
  stops: StationInfo[],
  station: Pick<StationInfo, "stationCode" | "Station_Name">,
) {
  const byCode = stops.filter((s) => s.stationCode === station.stationCode);
  if (byCode.length === 1) return byCode[0];
  // 两套接口可能对调道路两侧的站号，站名仅在已确认的方向内匹配。
  const byName = (byCode.length ? byCode : stops).filter(
    (s) => normalize(s.Station_Name) === normalize(station.Station_Name),
  );
  return byName.length === 1 ? byName[0] : undefined;
}

export async function resolveRoute(
  line: LineInfo,
  stations: StationInfo[],
  signal: AbortSignal,
) {
  const valid = stations.filter((s) => s.stationCode && s.Station_Name);
  const middle = Math.floor(valid.length / 2);
  const candidates = [...valid].sort(
    (a, b) =>
      Math.abs(a.Sort - valid[middle].Sort) -
      Math.abs(b.Sort - valid[middle].Sort),
  );
  for (const station of candidates.slice(0, 3)) {
    const lineInfo = await getStationLines(station, signal);
    const matches = lineInfo?.filter((r) => matchesLine(line, r));
    if (
      matches?.length === 1 &&
      matches[0].routeId &&
      [0, 1].includes(matches[0].direction)
    )
      return matches[0];
  }
  throw new Error("无法唯一匹配实时线路和方向");
}

export function matchesStop(
  name: string,
  station: StationInfo,
  detail?: LineStop,
) {
  const a = normalize(name),
    b = normalize(station.Station_Name);
  if (a === b) return true;
  if (
    !detail ||
    detail.seqNo !== station.Sort ||
    normalize(detail.stopName) !== a
  )
    return false;
  const close =
    Math.abs(Number(detail.lng) - station.LatLng.longitude) < 0.002 &&
    Math.abs(Number(detail.lat) - station.LatLng.latitude) < 0.002;
  return (
    close &&
    (a.replace(/\(BRT\)$/, "") === b.replace(/\(BRT\)$/, "") ||
      a.includes("(" + b + ")") ||
      b.includes("(" + a + ")"))
  );
}

export async function getLineInfo(route: StationLine, signal: AbortSignal) {
  const data = await stationRequest<{
    routeId: string | number;
    segmentStations: LineSegment[];
  }>(
    "getLineInfo",
    { routeId: route.routeId, direction: String(route.direction) },
    signal,
    "POST",
  );
  const segment = data.segmentStations?.find(
    (s) =>
      s.direction === route.direction &&
      normalize(s.origin) === normalize(route.origin) &&
      normalize(s.terminal) === normalize(route.terminal),
  );
  if (String(data.routeId) !== route.routeId || !segment?.stations)
    throw new Error("线路详情方向不匹配");
  return segment;
}
export const gpsMaxAge = 120000;

async function fetchVehicles(
  route: Pick<StationLine, "routeId" | "direction">,
  signal: AbortSignal,
) {
  const data = await stationRequest<{
    routeId: string | number;
    buses: DynamicVehicle[];
  }>(
    "getDynamicVehicle",
    { routeId: route.routeId, direction: String(route.direction) },
    signal,
  );
  if (String(data.routeId) !== route.routeId || !Array.isArray(data.buses))
    throw new Error("实时线路数据异常，请刷新重试");
  return data.buses;
}

export async function getSchedulePlates(routeId: string, signal: AbortSignal) {
  // 待发车辆可能仍在执行反向班次，排班 BusId 对应车辆 deviceNo。
  const results = await Promise.allSettled(
    [0, 1].map((direction) => fetchVehicles({ routeId, direction }, signal)),
  );
  const plates = new Map<string, string>();
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const { deviceNo, plateNo } of result.value) {
      const plate = plateNo?.trim();
      if (!deviceNo || !plate) continue;
      const previous = plates.get(deviceNo);
      plates.set(
        deviceNo,
        previous === undefined || previous === plate ? plate : "",
      );
    }
  }
  return plates;
}

export async function getDynamicVehicle(
  route: StationLine,
  stations: StationInfo[],
  signal: AbortSignal,
  segment?: LineSegment,
): Promise<BusInfo[]> {
  const vehicles = await fetchVehicles(route, signal);
  const now = Date.now();
  const buses: BusInfo[] = [];
  for (const b of vehicles) {
    const longitude = Number(b.lng),
      latitude = Number(b.lat);
    const gpsTimestamp = Date.parse(b.gpsTime?.replace(" ", "T") + "+08:00");
    if (
      b.direction !== route.direction ||
      !(longitude > 0 && longitude <= 180 && latitude > 0 && latitude <= 90) ||
      !(Math.abs(now - gpsTimestamp) <= gpsMaxAge)
    )
      continue;
    const next =
      b.nextStaName &&
      stations.find(
        (s) =>
          s.Sort === b.nextSngSeqNo &&
          matchesStop(b.nextStaName!, s, segment?.stations[s.Sort]),
      );
    buses.push({
      deviceNo: b.deviceNo,
      BusId: b.busId,
      plateNo: b.plateNo?.trim() ?? "",
      nextDistance:
        next &&
        b.nextDistance?.trim() &&
        Number.isFinite(Number(b.nextDistance)) &&
        Number(b.nextDistance) >= 0
          ? Math.round(Number(b.nextDistance))
          : null,
      BusNo: b.busNo,
      LatLng: { longitude, latitude },
      gpsTimestamp,
      nextSort: next ? next.Sort : null,
      nextEta:
        next &&
        b.nextStaEta !== null &&
        Number.isFinite(b.nextStaEta) &&
        b.nextStaEta >= 0
          ? b.nextStaEta
          : null,
    });
  }
  return buses;
}

/**
 * 线路GPS轨迹
 * @param lineId - 线路ID
 * @param lineType - 线路类型
 * @returns GPS坐标串 "经度,纬度;经度,纬度;..."
 */
export async function getLineGPS(
  lineId: number,
  lineType: number,
): Promise<string> {
  return request<string>("/dgbus/xzBusLine/cz/getLineGPS", {
    Line_Id: lineId,
    Line_Type: lineType,
  });
}

/**
 * 分段GPS轨迹
 * @param lineId - 线路ID
 * @param lineType - 线路类型
 * @returns 分段轨迹列表
 */
export async function getLineGPSList(
  lineId: number,
  lineType: number,
  signal?: AbortSignal,
): Promise<{ Type: number; gps: string }[]> {
  return request<{ Type: number; gps: string }[]>(
    "/dgbus/xzBusLine/cz/getLineGPSList",
    {
      Line_Id: lineId,
      Line_Type: lineType,
    },
    signal,
  );
}

/**
 * 当日发车计划
 * @param lineId - 线路ID
 * @param lineType - 线路类型
 * @returns 发车计划列表
 */
export async function getDayPlanTime(
  lineId: number,
  lineType: number,
): Promise<
  {
    BusId: string;
    Plan_Time: string;
    driverName: string;
    Run_Type: number;
    Start_Station_Name: string;
    startStationType: number;
    End_Station_Name: string;
  }[]
> {
  return request("/dgbus/xzBusLine/cz/getDayPlanTime", {
    Line_Id: lineId,
    Line_Type: lineType,
  });
}
