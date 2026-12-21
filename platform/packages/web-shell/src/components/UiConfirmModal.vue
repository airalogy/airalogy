<script setup lang="ts">
import { AlertTriangle } from "@lucide/vue";
import OriginModal from "./motion/OriginModal.vue";
import type { PointOrigin } from "./motion/motionPresets.js";

withDefaults(
  defineProps<{
    open: boolean;
    origin?: PointOrigin | null;
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    tone?: "danger" | "primary";
    testId?: string;
  }>(),
  {
    origin: null,
    confirmLabel: "Confirm",
    cancelLabel: "Cancel",
    tone: "primary",
    testId: "confirm-dialog",
  },
);

const emit = defineEmits<{
  (e: "confirm"): void;
  (e: "cancel"): void;
}>();
</script>

<template>
  <OriginModal
    :open="open"
    :origin="origin"
    max-width="430px"
    :test-id="testId"
    @close="emit('cancel')"
  >
    <div class="ui-confirm-head">
      <span
        v-if="tone === 'danger'"
        class="ui-confirm-icon is-danger"
        aria-hidden="true"
      >
        <AlertTriangle :size="16" />
      </span>
      <h3 class="ui-confirm-title">{{ title }}</h3>
    </div>

    <p class="ui-confirm-body">{{ message }}</p>

    <div class="ui-confirm-actions">
      <button
        type="button"
        class="btn btn-secondary"
        data-testid="confirm-dialog-cancel"
        @click="emit('cancel')"
      >
        {{ cancelLabel }}
      </button>
      <button
        type="button"
        class="btn"
        :class="tone === 'danger' ? 'btn-danger' : 'btn-primary'"
        data-testid="confirm-dialog-accept"
        @click="emit('confirm')"
      >
        {{ confirmLabel }}
      </button>
    </div>
  </OriginModal>
</template>

<style scoped>
.ui-confirm-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.ui-confirm-icon {
  width: 30px;
  height: 30px;
  border-radius: var(--radius-control);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.ui-confirm-icon.is-danger {
  background: var(--danger-soft);
  color: var(--danger);
}

.ui-confirm-title {
  margin: 0;
  font-family: var(--font-editorial);
  font-size: 19px;
  font-weight: 500;
  letter-spacing: -0.015em;
  color: var(--text-primary);
  line-height: 1.25;
}

.ui-confirm-body {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.ui-confirm-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
}
</style>
