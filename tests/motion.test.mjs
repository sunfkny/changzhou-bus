import { test } from "node:test";
import assert from "node:assert/strict";
import {
  vehicleMotion,
  turn,
  routeBetween,
} from "../src/utils/vehicleDirection.ts";

import { easeInOut } from "../src/utils/mapMotion.ts";

test("车辆和镜头在两端缓动，中段速度最高", () => {
  const points = [0, 0.25, 0.5, 0.75, 1].map(easeInOut);
  assert.deepEqual(points, [0, 0.15625, 0.5, 0.84375, 1]);
});

const start = { longitude: 119.9, latitude: 31.8 };
const bend = { longitude: 119.901, latitude: 31.8 };
const end = { longitude: 119.901, latitude: 31.801 };
const paths = [[start, bend, end]];

test("车辆沿拐角前进并停在最新 GPS 坐标", () => {
  const sample = vehicleMotion(start, end, paths, 0);
  assert.deepEqual(sample(0).position, start);
  assert.equal(sample(0.25).position.latitude, start.latitude);
  assert.equal(sample(0.75).position.longitude, end.longitude);
  assert.deepEqual(sample(1).position, end);
});
test("车头跨过正东方向时取短弧", () => {
  assert.equal(turn(355, 5), 10);
  assert.equal(turn(5, 355), -10);
});
test("不为反向跳点、无轨迹或异常跨度插值", () => {
  assert.equal(vehicleMotion(end, start, paths, 0), undefined);
  assert.equal(vehicleMotion(start, end, [], 0), undefined);
  const far = { ...start, longitude: 120 };
  assert.equal(vehicleMotion(start, far, [[start, far]], 0), undefined);
});

test("同屏包含回折路段、途中站点，排除区间外的折点", () => {
  const vehicle = { ...start, longitude: 119.9005 };
  const stop = {
    Sort: 4,
    LatLng: { ...start, latitude: end.latitude, longitude: 119.9005 },
  };
  const via = { Sort: 3, LatLng: { ...bend, latitude: 31.8003 } };
  const route = [[start, bend, end, { ...start, latitude: end.latitude }]];
  assert.deepEqual(routeBetween(vehicle, 3, stop, [via, stop], route), [
    stop.LatLng,
    via.LatLng,
    bend,
    end,
  ]);
  assert.deepEqual(
    routeBetween(stop.LatLng, null, { Sort: 2, LatLng: vehicle }, [], route),
    [vehicle, bend, end],
  );
  assert.deepEqual(routeBetween(vehicle, 3, stop, [via, stop], []), [
    stop.LatLng,
    via.LatLng,
  ]);
});
