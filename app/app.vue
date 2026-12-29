<script setup lang="ts">
import type { RouteLocationNormalizedLoaded } from "vue-router";

const { current } = useBranch();
// a page of one branch starts anew after a switch, so no form, message or late answer moves on to the next branch;
// "Heute" follows the branch itself (useOrderingSettings), the rest has none
const pageKey = (route: RouteLocationNormalizedLoaded) =>
  ["menu", "hours", "reservations", "reservationSetup"].includes(route.meta.capability ?? "")
    ? `${route.path}@${current.value}`
    : route.path;
</script>

<template>
  <NuxtLayout>
    <NuxtPage :page-key="pageKey" />
  </NuxtLayout>
</template>
