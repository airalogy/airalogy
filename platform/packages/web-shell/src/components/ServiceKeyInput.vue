<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { prepareCredentialInput } from "@airalogy/plugin-sdk-web";

const model = defineModel<string>({ required: true });
const field = ref<HTMLTextAreaElement>();
function bind() {
  if (field.value) prepareCredentialInput(field.value, value => { model.value = value; }, model.value);
}
onMounted(bind);
watch(model, value => { if (!value) bind(); });
</script>

<template>
  <textarea ref="field" class="input" rows="1" autocomplete="off" data-private-credential />
</template>
