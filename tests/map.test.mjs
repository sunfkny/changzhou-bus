import assert from "node:assert/strict";
import test from "node:test";
import { loadAMap } from "../src/utils/amap.ts";
import { nearestStation } from "../src/utils/haversine.ts";
import { getLineGPSList, getListByLine } from "../src/api/bus.ts";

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
