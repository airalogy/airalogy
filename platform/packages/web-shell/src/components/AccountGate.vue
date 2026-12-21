<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref } from "vue";
import { ArrowRight, Eye, EyeOff } from "@lucide/vue";
import {
  acceptInviteApi, fetchAuthMe, inspectExternalPassApi, loginApi, registerApi, resetPasswordApi,
  setActiveExternalPassId, setExpectedAccount, setExpectedOrganization, type AuthUser,
} from "../api.js";
import { extractAndScrubPassFromHash } from "../utils/inviteLink.js";
import { worldTime, worldLab, worldWindow, travel } from "../world.js";

// Do not initialize project state, plugin loaders or the editor while signed out.
const App = defineAsyncComponent({
  loader: () => import("../App.vue").then(module => module.default),
  onError(_error, _retry, fail) {
    if (screen.value === "workspace") {
      show("unavailable");
      error.value = "Your session is intact. Reload the page to fetch the latest workspace.";
    }
    fail();
  },
});
const WorldBar = defineAsyncComponent(() => import("./WorldBar.vue"));

type Screen = "checking" | "workspace" | "login" | "register" | "reset" | "accept" | "unavailable";
const screen = ref<Screen>("checking");
const user = ref<AuthUser | null>(null);
const workspace = ref(0);
const email = ref("");
const name = ref("");
const lab = ref("");
const password = ref("");
const reveal = ref(false);
const busy = ref(false);
const recovery = ref(false);
const error = ref("");
const message = ref("");
const invitation = ref<"join" | "pass" | null>(null);
// Keep link credentials out of the router, browser storage and rendered markup.
let code = "";
const title = computed(() => {
  switch (screen.value) {
    case "reset": return "Set a new password";
    case "register": return "Create your account";
    case "accept": return invitation.value === "join" ? "Join this lab" : "Open project invitation";
    case "unavailable": return "Unable to connect";
    default: return "Sign in to Airalogy";
  }
});

function show(next: Screen) {
  password.value = "";
  reveal.value = recovery.value = false;
  error.value = message.value = "";
  screen.value = next;
}

function enterWorkspace(org?: string, keepRoute = false) {
  code = "";
  invitation.value = null;
  setExpectedAccount(user.value?.user_id);
  setExpectedOrganization(org);
  if (!keepRoute) {
    setActiveExternalPassId(null);
    window.history.replaceState(null, "", "#projects");
  }
  workspace.value++;
  show("workspace");
  window.scrollTo(0, 0);
}

function signedOut() {
  code = "";
  invitation.value = null;
  user.value = null;
  setExpectedAccount();
  name.value = email.value = lab.value = "";
  setExpectedOrganization();
  setActiveExternalPassId(null);
  window.history.replaceState(null, "", "#signin");
  show("login");
}

function passEnded() {
  setActiveExternalPassId(null);
  setExpectedOrganization();
  code = "";
  invitation.value = null;
  show("unavailable");
  error.value = "This project pass is no longer available. Return to your account to continue.";
  window.history.replaceState(null, "", "#projects");
}

async function check() {
  show("checking");
  setExpectedAccount();
  setExpectedOrganization();
  try {
    user.value = (await fetchAuthMe()).user;
    if (worldWindow && worldWindow.dataset.viewer !== user.value?.user_id) return show("unavailable");
    setExpectedAccount(user.value?.user_id);
    if (!user.value) setActiveExternalPassId(null);
    if (code && !invitation.value) show("reset");
    else if (invitation.value && user.value) show("accept");
    else if (!user.value || location.hash === "#signin") show("login");
    else enterWorkspace(user.value.org_id, true);
  } catch {
    show("unavailable");
    error.value = "Check your connection and try again.";
  }
}

function readLink(event?: HashChangeEvent) {
  const [route, query] = location.hash.split("?");
  const pass = extractAndScrubPassFromHash();
  if (pass || route === "#join" || route === "#reset") {
    event?.stopImmediatePropagation();
    invitation.value = pass ? "pass" : route === "#join" ? "join" : null;
    code = pass || new URLSearchParams(query).get("code") || "";
    if (!pass) window.history.replaceState(null, "", "#signin");
    if (!code) {
      signedOut();
      error.value = "This link is incomplete. Request a new link.";
      return;
    }
  } else if (event && route !== "#signin") return;
  void check();
}

async function submit() {
  if (busy.value) return;
  error.value = message.value = "";
  busy.value = true;
  try {
    if (screen.value === "reset") {
      await resetPasswordApi(code, password.value);
      signedOut();
      message.value = "Password updated. Sign in with your new password.";
      return;
    }
    if (screen.value === "accept") {
      if (invitation.value === "join") {
        enterWorkspace((await acceptInviteApi(code)).org_id);
      } else {
        await inspectExternalPassApi(code);
        enterWorkspace(undefined, true);
      }
      return;
    }
    const registering = screen.value === "register";
    const result = registering ? await registerApi({
      email: email.value, password: password.value, display_name: name.value,
      ...(invitation.value === "join" ? { invite: code } : { lab_name: lab.value || undefined }),
    }) : await loginApi(email.value, password.value);
    setActiveExternalPassId(null);
    user.value = result.user;
    setExpectedAccount(result.user.user_id);
    if (invitation.value === "pass" || (!registering && invitation.value === "join")) show("accept");
    else enterWorkspace(result.user.org_id);
  } catch (err) {
    error.value = err instanceof Error ? err.message : "Please try again.";
    password.value = "";
  } finally {
    busy.value = false;
  }
}

async function checkOtherTabs() {
  if (screen.value !== "workspace" || document.hidden || worldWindow) return;
  try {
    const response = await fetch("/api/auth/me");
    if (!response.ok) return;
    const current = (await response.json() as { user: AuthUser | null }).user;
    if (screen.value !== "workspace") return;
    if (!current) signedOut();
    else if (current.user_id !== user.value?.user_id) {
      user.value = current;
      enterWorkspace(current.org_id);
    }
  } catch { /* An old tab must keep its original lab scope until reloaded. */ }
}

onMounted(() => {
  window.addEventListener("airalogy:signed-out", signedOut);
  window.addEventListener("airalogy:pass-ended", passEnded);
  window.addEventListener("hashchange", readLink, true);
  document.addEventListener("visibilitychange", checkOtherTabs);
  readLink();
});
onBeforeUnmount(() => {
  window.removeEventListener("airalogy:signed-out", signedOut);
  window.removeEventListener("airalogy:pass-ended", passEnded);
  window.removeEventListener("hashchange", readLink, true);
  document.removeEventListener("visibilitychange", checkOtherTabs);
});
</script>

<template>
  <template v-if="screen === 'workspace' && worldTime && !worldWindow">
    <div class="time-sky" aria-hidden="true" />
    <WorldBar :key="workspace" :time="worldTime" :lab="worldLab ?? undefined" :viewer="user?.user_id" />
  </template>
  <App v-else-if="screen === 'workspace'" :key="workspace" @workspace-changed="enterWorkspace" @switch-account="show('login')" />
  <main v-else-if="screen === 'checking' && worldTime" class="time-sky" role="status" aria-label="Checking your session…" />
  <main v-else class="account-page" data-private-account>
    <section class="account-panel" :class="{ registering: screen === 'register' }">
      <div class="brand-mark"><span class="brand-logo">A2</span>Airalogy</div>
      <p v-if="screen === 'checking'" role="status">Checking your session…</p>
      <template v-else-if="worldTime">
        <h1 class="editorial-title">Time Machine</h1>
        <p>{{user?"Check your session, lab and workspace time.":"Unable to open this historical workspace. Check the date, lab and sign-in."}}</p>
        <button class="btn btn-primary" @click="travel(undefined,undefined,undefined,'projects')">Return to now · 返回现在</button>
      </template>
      <template v-else>
        <h1 class="editorial-title">{{ title }}</h1>
        <p v-if="screen === 'accept'">
          {{ user?.email }} · {{ invitation === 'join' ? "Use this account to join the invited lab." : "Only the first recipient to accept can use this pass. The sender can preview it." }}
        </p>
        <p v-else-if="invitation">{{ invitation === "join" ? "Use the email address on your lab invitation." : screen === "register" ? "Create an account to review the invitation." : "Sign in to review your project invitation." }}</p>
        <p v-else-if="screen === 'register'">Start with a private lab or join by invitation.</p>
        <p v-else-if="screen === 'reset'">This will sign you out on all devices.</p>
        <p v-if="message" role="status">{{ message }}</p>
        <p v-if="error" role="alert">{{ error }}</p>
        <button v-if="screen === 'unavailable'" class="btn btn-primary" @click="check">Continue</button>
        <form v-else @submit.prevent="submit">
          <template v-if="screen !== 'accept'">
            <label v-if="screen === 'register'">Full name
              <input v-model.trim="name" class="input" name="name" autocomplete="name" required maxlength="100" />
            </label>
            <label v-if="screen !== 'reset'">Email
              <input v-model.trim="email" class="input" type="email" name="email" autocomplete="username" required />
            </label>
            <label v-if="screen === 'register' && !invitation">Lab name <span class="optional">(optional)</span>
              <input v-model.trim="lab" class="input" name="lab" autocomplete="organization" maxlength="100" />
            </label>
            <div>
              <div class="label-row">
                <label for="account-password">{{ screen === "reset" ? "New password" : "Password" }}</label>
                <button v-if="screen === 'login'" type="button" class="link" :aria-expanded="recovery" @click="recovery = !recovery">Forgot password?</button>
              </div>
              <div class="password">
                <input id="account-password" v-model="password" required class="input" name="password" :type="reveal ? 'text' : 'password'"
                  :minlength="screen === 'login' ? 1 : 15" maxlength="256" :autocomplete="screen === 'login' ? 'current-password' : 'new-password'" />
                <button type="button" class="reveal" :aria-label="reveal ? 'Hide password' : 'Show password'" @click="reveal = !reveal">
                  <EyeOff v-if="reveal" :size="16" /><Eye v-else :size="16" />
                </button>
              </div>
              <p v-if="recovery" class="hint">Ask your server administrator for a private reset link. Use it within 15 minutes.</p>
              <p v-if="screen !== 'login'" class="hint">Use at least 15 characters.</p>
            </div>
          </template>
          <button type="submit" class="btn btn-primary" :disabled="busy">
            {{ busy ? "Please wait…" : screen === "reset" ? "Update password" : screen === "accept" ? (invitation === "join" ? "Accept invitation" : "Open project") : screen === "register" ? "Create account" : "Sign in" }}
            <ArrowRight v-if="!busy" :size="16" />
          </button>
        </form>
        <footer v-if="screen !== 'unavailable'">
          <span v-if="screen === 'login'">New to Airalogy? <button class="link" :disabled="busy" @click="show('register')">Create account</button></span>
          <button v-else class="link" :disabled="busy" @click="screen === 'reset' ? signedOut() : show('login')">{{ screen === 'accept' ? "Use another account" : "Back to sign in" }}</button>
          <button v-if="!user && invitation" class="link" :disabled="busy" @click="signedOut">Continue without invitation</button>
          <button v-if="user && screen !== 'reset'" class="link" :disabled="busy" @click="enterWorkspace(user.org_id)">Return to my workspace</button>
        </footer>
      </template>
    </section>
  </main>
</template>

<style scoped>
.account-page { display: grid; min-height: 100dvh; place-items: center; padding: 24px 16px; }
.account-panel { width: min(100%, 400px); padding: clamp(22px, 5vw, 36px); background: var(--bg-surface); border: 1px solid var(--border-default); border-radius: var(--radius-lg); box-shadow: var(--shadow-md); }
.brand-mark { margin-bottom: 28px; }
h1 { margin: 0; font-size: 28px; line-height: 1.2; }
p, footer { color: var(--text-secondary); font-size: 13px; margin: 10px 0 0; overflow-wrap: anywhere; }
form, footer { display: grid; gap: 16px; margin-top: 24px; }
label { font-weight: 600; font-size: 13px; }
.optional, .hint { font-size: 12px; color: var(--text-muted); font-weight: 400; }
.input { display: block; width: 100%; margin-top: 6px; font-weight: 400; min-height: 40px; }
.label-row { display: flex; align-items: baseline; justify-content: space-between; }
.password { position: relative; }
.password input { padding-right: 42px; }
button { font: inherit; cursor: pointer; }
.reveal, .link { background: none; border: 0; padding: 0; color: var(--accent-teal); font-size: 13px; font-weight: 600; }
.reveal { position: absolute; inset: 0 0 0 auto; width: 40px; display: grid; place-items: center; color: var(--text-secondary); }
.link:hover { text-decoration: underline; }
.btn-primary { margin-top: 8px; min-height: 42px; width: 100%; font-weight: 600; }
footer { padding-top: 20px; border-top: 1px solid var(--border-subtle); text-align: center; }
[role="alert"] { color: var(--danger); }
@media (max-height: 780px) {
  .registering { padding-block: 24px; }
  .registering .brand-mark { margin-bottom: 18px; }
  .registering form, .registering footer { gap: 12px; margin-top: 16px; }
  .registering footer { padding-top: 14px; }
}
@media (max-width: 480px) {
  .input { font-size: 16px; }
}
</style>
