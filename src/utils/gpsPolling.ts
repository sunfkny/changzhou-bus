const minInterval = 2000;
const fast = 5000;
const slow = 10000;

interface PublicationWindow {
  earliest: number;
  latest: number;
}

export interface GpsPolling {
  source?: string;
  sample: number;
  checkedAt: number;
  firstSeenAt: number;
  slowCycles: number;
  lag?: PublicationWindow;
  nextAt: number;
  expected?: number;
}

// 上一次还没有此样本，本次已可读取。用两次请求的中点估计服务端的采样时刻。
function observeLag(previous: GpsPolling, sample: number, checkedAt: number) {
  const earliest = previous.checkedAt - sample;
  const latest = checkedAt - sample;
  const lag = previous.lag;
  if (!lag) return { earliest, latest };
  // 两个区间重叠时收窄估计，错开时逐步适应发布时间的变化。
  if (earliest > lag.latest || latest < lag.earliest) {
    return {
      earliest: (lag.earliest + earliest) / 2,
      latest: (lag.latest + latest) / 2,
    };
  }
  return {
    earliest: Math.max(lag.earliest, earliest),
    latest: Math.min(lag.latest, latest),
  };
}

function retryDelay(overdue: number) {
  // 只对超过预计发布时间的部分加速。持续停报时退回常规检查。
  if (overdue >= 15000) return fast;
  if (overdue > 10000) return minInterval + (overdue - 10000) * 0.6;
  return Math.max(minInterval, 3000 - overdue * 0.2);
}

export function planGpsPoll(
  previous: GpsPolling | undefined,
  timestamp: number,
  started: number,
  received = started,
  tracked?: { BusId: string; gpsTimestamp: number },
): GpsPolling {
  const source = tracked?.BusId;
  const sample = tracked?.gpsTimestamp ?? timestamp;
  const checkedAt = (started + received) / 2;
  const recent = previous && Math.abs(started - previous.nextAt) < fast;
  const anchor =
    recent && Math.abs(started - previous.nextAt) < 1000
      ? previous.nextAt
      : started;
  let nextAt = anchor + fast;
  let firstSeenAt = checkedAt;
  let slowCycles = 0;
  let lag: PublicationWindow | undefined;
  let expected: number | undefined;

  if (recent && previous.source === source && previous.sample && sample) {
    const delta = sample - previous.sample;
    if (delta === 0) {
      firstSeenAt = previous.firstSeenAt;
      lag = previous.lag;
      slowCycles = previous.slowCycles;
    } else if (
      delta === slow ||
      (delta === fast && previous.slowCycles !== 2)
    ) {
      lag = observeLag(previous, sample, checkedAt);
      if (delta === slow) slowCycles = Math.min(2, previous.slowCycles + 1);
    }

    const period = slowCycles === 2 ? slow : fast;
    // 首次读取可能已经很旧，尚未观察到更新时仅按等待时长判断。
    expected = lag
      ? sample + period + lag.latest
      : delta === 0
        ? firstSeenAt + slow
        : undefined;
    const overdue = expected === undefined ? 0 : checkedAt - expected;
    if (delta === 0 && slowCycles === 1 && checkedAt - firstSeenAt < slow) {
      expected = sample + slow + (lag?.latest ?? 0);
    } else if (delta === 0 && overdue >= -250) {
      // 容忍请求耗时抖动，避免临近窗口末端时误触最短间隔。
      nextAt = started + retryDelay(Math.max(0, overdue));
    } else if (lag && expected !== undefined) {
      // 请求预计在窗口末端到达服务端，避免网络耗时逐轮累加。
      const due = expected - (received - started) / 2;
      nextAt = Math.min(anchor + period, Math.max(started + minInterval, due));
    }
  }
  return {
    source,
    sample,
    checkedAt,
    firstSeenAt,
    slowCycles,
    lag,
    expected,
    nextAt: Math.round(Math.max(nextAt, started + minInterval, received + 500)),
  };
}
