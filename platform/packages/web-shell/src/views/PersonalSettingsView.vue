<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { ArrowLeftRight, Code2, Eye, KeyRound, LayoutGrid, LogIn, LogOut, RefreshCw, ShieldCheck, SlidersHorizontal, UserCheck } from "@lucide/vue";
import {
  fetchMySessions,
  revokeMySessionApi,
  updateProfileApi,
  type AuthState,
  type PermissionDomain,
  type ProjectSummary,
  type UserSessionSummary,
} from "../api.js";
import SegmentedTabs from "../components/motion/SegmentedTabs.vue";
import LoadingButton from "../components/motion/LoadingButton.vue";
import { captureClickOrigin, type PointOrigin } from "../components/motion/motionPresets.js";
import { humanizeDateTime, showTechDetails, toggleTechDetails } from "../utils/humanize.js";
import AccountConnections from "../components/AccountConnections.vue";
import LanguagePreferencesForm from "../components/LanguagePreferencesForm.vue";
import { useLanguage } from "../composables/useLanguage.js";
import type { LanguagePreferences } from "@airalogy/spec/language";
import TokensView from "./TokensView.vue";

const props = withDefaults(
  defineProps<{
    auth: AuthState;
    organizationId: string;
    domains: PermissionDomain[];
    projects: ProjectSummary[];
    agentSyncActive: boolean;
    followAgentStage: boolean;
    sidebarCollapsed: boolean;
    showLabDirectory?: boolean;
    initialTab?: string;
  }>(),
  {
    initialTab: "profile",
  },
);

const emit = defineEmits<{
  (e: "openAuth", origin: PointOrigin | null): void;
  (e: "signOut"): void;
  (e: "openAgentLens"): void;
  (e: "openLabs"): void;
  (e: "update:followAgentStage", val: boolean): void;
  (e: "update:sidebarCollapsed", val: boolean): void;
  (e: "changed"): void;
  (e: "languageSaved", preferences: LanguagePreferences): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const VALID_TABS = new Set(["profile", "connections", "keys", "preferences"]);
const activeTab = ref<string>(VALID_TABS.has(props.initialTab) ? props.initialTab : "profile");

watch(
  () => props.initialTab,
  (next) => {
    if (next && VALID_TABS.has(next)) activeTab.value = next;
  },
);

const language = useLanguage();
const t = (key: string) => language.value.t(key);
const tabs = computed(() => [
  { id: "profile", label: t("Profile & Security"), testId: "personal-tab-profile" },
  { id: "connections", label: t("Connections"), testId: "personal-tab-connections" },
  { id: "keys", label: t("Developer"), testId: "personal-tab-keys" },
  { id: "preferences", label: t("Preferences"), testId: "personal-tab-preferences" },
]);

const displayNameInput = ref(props.auth.user?.display_name ?? "");
const currentPassword = ref("");
const newPassword = ref("");
const savingProfile = ref(false);
const savingPassword = ref(false);

const sessions = ref<UserSessionSummary[]>([]);
const loadingSessions = ref(false);
const revokingSessionId = ref<string | null>(null);

watch(
  () => props.auth.user,
  (u) => {
    displayNameInput.value = u?.display_name ?? "";
    if (u) {
      void loadSessions();
    } else {
      sessions.value = [];
    }
  },
  { immediate: true },
);

const canIssuePersonalKeys = computed(() => {
  if (!props.auth.authenticated) return !props.auth.auth_required;
  return props.auth.user?.role === "admin" || props.auth.user?.role === "researcher";
});

async function loadSessions() {
  if (!props.auth.authenticated) {
    sessions.value = [];
    return;
  }
  loadingSessions.value = true;
  try {
    sessions.value = await fetchMySessions();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    loadingSessions.value = false;
  }
}

async function onSaveProfile() {
  if (!displayNameInput.value.trim()) {
    emit("notify", "error", "Display name cannot be empty.");
    return;
  }
  savingProfile.value = true;
  try {
    await updateProfileApi({ display_name: displayNameInput.value.trim() });
    emit("notify", "success", "Personal profile updated.");
    emit("changed");
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    savingProfile.value = false;
  }
}

async function onChangePassword() {
  if (!currentPassword.value || newPassword.value.length < 15) {
    emit("notify", "error", "Enter your current password and a new password (min 15 characters).");
    return;
  }
  savingPassword.value = true;
  try {
    await updateProfileApi({
      current_password: currentPassword.value,
      new_password: newPassword.value,
    });
    await loadSessions();
    emit("notify", "success", "Password updated. Other devices signed out.");
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    currentPassword.value = newPassword.value = "";
    savingPassword.value = false;
  }
}

async function onRevokeSession(sessionId: string) {
  revokingSessionId.value = sessionId;
  try {
    await revokeMySessionApi(sessionId);
    emit("notify", "info", "Session revoked.");
    await loadSessions();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    revokingSessionId.value = null;
  }
}

onMounted(() => {
  if (props.auth.authenticated) {
    void loadSessions();
  }
});
</script>

<template>
  <section class="settings-workbench" data-testid="personal-settings-view">
    <header class="page-header">
      <div>
        <h1 class="editorial-title">{{ t("Personal Settings") }}</h1>
        <p>{{ t("Manage your profile, sign-in security, connections and preferences.") }}</p>
      </div>
      <div class="settings-header-identity">
        <span class="badge" :class="auth.authenticated ? 'badge-success' : 'badge-neutral'">
          {{ auth.authenticated && auth.user ? auth.user.role : "Guest" }}
        </span>
        <span class="muted" style="font-size: 13px">
          {{ auth.authenticated && auth.user ? auth.user.email : "Local session" }}
        </span>
        <button v-if="showLabDirectory && auth.user" type="button" class="btn btn-secondary btn-sm"
          data-testid="settings-all-labs" @click="emit('openLabs')">
          <LayoutGrid :size="14" /> {{ t("All labs") }}
        </button>
      </div>
    </header>

    <div class="settings-tab-row">
      <SegmentedTabs v-model="activeTab" :tabs="tabs" layout-id="personal-settings-tabs" />
    </div>

    <!-- Tab 1: Profile & Security -->
    <div v-if="activeTab === 'profile'" class="settings-panel">
      <div v-if="!auth.authenticated || !auth.user" class="card settings-sheet">
        <div class="settings-sheet-section">
          <div class="settings-section-head">
            <div>
              <h3>Not Signed In</h3>
              <p class="muted">
                You are currently browsing as a local Guest Researcher. Sign in to manage your personal profile,
                password, and active login sessions.
              </p>
            </div>
            <button
              type="button"
              class="btn btn-primary"
              data-testid="personal-signin-btn"
              @click="emit('openAuth', captureClickOrigin($event))"
            >
              <LogIn :size="14" />
              <span>Sign In / Create Account</span>
            </button>
          </div>
        </div>
      </div>

      <div v-else class="card settings-sheet">
        <!-- Identity & Display Name -->
        <div class="settings-sheet-section">
          <div class="settings-section-head">
            <div>
              <h3><UserCheck :size="15" class="settings-inline-icon" /> Profile</h3>
              <p v-if="auth.user.member_name" class="muted">
                This lab lists you as {{ auth.user.member_name }}. Your account name and email are shared across labs.
              </p>
              <p class="muted" v-else>Your name and email are shared across labs. Each lab assigns your role separately.</p>
            </div>
            <div class="row-actions">
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                @click="emit('openAuth', captureClickOrigin($event))"
              >
                <ArrowLeftRight :size="13" />
                <span>Switch Account</span>
              </button>
              <button type="button" class="btn btn-secondary btn-sm" @click="emit('signOut')">
                <LogOut :size="13" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>

          <form class="settings-form-grid" @submit.prevent="onSaveProfile">
            <label class="field-row">
              <span class="field-label">Display Name</span>
              <input
                v-model="displayNameInput"
                class="input"
                type="text"
                required
                data-testid="personal-display-name-input"
              />
            </label>
            <label class="field-row">
              <span class="field-label">Email</span>
              <input class="input" type="email" :value="auth.user.email" disabled />
            </label>
            <label class="field-row">
              <span class="field-label">Role in this lab</span>
              <input class="input" type="text" :value="auth.user.role" disabled />
            </label>
            <div class="settings-form-actions">
              <LoadingButton
                type="submit"
                variant="primary"
                size="sm"
                :loading="savingProfile"
                test-id="personal-save-profile-btn"
              >
                Save profile
              </LoadingButton>
            </div>
          </form>
        </div>

        <!-- Change Password -->
        <div class="settings-sheet-section">
          <div class="settings-section-head">
            <div>
              <h3><ShieldCheck :size="15" class="settings-inline-icon" /> Password</h3>
              <p class="muted">Use at least 15 characters. Changing your password signs out your other devices.</p>
              <p v-if="auth.user.email === 'admin@demo.lab' || auth.user.email === 'viewer@demo.lab'" class="muted">
                Public demo passwords have been retired. If you need access, ask the server administrator for a reset link.
              </p>
            </div>
          </div>
          <form class="settings-form-grid" @submit.prevent="onChangePassword">
            <label class="field-row">
              <span class="field-label">Current Password</span>
              <input
                v-model="currentPassword"
                class="input"
                type="password"
                autocomplete="current-password"
                placeholder="••••••••"
              />
            </label>
            <label class="field-row">
              <span class="field-label">New Password</span>
              <input
                v-model="newPassword"
                class="input"
                type="password"
                minlength="15"
                autocomplete="new-password"
                placeholder="At least 15 characters"
              />
            </label>
            <div class="settings-form-actions">
              <LoadingButton
                type="submit"
                variant="secondary"
                size="sm"
                :loading="savingPassword"
                :disabled="!currentPassword || newPassword.length < 15"
              >
                Update password
              </LoadingButton>
            </div>
          </form>
        </div>

        <!-- Active Sessions -->
        <div class="settings-sheet-section">
          <div class="settings-section-head">
            <div>
              <h3>Active Sessions</h3>
              <p class="muted">Browser sessions authenticated with your account.</p>
            </div>
            <LoadingButton variant="secondary" size="sm" :loading="loadingSessions" @click="loadSessions">
              <RefreshCw :size="13" />
              <span>Refresh</span>
            </LoadingButton>
          </div>

          <div v-if="sessions.length === 0" class="muted" style="font-size: 13px">
            No recorded browser sessions yet.
          </div>
          <div v-else class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Status</th>
                  <th>Started</th>
                  <th>Expires</th>
                  <th style="text-align: right">Action</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in sessions" :key="s.session_id">
                  <td class="mono" style="font-size: 12px">{{ s.session_id }}</td>
                  <td>
                    <span
                      class="badge"
                      :class="s.is_current ? 'badge-info' : s.active ? 'badge-success' : 'badge-neutral'"
                    >
                      {{ s.is_current ? "Current" : s.active ? "Active" : "Revoked" }}
                    </span>
                  </td>
                  <td class="muted tabular">{{ humanizeDateTime(s.created_at) }}</td>
                  <td class="muted tabular">{{ humanizeDateTime(s.expires_at) }}</td>
                  <td style="text-align: right">
                    <button
                      v-if="s.active && !s.is_current"
                      type="button"
                      class="btn btn-secondary btn-sm"
                      :disabled="revokingSessionId === s.session_id"
                      @click="onRevokeSession(s.session_id)"
                    >
                      {{ revokingSessionId === s.session_id ? "Revoking…" : "Revoke" }}
                    </button>
                    <span v-else class="muted">—</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <div v-else-if="activeTab === 'connections'" class="settings-panel">
      <AccountConnections v-if="auth.authenticated && auth.user" :key="auth.user.user_id + ':' + organizationId" />
      <p v-else class="muted">Sign in to manage your saved keys.</p>
    </div>

    <!-- My Access Keys -->
    <div v-else-if="activeTab === 'keys'" class="settings-panel">
      <div v-if="!canIssuePersonalKeys" class="card" style="margin-bottom: 14px">
        <div class="row-actions" style="justify-content: space-between">
          <div class="row-actions">
            <KeyRound :size="15" />
            <span>Your current role (<strong>{{ auth.user?.role ?? "guest" }}</strong>) has read-only access and cannot issue new keys.</span>
          </div>
        </div>
      </div>
      <TokensView
        :organization-id="organizationId"
        :domains="domains"
        :projects="projects"
        scope="mine"
        :can-issue="canIssuePersonalKeys"
        embedded
        @notify="(l, m) => emit('notify', l, m)"
      />
    </div>

    <!-- Tab 3: Personal Preferences & Developer View -->
    <div v-else class="settings-panel">
      <div class="card settings-sheet">
        <LanguagePreferencesForm v-if="auth.user" :key="auth.user.user_id"
          @saved="value => emit('languageSaved', value)" @error="message => emit('notify', 'error', message)" />
        <div class="settings-sheet-section">
          <div class="settings-section-head">
            <div>
              <h3><SlidersHorizontal :size="15" class="settings-inline-icon" /> {{ t("Display & sharing") }}</h3>
              <p class="muted">{{ t("These preferences apply to this browser.") }}</p>
            </div>
          </div>

          <div class="pref-list">
            <div class="pref-row">
              <div class="pref-copy">
                <div class="pref-title">
                  <Code2 :size="14" class="settings-inline-icon" />
                  <span>{{ t("Technical details") }}</span>
                </div>
                <div class="pref-desc">
                  {{ t("Show internal IDs, audit details and developer tools.") }}
                </div>
              </div>
              <button
                type="button"
                class="btn btn-sm"
                :class="showTechDetails ? 'btn-primary' : 'btn-secondary'"
                data-testid="pref-tech-toggle-btn"
                @click="toggleTechDetails()"
              >
                {{ t(showTechDetails ? "On" : "Off") }}
              </button>
            </div>

            <div class="pref-row">
              <div class="pref-copy">
                <div class="pref-title">
                  <Eye :size="14" class="settings-inline-icon" />
                  <span>{{ t("Share with agents") }}</span>
                </div>
                <div class="pref-desc">
                  {{ t("Share a single page or let connected agents follow along.") }}
                </div>
              </div>
              <button
                type="button"
                class="btn btn-sm"
                :class="agentSyncActive ? 'btn-primary' : 'btn-secondary'"
                data-testid="pref-open-lens-btn"
                @click="emit('openAgentLens')"
              >
                {{ agentSyncActive ? "Sharing live · Manage" : t("Manage") }}
              </button>
            </div>

            <div class="pref-row">
              <div class="pref-copy">
                <div class="pref-title">{{ t("Follow Co-Pilot") }}</div>
                <div class="pref-desc">
                  {{ t("Open the protocols and records Co-Pilot mentions.") }}
                </div>
              </div>
              <button
                type="button"
                class="btn btn-sm"
                :class="followAgentStage ? 'btn-primary' : 'btn-secondary'"
                @click="emit('update:followAgentStage', !followAgentStage)"
              >
                {{ t(followAgentStage ? "Following" : "Paused") }}
              </button>
            </div>

            <div class="pref-row">
              <div class="pref-copy">
                <div class="pref-title">{{ t("Compact sidebar") }}</div>
                <div class="pref-desc">
                  {{ t("Show only icons to make more room for your work.") }}
                </div>
              </div>
              <button
                type="button"
                class="btn btn-sm"
                :class="sidebarCollapsed ? 'btn-primary' : 'btn-secondary'"
                @click="emit('update:sidebarCollapsed', !sidebarCollapsed)"
              >
                {{ t(sidebarCollapsed ? "Compact" : "Expanded") }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.settings-workbench {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.settings-header-identity {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
  overflow-wrap: anywhere;
  gap: 8px;
}
.settings-tab-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  overflow-x: auto;
}
.settings-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.settings-sheet {
  padding: 0;
  overflow: hidden;
}
.settings-sheet-section {
  padding: 18px 20px;
  border-bottom: 1px solid var(--border-subtle);
}
.settings-sheet-section:last-child {
  border-bottom: 0;
}
.settings-section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 14px;
}
.settings-section-head h3 {
  margin: 0 0 2px;
  font-size: 14.5px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.settings-section-head p {
  margin: 0;
  font-size: 13px;
}
.settings-inline-icon {
  color: var(--text-secondary);
  flex-shrink: 0;
}
.settings-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px 16px;
}
.settings-form-actions {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}
.pref-list {
  display: flex;
  flex-direction: column;
}
.pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 0;
  border-top: 1px solid var(--border-subtle);
}
.pref-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.pref-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13.5px;
  font-weight: 560;
  color: var(--text-primary);
}
.pref-desc {
  font-size: 12.5px;
  color: var(--text-muted);
}
</style>
