/**
 * 常州公交API类型定义
 * API Base URL: https://nczxserv.czsmk.com:8444
 */

// 线路类型枚举
export enum LineType {
  DOWN = 1, // 下行
  UP = 2, // 上行
  CIRCLE = 3, // 环线
}

// 经纬度坐标
export interface LatLng {
  longitude: number;
  latitude: number;
}

// 线路信息
export interface LineInfo {
  Line_Id: number;
  mainLineId: number;
  Line_Type: LineType;
  Line_Name: string;
  Start_Time: string;
  End_Time: string;
  Ticket: number;
  Mile: number;
  Start_Station_Name: string;
  End_Station_Name: string;
  Plan_Time: string | null;
  Station_Sort: number | null;
}

// 站点信息
export interface StationInfo {
  Line_Id: string;
  Line_Type: number;
  Station_Id: string;
  stationCode: string;
  Station_Name: string;
  Sort: number;
  gpsSort: number;
  Distance: number;
  LatLng: LatLng;
  Type: number;
}

// 附近站点
export interface NearStation {
  Station_Id: string;
  stationCode: string;
  Station_Name: string;
  LatLng: LatLng;
  Distance: number;
}

export interface StationLine {
  routeId: string;
  direction: number;
  routeName: string;
  origin: string;
  terminal: string;
  arrivalMinutes1?: number | null;
  realTimeStatus?: number;
  remainingStops1?: string | null;
}

export interface LineStop {
  stationId: string;
  seqNo: number;
  stopName: string;
  lng: string;
  lat: string;
  preStationDistance: string | null;
  preStationEta: number | null;
  trafficSpeed: string | null;
  buses?: (DynamicVehicle & { toEBoardEta: number | null })[] | null;
}
export interface LineSegment {
  direction: number;
  origin: string;
  terminal: string;
  startTime: string;
  endTime: string;
  distance: string;
  targetSeqNo: number;
  targetStationId: string;
  stations: Record<number, LineStop>;
}

export interface DynamicVehicle {
  deviceNo?: string;
  busId: string;
  busNo: string;
  plateNo?: string | null;
  nextDistance?: string | null;
  lng: string;
  lat: string;
  gpsTime: string | null;
  direction: number;
  nextSngSeqNo: number | null;
  nextStaName: string | null;
  nextStaEta: number | null;
}

export interface BusInfo {
  deviceNo?: string;
  BusId: string;
  BusNo: string;
  plateNo: string;
  nextDistance: number | null;
  LatLng: LatLng;
  gpsTimestamp: number;
  nextSort: number | null;
  nextEta: number | null;
}

// API响应
export interface ApiResponse<T> {
  resCode: number;
  resMsg: string;
  value: T;
}
