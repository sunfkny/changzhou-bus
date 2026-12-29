<script setup lang="ts">
import { ref, watch, computed, nextTick, onMounted, useTemplateRef } from "vue";
import { useRouter } from "vue-router";
import { useQuery } from "@tanstack/vue-query";
import { refDebounced } from "@vueuse/core";
import {
  getLineList,
  getStationList,
  getStationLines,
  matchesLine,
  findLineStop,
  getListByLine,
} from "../api/bus";
import type { LineInfo, StationLine } from "../types/bus";
import { useFavorites } from "../composables/useFavorites";

const router = useRouter();
const { favoriteLines, removeFavorite, openFavorite } = useFavorites();

const searchKeyword = ref("");
const debouncedKeyword = refDebounced(searchKeyword, 300);
const searchInput = useTemplateRef("searchInput");

onMounted(() => {
  nextTick(() => searchInput.value?.focus());
});

const mode = ref<"line" | "station">("line");
const keyword = computed(() => debouncedKeyword.value.trim());
const selected = ref<{ stationCode: string; Station_Name: string } | null>(
  null,
);
const opening = ref(false);
const error = ref("");
watch([searchKeyword, mode], () => {
  selected.value = null;
  error.value = "";
});
const stationQuery = useQuery({
  queryKey: computed(() => ["stationSearch", keyword.value]),
  enabled: computed(() => mode.value === "station" && !!keyword.value),
  retry: false,
  queryFn: async () => {
    const match = keyword.value.match(
      /^(?:https:\/\/wdzzp\.czgj\.cn:11060\/cz-bus-mp\/)?([a-z0-9]+)_([^?#/]+)/i,
    );
    if (match)
      return [
        { stationCode: match[1], Station_Name: decodeURIComponent(match[2]) },
      ];
    return getStationList(keyword.value);
  },
});
const routes = useQuery<StationLine[]>({
  queryKey: computed(() => [
    "stationLines",
    selected.value?.stationCode,
    selected.value?.Station_Name,
  ]),
  enabled: computed(() => !!selected.value),
  retry: false,
  refetchOnWindowFocus: false,
  refetchInterval: (q) => (q.state.error ? false : 10000),
  queryFn: ({ signal }) => getStationLines(selected.value!, signal),
});
function serviceStatus(route: StationLine) {
  if (Number(route.realTimeStatus) === 2) return "运营结束";
  return route.arrivalMinutes1 == null && route.remainingStops1 == null
    ? "待发车"
    : "运营中";
}
async function openRoute(route: StationLine) {
  const station = selected.value;
  if (!station || opening.value) return;
  opening.value = true;
  error.value = "";
  try {
    const lines = (await getLineList({ Line_Name: route.routeName })).filter(
      (l) => matchesLine(l, route),
    );
    if (lines.length !== 1) throw Error();
    const line = lines[0];
    const stops = await getListByLine(line.Line_Id, line.Line_Type);
    const stop = findLineStop(stops, station);
    if (!stop) throw Error();
    if (selected.value === station)
      await router.push({
        name: "map",
        params: { lineId: line.Line_Id, lineType: line.Line_Type },
        query: { station: stop.Station_Id },
      });
  } catch {
    if (selected.value === station)
      error.value = "未能确认该方向的站点，请重新查询或选择其他线路";
  } finally {
    opening.value = false;
  }
}

const searchQuery = useQuery({
  queryKey: computed(() => ["search", debouncedKeyword.value]),
  queryFn: () => getLineList({ Line_Name: keyword.value }),
  enabled: computed(() => mode.value === "line" && !!keyword.value),
});

const searchResults = computed(() => searchQuery.data.value ?? []);

const showResults = computed(() => searchKeyword.value.trim().length > 0);

function selectLine(line: LineInfo) {
  router.push({
    name: "map",
    params: { lineId: line.Line_Id, lineType: line.Line_Type },
  });
}

async function onOpenFavorite(line: Parameters<typeof openFavorite>[0]) {
  const lineInfo = await openFavorite(line);
  if (lineInfo) {
    router.push({
      name: "map",
      params: { lineId: lineInfo.Line_Id, lineType: lineInfo.Line_Type },
    });
  }
}
</script>

<template>
  <div
    class="flex-1 flex flex-col h-full md:w-full md:max-w-4xl md:mx-auto md:px-6 md:py-8 md:gap-5"
  >
    <!-- 固定顶部 -->
    <div class="sticky top-0 z-10 bg-gray-50">
      <header
        class="bg-white px-4 pt-8 pb-4 md:flex md:items-center md:gap-7 md:p-6 md:rounded-2xl md:shadow-sm"
      >
        <h1 class="text-2xl font-bold text-gray-800 mb-4 md:mb-0">常州公交</h1>

        <div class="flex gap-5 mb-3 md:mb-0 md:pt-1 text-sm font-medium">
          <button
            :class="
              mode === 'line'
                ? 'text-blue-600 border-b-2 pb-1'
                : 'text-gray-500 pb-1'
            "
            @click="mode = 'line'"
          >
            查线路
          </button>
          <button
            :class="
              mode === 'station'
                ? 'text-blue-600 border-b-2 pb-1'
                : 'text-gray-500 pb-1'
            "
            @click="mode = 'station'"
          >
            查站点
          </button>
        </div>
        <div class="relative md:flex-1">
          <input
            ref="searchInput"
            v-model="searchKeyword"
            class="w-full h-11 px-4 pr-10 bg-gray-100 rounded-full md:rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-400"
            :placeholder="mode === 'line' ? '搜索线路号' : '搜索站名'"
            @paste="
              (event) => {
                if (
                  event.clipboardData?.getData('text').includes('wdzzp.czgj.cn')
                )
                  mode = 'station';
              }
            "
          />
          <button
            v-if="searchKeyword"
            class="absolute right-3 top-1/2 -translate-y-1/2 p-0.5 rounded-full active:bg-gray-200"
            @click="searchKeyword = ''"
          >
            <svg
              class="w-4 h-4 text-gray-400"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>
      </header>
    </div>

    <!-- 可滚动内容 -->
    <div class="flex-1 overflow-y-auto md:rounded-2xl">
      <!-- 搜索结果 -->

      <div
        v-if="showResults && keyword !== searchKeyword.trim()"
        class="p-6 text-center text-gray-500"
      >
        搜索中…
      </div>
      <div
        v-else-if="showResults && mode === 'station'"
        class="px-4 text-sm md:px-6 md:bg-white md:rounded-2xl"
      >
        <p v-if="stationQuery.isLoading.value" class="py-4 text-gray-500">
          正在查询站点…
        </p>
        <p v-else-if="stationQuery.isError.value" class="py-4 text-gray-500">
          站点查询失败，请检查站名或链接
        </p>
        <p
          v-else-if="!stationQuery.data.value?.length"
          class="py-4 text-gray-500"
        >
          未找到相关站点
        </p>
        <div
          v-for="stop in stationQuery.data.value"
          :key="stop.stationCode"
          class="border-b border-gray-100"
        >
          <button
            class="flex w-full items-center gap-3 py-4 text-left md:hover:bg-blue-50"
            @click="
              selected =
                selected?.stationCode === stop.stationCode ? null : stop;
              error = '';
            "
          >
            <strong>{{ stop.Station_Name }}</strong><span
              class="text-xs text-gray-500"
              >站牌 {{ stop.stationCode }}</span
            >
            <span class="ml-auto text-blue-600">{{
              selected?.stationCode === stop.stationCode ? "收起" : "途经线路"
            }}</span>
          </button>
          <div
            v-if="selected?.stationCode === stop.stationCode"
            class="bg-gray-50 rounded-xl px-3 py-2 mb-3"
          >
            <p v-if="routes.isLoading.value">查询中…</p>
            <p v-else-if="routes.error.value">
              {{ routes.error.value.message }}
            </p>
            <p v-else-if="!routes.data.value?.length">暂无途经线路</p>
            <p v-if="opening || error" class="text-orange-600">
              {{ error || "正在定位站点…" }}
            </p>
            <button
              v-for="r in routes.data.value"
              :key="r.routeId + '-' + r.direction"
              :disabled="opening"
              class="flex items-center w-full gap-2 py-3 text-left border-b border-gray-100 last:border-0"
              @click="openRoute(r)"
            >
              <strong class="text-blue-600">{{ r.routeName }}</strong>
              <span class="flex-1">往 {{ r.terminal }}</span>
              <span class="text-right text-xs shrink-0">
                <span
                  class="block"
                  :class="
                    serviceStatus(r) === '运营中'
                      ? 'text-green-700'
                      : serviceStatus(r) === '待发车'
                        ? 'text-amber-700'
                        : 'text-gray-500'
                  "
                  >{{ serviceStatus(r) }}</span
                >
                <span
                  v-if="serviceStatus(r) === '运营中'"
                  class="text-orange-600"
                >
                  <span v-if="r.arrivalMinutes1 != null"
                    >{{ r.arrivalMinutes1 }} 分钟
                  </span>
                  <span v-if="r.remainingStops1 != null">{{
                    Number(r.remainingStops1) <= 1
                      ? "即将到站"
                      : "剩余 " + r.remainingStops1 + " 站"
                  }}</span>
                </span>
              </span>
            </button>
          </div>
        </div>
      </div>
      <div v-else-if="showResults" class="md:grid md:grid-cols-2 md:gap-4">
        <div
          v-for="line in searchResults"
          :key="`${line.Line_Id}-${line.Line_Type}`"
          class="p-4 border-b border-gray-50 active:bg-gray-50 md:cursor-pointer md:rounded-2xl md:bg-white md:p-5 md:hover:shadow-md md:transition-shadow"
          @click="selectLine(line)"
        >
          <div class="flex items-center justify-between">
            <div class="font-medium text-gray-800">{{ line.Line_Name }}</div>
            <div class="text-xs text-gray-400">¥{{ line.Ticket }}</div>
          </div>
          <div class="text-sm text-gray-500 mt-1">
            {{ line.Start_Station_Name }} → {{ line.End_Station_Name }}
          </div>
          <div class="text-xs text-gray-400 mt-1">
            {{ line.Start_Time }} - {{ line.End_Time }}
          </div>
        </div>
        <div
          v-if="searchResults.length === 0"
          class="p-8 text-center text-gray-400 md:col-span-2"
        >
          {{
            searchQuery.isLoading.value
              ? "搜索中…"
              : searchQuery.isError.value
                ? "线路查询失败"
                : "未找到相关线路"
          }}
        </div>
      </div>

      <!-- 收藏线路 -->
      <div v-else class="p-4 md:p-6 md:bg-white md:rounded-2xl">
        <div class="text-sm font-medium text-gray-700 mb-3">收藏线路</div>
        <div
          v-if="favoriteLines.length === 0"
          class="text-center text-gray-400 py-8 text-sm"
        >
          暂无收藏，在线路详情页点击收藏
        </div>
        <div
          v-else
          class="space-y-2 md:space-y-0 md:grid md:grid-cols-2 md:gap-3"
        >
          <div
            v-for="line in favoriteLines"
            :key="`${line.lineId}-${line.lineType}`"
            class="flex items-center justify-between p-3 bg-gray-50 rounded-xl active:bg-gray-100 md:cursor-pointer md:p-4 md:hover:bg-blue-50"
            @click="onOpenFavorite(line)"
          >
            <div>
              <div class="font-medium text-gray-800">{{ line.lineName }}</div>
              <div class="text-xs text-gray-500">
                {{ line.startStation }} → {{ line.endStation }}
              </div>
            </div>
            <div class="flex items-center gap-2">
              <button
                class="p-1 active:bg-gray-200 rounded-full"
                @click.stop="removeFavorite(line)"
              >
                <svg
                  class="w-4 h-4 text-gray-400"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="2"
                    d="M6 18L18 6M6 6l12 12"
                  />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
@media (min-width: 48rem) {
  button {
    cursor: pointer;
  }
}
</style>
