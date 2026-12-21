<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { onClickOutside, onKeyStroke } from "@vueuse/core";
import { useLanguage } from "../composables/useLanguage.js";
import { Languages, ArrowLeftRight, ChevronsUpDown, LogIn, LogOut, SlidersHorizontal, UserCircle2 } from "@lucide/vue";
import type { AuthState } from "../api.js";
import { captureClickOrigin, type PointOrigin } from "./motion/motionPresets.js";

const props = defineProps<{
  auth: AuthState;
  collapsed: boolean;
  active: boolean;
  showTechDetails: boolean;
}>();

const emit = defineEmits<{
  (e: "openPersonal"): void;
  (e: "openLanguage"): void;
  (e: "openAuth", origin: PointOrigin | null): void;
  (e: "signOut"): void;
}>();

const open = ref(false);
const triggerRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);
const menuStyle = ref<Record<string, string>>({});

const language = useLanguage();
const memberName = computed(() => language.value.display("member", props.auth.user?.member_name || props.auth.user?.display_name || ""));
const userInitials = computed(() => {
  const name = memberName.value.trim();
  if (!name) return "";
  const parts = name.split(" · ")[0]!.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase();
});

function computePosition() {
  const el = triggerRef.value;
  if (!el || typeof window === "undefined") return;
  const rect = el.getBoundingClientRect();
  const winW = window.innerWidth;
  const winH = window.innerHeight;
  const width = Math.min(244, winW - 16);

  if (props.collapsed) {
    const left = Math.min(rect.right + 8, winW - width - 8);
    const bottom = Math.max(8, winH - rect.bottom);
    menuStyle.value = { left: `${left}px`, bottom: `${bottom}px`, width: `${width}px` };
    return;
  }

  const left = Math.max(8, Math.min(rect.left, winW - width - 8));
  const bottom = Math.max(8, winH - rect.top + 6);
  menuStyle.value = { left: `${left}px`, bottom: `${bottom}px`, width: `${Math.max(rect.width, 224)}px` };
}

function attachListeners() {
  if (typeof window === "undefined") return;
  window.addEventListener("resize", computePosition);
  window.addEventListener("scroll", computePosition, true);
}

function detachListeners() {
  if (typeof window === "undefined") return;
  window.removeEventListener("resize", computePosition);
  window.removeEventListener("scroll", computePosition, true);
}

function closeMenu(restoreFocus = false) {
  if (!open.value) return;
  try {
    (menuRef.value as HTMLElement & { hidePopover?: () => void })?.hidePopover?.();
  } catch {
    // ignore if browser lacks popover API or already hidden
  }
  open.value = false;
  detachListeners();
  if (restoreFocus) triggerRef.value?.focus();
}

async function openMenu() {
  open.value = true;
  computePosition();
  attachListeners();
  await nextTick();
  try {
    (menuRef.value as HTMLElement & { showPopover?: () => void })?.showPopover?.();
  } catch {
    // fallback to fixed positioning
  }
  computePosition();
}

function toggleMenu() {
  if (open.value) closeMenu(false);
  else void openMenu();
}

function onOpenPersonal() {
  closeMenu(false);
  emit("openPersonal");
}

function onOpenAuth(ev: MouseEvent) {
  const origin = captureClickOrigin(ev);
  closeMenu(false);
  emit("openAuth", origin);
}

function onSignOut() {
  closeMenu(false);
  emit("signOut");
}

onClickOutside(menuRef, (ev) => {
  if (triggerRef.value && ev.target instanceof Node && triggerRef.value.contains(ev.target)) return;
  closeMenu(false);
});

onKeyStroke("Escape", () => {
  if (open.value) closeMenu(true);
});

onBeforeUnmount(() => {
  detachListeners();
});
</script>

<template>
  <div class="sidebar-account-wrap">
    <button
      ref="triggerRef"
      type="button"
      class="sidebar-account-btn"
      :class="{ 'is-open': open, 'is-active': active }"
      aria-haspopup="menu"
      :aria-expanded="open"
      :title="auth.authenticated && auth.user ? `${memberName} (${auth.user.email})` : 'Account & Personal Settings'"
      data-testid="sidebar-auth-btn"
      @click="toggleMenu"
    >
      <span
        class="sidebar-account-avatar"
        :class="{ 'is-authenticated': auth.authenticated && auth.user }"
      >
        <template v-if="auth.authenticated && auth.user && userInitials">
          {{ userInitials }}
        </template>
        <UserCircle2 v-else :size="15" />
      </span>
      <span v-if="!collapsed" class="sidebar-account-copy">
        <span class="sidebar-account-name">
          {{ auth.authenticated && auth.user ? memberName : "Guest Researcher" }}
        </span>
        <span class="sidebar-account-sub">
          <template v-if="auth.authenticated && auth.user">
            {{ showTechDetails ? `${auth.user.role} · ${auth.user.email}` : auth.user.email }}
          </template>
          <template v-else>Sign in or preferences</template>
        </span>
      </span>
      <ChevronsUpDown v-if="!collapsed" :size="13" class="sidebar-account-chevron" />
    </button>

    <div
      v-if="open"
      ref="menuRef"
      popover="manual"
      class="account-popover-menu"
      :style="menuStyle"
      role="menu"
      aria-label="Account menu"
      data-testid="sidebar-account-menu"
    >
      <div class="account-popover-head">
        <div class="account-popover-head-row">
          <strong class="account-popover-name">
            {{ auth.authenticated && auth.user ? memberName : "Guest Researcher" }}
          </strong>
          <span
            v-if="auth.authenticated && auth.user"
            class="account-popover-role"
          >
            {{ auth.user.role }}
          </span>
        </div>
        <div class="account-popover-email">
          {{ auth.authenticated && auth.user ? auth.user.email : "Local workspace · Not signed in" }}
        </div>
      </div>

      <div class="account-popover-divider" role="separator" />

      <button
        type="button"
        class="account-popover-item"
        role="menuitem"
        data-testid="account-menu-personal-btn"
        @click="onOpenPersonal"
      >
        <SlidersHorizontal :size="14" class="account-popover-icon" />
        <span>{{ language.t("Personal Settings") }}</span>
      </button>
      <button v-if="auth.user" type="button" class="account-popover-item" role="menuitem"
        data-testid="account-menu-language-btn" @click="closeMenu(false); emit('openLanguage')">
        <Languages :size="14" class="account-popover-icon" />
        <span>{{ language.t("Language & reading") }}</span>
      </button>

      <button
        type="button"
        class="account-popover-item"
        role="menuitem"
        data-testid="account-menu-auth-btn"
        @click="onOpenAuth"
      >
        <ArrowLeftRight v-if="auth.authenticated" :size="14" class="account-popover-icon" />
        <LogIn v-else :size="14" class="account-popover-icon" />
        <span>{{ language.t(auth.authenticated ? "Switch Account" : "Sign In") }}</span>
      </button>

      <template v-if="auth.authenticated">
        <div class="account-popover-divider" role="separator" />
        <button
          type="button"
          class="account-popover-item is-danger"
          role="menuitem"
          data-testid="account-menu-signout-btn"
          @click="onSignOut"
        >
          <LogOut :size="14" class="account-popover-icon" />
          <span>{{ language.t("Sign Out") }}</span>
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.sidebar-account-chevron {
  color: var(--text-muted);
  flex-shrink: 0;
  opacity: 0.72;
}
.sidebar-account-btn.is-open,
.sidebar-account-btn.is-active {
  background: var(--bg-sidebar-hover);
  color: var(--text-primary);
}
.account-popover-menu {
  position: fixed;
  inset: auto;
  margin: 0;
  z-index: 120;
  padding: 4px;
  background: var(--bg-surface);
  border: 1px solid rgba(24, 24, 27, 0.14);
  border-radius: var(--radius-popover);
  box-shadow: var(--shadow-md);
  color: var(--text-primary);
}
.account-popover-head {
  padding: 8px 9px 7px;
}
.account-popover-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.account-popover-name {
  font-size: 13px;
  font-weight: 620;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.account-popover-role {
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--paper-anodized);
  color: var(--text-secondary);
  flex-shrink: 0;
}
.account-popover-email {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.account-popover-divider {
  height: 1px;
  margin: 4px;
  background: var(--border-subtle);
}
.account-popover-item {
  width: 100%;
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 9px;
  border-radius: 7px;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.account-popover-item:hover {
  background: var(--paper-anodized);
}
.account-popover-icon {
  color: var(--text-secondary);
  flex-shrink: 0;
}
.account-popover-item.is-danger:hover {
  background: var(--danger-soft);
  color: var(--danger);
}
.account-popover-item.is-danger:hover .account-popover-icon {
  color: var(--danger);
}
</style>
