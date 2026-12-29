import { test } from "node:test";
import assert from "node:assert/strict";
import { planGpsPoll } from "../src/utils/gpsPolling.ts";

function simulate(samples) {
  let state;
  return samples.map(([request, gps]) => {
    state = planGpsPoll(state, gps * 1000, request * 1000);
    return state.nextAt / 1000;
  });
}

test("连续两轮每十秒更新后，每个周期只发一次请求", () => {
  assert.deepEqual(
    simulate([
      [18, 10],
      [23, 10],
      [28, 20],
      [33, 20],
      [38, 30],
      [48, 40],
      [58, 50],
    ]),
    [23, 28, 33, 38, 48, 58, 68],
  );
});

test("时间戳改为五秒步进、丢失或跳变时恢复五秒检查", () => {
  const stable = [
    [18, 10],
    [23, 10],
    [28, 20],
    [33, 20],
    [38, 30],
  ];
  for (const gps of [35, 0, 45]) {
    assert.equal(simulate([...stable, [48, gps]]).at(-1), 53);
  }
});

test("不累加定时误差，后台挂起后不补发旧请求", () => {
  assert.deepEqual(
    simulate([
      [18, 10],
      [23.12, 15],
      [28.2, 20],
      [33.4, 25],
      [108, 35],
    ]),
    [23, 28, 33, 38, 113],
  );
});

test("空线路和另一方向独立从五秒开始", () => {
  assert.deepEqual(
    simulate([
      [18, 0],
      [23, 0],
      [28, 20],
    ]),
    [23, 28, 33],
  );
  assert.equal(planGpsPoll(undefined, 20000, 28000).nextAt, 33000);
});

function stable(lag) {
  let state;
  for (const [request, gps] of [
    [10, 10],
    [15, 10],
    [20, 20],
    [25, 20],
    [30, 30],
  ]) {
    state = planGpsPoll(state, gps * 1000, (request + lag) * 1000);
  }
  return state;
}

test("固定发布延迟不改变十秒节奏，服务器时间偏移也不触发加速", () => {
  for (const lag of [2, 8, 15, 20]) {
    const state = stable(lag);
    assert.equal(state.nextAt, (40 + lag) * 1000);
    assert.deepEqual(state.lag, {
      earliest: (lag - 5) * 1000,
      latest: lag * 1000,
    });
  }
});

test("相同的二十秒数据年龄，按各自的发布窗口决定是否加速", () => {
  const onTime = stable(20);
  const late = planGpsPoll(stable(10), 30000, 50000);
  assert.equal(onTime.nextAt - 50000, 10000);
  assert.equal(late.nextAt - 50000, 3000);
  assert.equal(late.expected, 50000);
  assert.deepEqual(late.lag, stable(10).lag);
  const retry = planGpsPoll(late, 30000, 53000);
  assert.equal(retry.nextAt - 53000, 2400);
  const capped = planGpsPoll(retry, 30000, 55400);
  assert.equal(capped.nextAt - 55400, 2000);
  let stale = capped;
  while (stale.nextAt < 65000) stale = planGpsPoll(stale, 30000, stale.nextAt);
  const stopped = planGpsPoll(stale, 30000, stale.nextAt);
  assert.equal(stopped.nextAt - stale.nextAt, 5000);
});

test("重复样本不污染发布时间，恢复后用最近一次旧样本约束窗口", () => {
  const previous = stable(8);
  const late = planGpsPoll(previous, 30000, 48000);
  const fresh = planGpsPoll(late, 40000, 51000);
  assert.equal(fresh.lag.earliest, 8000);
  assert.equal(fresh.nextAt, 58000);
});

test("跟踪车辆与线路最新样本隔离，换车后重学", () => {
  const previous = stable(8);
  const a = planGpsPoll(previous, 40000, 48000, 48000, {
    BusId: "A",
    gpsTimestamp: 30000,
  });
  assert.equal(a.lag, undefined);
  const b = planGpsPoll(a, 45000, 53000, 53000, {
    BusId: "A",
    gpsTimestamp: 35000,
  });
  assert.deepEqual(b.lag, { earliest: 13000, latest: 18000 });
  const switched = planGpsPoll(b, 50000, 58000, 58000, {
    BusId: "B",
    gpsTimestamp: 50000,
  });
  assert.equal(switched.lag, undefined);
  assert.equal(switched.nextAt, 63000);
});

test("慢响应不触发重叠请求，后台挂起后清除旧窗口", () => {
  const previous = stable(8);
  assert.equal(planGpsPoll(previous, 30000, 48000, 55000).nextAt, 55500);
  const resumed = planGpsPoll(previous, 90000, 110000);
  assert.equal(resumed.lag, undefined);
  assert.equal(resumed.nextAt, 115000);
});
