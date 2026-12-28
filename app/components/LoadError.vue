<script setup lang="ts">
import { RefreshCw } from "@lucide/vue";

/** Instead of what a page shows, when that could not be loaded. `error` is the one of `useBranchData`. */
const props = defineProps<{ error?: Error | null; retry: () => Promise<unknown> }>();
// useAsyncData wraps what the request threw
const cause = computed(() => props.error?.cause ?? props.error);
const busy = ref(false);
async function again() {
  busy.value = true;
  await props.retry();
  busy.value = false;
}
</script>

<template>
  <!-- another branch is active: the layout asks which one to show -->
  <div v-if="cause && !otherBranch(cause)" class="space-y-3">
    <ErrorAlert :message="errorMessage(cause)" />
    <Button variant="outline" :disabled="busy" @click="again">
      <RefreshCw aria-hidden="true" />Erneut versuchen
    </Button>
  </div>
</template>
