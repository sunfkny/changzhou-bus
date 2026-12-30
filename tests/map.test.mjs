import assert from "node:assert/strict";
import test from "node:test";
import { loadAMap } from "../src/utils/amap.ts";
import { nearestStation } from "../src/utils/haversine.ts";
import { getLineGPSList, getListByLine, resolveRoute } from "../src/api/bus.ts";

const line = {
  Line_Name: "4路",
  Start_Station_Name: "江南商场公交站",
  End_Station_Name: "罗溪首末站",
};
const stations = [5, 2, 4, 1, 3].map((Sort) => ({
  Sort,
  stationCode: String(Sort),
  Station_Name: String(Sort),
}));

test("按站序跳过空站、请求失败和反向线路，匹配后停止", async (t) => {
  const route = {
    routeName: line.Line_Name,
    origin: line.Start_Station_Name,
    terminal: line.End_Station_Name,
    routeId: "3204000100000030",
    direction: 1,
  };
  const calls = [];
  const responses = {
    1: [],
    3: [{ ...route, origin: route.terminal, terminal: route.origin }],
    4: [route],
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    const code = url.searchParams.get("stationCode");
    calls.push(code);
    if (code === "2") throw new Error("网络异常");
    return Response.json({ code: 200, data: { lineInfo: responses[code] } });
  });
  const result = await resolveRoute(line, stations, new AbortController().signal);
  assert.deepEqual(result, route);
  assert.deepEqual(calls, ["1", "2", "3", "4"]);
});

test("取消实时线路查询后不再尝试下一站", async (t) => {
  const controller = new AbortController();
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    controller.abort();
    throw controller.signal.reason;
  });
  await assert.rejects(resolveRoute(line, stations, controller.signal), {
    name: "AbortError",
  });
  assert.equal(fetchMock.mock.callCount(), 1);
});

const stops = [119.92, 119.95, 119.97].map((longitude) => ({
  LatLng: { longitude, latitude: 31.8 },
}));

test("未定位或两公里内没有站点时不选中首站", () => {
  assert.equal(nearestStation(stops, null), null);
  assert.equal(nearestStation(stops, { lng: 119.95, lat: 31.819 }), null);
  assert.equal(nearestStation([], { lng: 119.95, lat: 31.8 }), null);
});

test("定位在附近时按实际距离选站，包括首站", () => {
  assert.equal(nearestStation(stops, { lng: 119.95, lat: 31.817 }), stops[1]);
  assert.equal(nearestStation(stops, { lng: 119.92, lat: 31.8 }), stops[0]);
});

test("快速重进共享地图脚本，加载失败后可以重试", async (t) => {
  const scripts = [];
  globalThis.window = { setTimeout, clearTimeout };
  globalThis.document = {
    createElement: () => ({ remove() {} }),
    head: { appendChild: (script) => scripts.push(script) },
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  const pending = loadAMap();
  assert.equal(loadAMap(), pending);
  assert.equal(scripts.length, 1);
  scripts[0].onerror();
  await assert.rejects(pending, /地图加载失败/);

  const retry = loadAMap();
  assert.equal(scripts.length, 2);
  window.AMap = { Map: class {} };
  scripts[1].onload();
  await retry;
  await loadAMap();
  assert.equal(scripts.length, 2);
});

test("取消轨迹请求时独立的站点请求仍能完成", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    if (url.pathname.endsWith("getLineGPSList")) {
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    }
    return Response.json({ resCode: 10000, value: stops });
  });
  const controller = new AbortController();
  const path = getLineGPSList(98, 1, controller.signal);
  const stations = getListByLine(98, 1);
  controller.abort();
  await assert.rejects(path, { name: "AbortError" });
  assert.deepEqual(await stations, stops);
});

test("缺少 AbortSignal.any 时仍可取消和超时", async (t) => {
  const any = AbortSignal.any;
  AbortSignal.any = undefined;
  t.after(() => {
    AbortSignal.any = any;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(
    globalThis,
    "fetch",
    (_, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  const controller = new AbortController();
  const path = getLineGPSList(98, 1, controller.signal);
  const stations = getListByLine(98, 1);
  controller.abort();
  await assert.rejects(path, { name: "AbortError" });
  t.mock.timers.tick(8000);
  await assert.rejects(stations, { name: "TimeoutError" });
});
