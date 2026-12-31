import assert from "node:assert/strict";
import test from "node:test";
import { stationArrival } from "../src/utils/estimateArrivalTime.ts";

const stations = [
  "茶花路星港路",
  "凯尔枫尚南门",
  "玫瑰路香樟路",
  "大运河之星",
  "钟楼人力资源服务中心",
  "常州大数据产业园",
].map((Station_Name, i) => ({ Station_Name, Sort: i + 1, Distance: 500 }));
const bus = { nextSort: 2, nextDistance: 18, nextEta: 15 };
const sections = {
  2: { preStationEta: 120 },
  3: { preStationEta: 65 },
  4: { preStationEta: "75" },
  5: { preStationEta: 70 },
  6: { preStationEta: 60 },
};

test("98 路到产业园按下一站剩余秒数加四段耗时，合计后向上取整", () => {
  assert.deepEqual(stationArrival(bus, stations, 6, sections, null), {
    time: 5,
    stops: 5,
    estimated: true,
  });
  assert.equal(stationArrival(bus, stations, 1, sections, null), null);
  assert.equal(stationArrival(bus, stations, 2, sections, null).time, 1);
});

test("优先使用所选站官方时间，缺少单段耗时时按距离补算", () => {
  assert.deepEqual(stationArrival(bus, stations, 6, sections, 7), {
    time: 7,
    stops: 5,
    estimated: false,
  });
  const partial = { ...sections, 6: { preStationDistance: "500" } };
  assert.equal(stationArrival(bus, stations, 6, partial, null).time, 6);
});
