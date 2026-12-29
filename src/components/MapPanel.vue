<script setup lang="ts">
import { useMediaQuery, onKeyStroke } from "@vueuse/core";
import Drawer from "./ui/drawer/Drawer.vue";
import DrawerContent from "./ui/drawer/DrawerContent.vue";
import DrawerHeader from "./ui/drawer/DrawerHeader.vue";
import DrawerTitle from "./ui/drawer/DrawerTitle.vue";

defineProps<{ title: string }>();
const open = defineModel<boolean>("open", { required: true });
const desktop = useMediaQuery("(min-width: 48rem)");
onKeyStroke("Escape", () => {
  if (desktop.value && open.value) open.value = false;
});
</script>

<template>
  <template v-if="desktop">
    <aside
      v-if="open"
      :aria-label="title"
      class="relative z-30 ml-5 mt-3 mb-5 flex min-h-0 w-96 flex-1 flex-col overflow-y-auto rounded-2xl bg-white shadow-lg"
    >
      <div class="flex flex-col gap-1.5 p-4">
        <div class="flex items-center justify-between">
          <h2 class="font-semibold">{{ title }}</h2>
          <button
            type="button"
            class="cursor-pointer rounded-lg px-2 py-1 text-sm text-blue-600 hover:bg-blue-50"
            @click="open = false"
          >
            返回
          </button>
        </div>
        <slot name="header" />
      </div>
      <slot />
    </aside>
  </template>
  <Drawer v-else v-model:open="open">
    <DrawerContent :aria-describedby="undefined" @close-auto-focus.prevent>
      <DrawerHeader>
        <DrawerTitle>{{ title }}</DrawerTitle>
        <slot name="header" />
      </DrawerHeader>
      <slot />
    </DrawerContent>
  </Drawer>
</template>
