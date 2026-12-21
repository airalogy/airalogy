<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { Eye, EyeOff, KeyRound, Plus } from "@lucide/vue";
import { matchesServiceKey, type SavedAccountKey } from "@airalogy/plugin-sdk-web";
import {
  fetchPersonalKeys, removePersonalKey, revealPersonalKey, savePersonalKey, type ConnectionProvider,
} from "../api.js";
import { humanizeDateTime } from "../utils/humanize.js";
import ServiceKeyInput from "./ServiceKeyInput.vue";

const items = ref<SavedAccountKey[]>([]);
const providers = ref<ConnectionProvider[]>([]);
const available = computed(() => providers.value.filter(p => !items.value.some(i => i.plugin_id === p.plugin_id)));
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const draft = ref("");
const password = ref("");
const revealed = ref("");
const editing = ref<{ plugin: string; mode: "add" | "view" | "remove" } | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let revision = 0;

function clear() {
  revision++;
  clearTimeout(timer);
  editing.value = null;
  busy.value = false;
  password.value = revealed.value = draft.value = error.value = "";
}

function begin(plugin: string, mode: "add" | "view" | "remove") {
  clear();
  editing.value = { plugin, mode };
}

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const result = await fetchPersonalKeys();
    items.value = result.items;
    providers.value = result.providers;
  } catch {
    error.value = "Couldn’t load your connections.";
  } finally {
    loading.value = false;
  }
}

async function submit() {
  const action = editing.value;
  if (busy.value || !action) return;
  const current = ++revision;
  busy.value = true;
  error.value = "";
  try {
    if (action.mode === "add") {
      const provider = available.value.find(p => p.plugin_id === action.plugin);
      if (!provider || !matchesServiceKey(draft.value, provider.prefix)) {
        throw new Error(`Enter a ${provider?.provider} key starting with ${provider?.prefix}.`);
      }
      const item = await savePersonalKey(action.plugin, draft.value.trim());
      if (current === revision) {
        items.value.push(item);
        clear();
      }
      return;
    }
    const item = items.value.find(i => i.plugin_id === action.plugin);
    if (!item) return;
    if (action.mode === "remove") {
      await removePersonalKey(item.id);
      if (current === revision) {
        items.value = items.value.filter(i => i.id !== item.id);
        clear();
      }
      return;
    }
    const value = await revealPersonalKey(item, password.value);
    if (current !== revision || document.hidden) return;
    revealed.value = value;
    timer = setTimeout(clear, 30_000);
  } catch (err) {
    if (current === revision) error.value = err instanceof Error ? err.message : "Try again.";
  } finally {
    if (current === revision) {
      busy.value = false;
      password.value = "";
    }
  }
}

function hideSecret() {
  if (editing.value?.mode === "view") clear();
}
function onVisibilityChange() {
  if (document.hidden) hideSecret();
}

onMounted(() => {
  void load();
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", hideSecret);
});
onBeforeUnmount(() => {
  clear();
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("pagehide", hideSecret);
});
</script>

<template>
  <section class="card account-connections" data-private-credential data-testid="account-connections" @keydown.esc="clear">
    <h3><KeyRound :size="15" /> Saved keys</h3>
    <p class="muted">Your keys follow your account across devices. Only you can view them.</p>
    <p class="muted">To give a lab a separate copy, choose your saved key in Admin → Integrations.</p>
    <p v-if="loading" role="status">Loading…</p>
    <template v-else>
      <div v-for="item in items" :key="item.id" class="connection">
        <div class="key-row">
          <div>
            <strong>{{ item.provider }}</strong> <span class="preview">{{ item.masked_preview }}</span>
            <p class="muted">Saved {{ humanizeDateTime(item.created_at) }}</p>
          </div>
          <div v-if="editing?.plugin !== item.plugin_id" class="row-actions">
            <button type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="begin(item.plugin_id, 'view')">
              <Eye :size="14" /> View key
            </button>
            <button type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="begin(item.plugin_id, 'remove')">Remove</button>
          </div>
        </div>
        <div v-if="editing?.plugin === item.plugin_id" class="key-action">
          <div v-if="revealed" class="key-row">
            <div class="key-text">
              <code data-private-credential>{{ revealed }}</code>
              <p class="muted">Hides after 30 seconds or when you leave this tab.</p>
            </div>
            <button type="button" class="btn btn-sm btn-secondary" @click="clear"><EyeOff :size="14" /> Hide</button>
          </div>
          <form v-else class="key-row" @submit.prevent="submit">
            <label v-if="editing.mode === 'view'" class="field-row">
              <span class="field-label">Confirm your password to view this key</span>
              <input v-model="password" type="password" class="input" autocomplete="current-password" required :disabled="busy" />
            </label>
            <p v-else>Remove this key from your account? Existing lab copies will keep working.</p>
            <div class="row-actions">
              <button type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="clear">Cancel</button>
              <button type="submit" class="btn btn-sm" :class="editing.mode === 'remove' ? 'btn-danger' : 'btn-primary'" :disabled="busy">
                {{ editing.mode === "view" ? "Show key" : "Remove from account" }}
              </button>
            </div>
          </form>
        </div>
      </div>
      <div v-for="provider in available" :key="provider.plugin_id" class="connection">
        <div class="key-row">
          <strong>{{ provider.provider }}</strong>
          <button v-if="editing?.plugin !== provider.plugin_id" type="button" class="btn btn-sm btn-secondary"
            :disabled="busy" @click="begin(provider.plugin_id, 'add')"><Plus :size="14" /> Add key</button>
        </div>
        <form v-if="editing?.plugin === provider.plugin_id" class="key-row" autocomplete="off" @submit.prevent="submit">
          <label class="field-row">
            <span class="field-label">{{ provider.provider }} API key</span>
            <ServiceKeyInput v-model="draft" :placeholder="`Paste a key starting with ${provider.prefix}`" required :disabled="busy" />
          </label>
          <div class="row-actions">
            <button type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="clear">Cancel</button>
            <button type="submit" class="btn btn-sm btn-primary" :disabled="busy || !draft.trim()">Save to my account</button>
          </div>
        </form>
      </div>
      <p v-if="!items.length && !available.length && !error" class="muted">No services in this lab support saved keys yet.</p>
      <p v-if="error" role="alert">{{ error }} <button v-if="!editing" class="btn btn-sm btn-secondary" @click="load">Try again</button></p>
    </template>
  </section>
</template>

<style scoped>
.account-connections { font-size: 13px; }
h3 { margin: 0 0 6px; font-size: 15px; display: flex; align-items: center; gap: 8px; }
p { line-height: 1.5; margin: 3px 0 0; }
.connection { border-top: 1px solid var(--border-subtle); margin-top: 16px; padding-top: 16px; }
.key-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.key-row + .key-row, .key-action { margin-top: 14px; }
form.key-row { align-items: flex-end; }
.key-row .field-row, .key-text { flex: 1 1 280px; min-width: 0; margin: 0; }
.field-row textarea { height: 38px; line-height: 20px; padding-block: 8px; }
.preview { margin-left: 6px; color: var(--text-secondary); }
.key-text { overflow-wrap: anywhere; }
.key-text code { user-select: all; }
[role="alert"] { margin-top: 10px; color: var(--danger); }
</style>
