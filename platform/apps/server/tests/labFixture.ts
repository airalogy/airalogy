import { randomUUID } from "node:crypto";
import type { ServerAppHandle } from "../src/index.js";

// Test-only members of the original lab. Never seed credentials at server startup.
export const adminPassword = randomUUID();
export const viewerPassword = randomUUID();

export async function seedLab(handle: ServerAppHandle, viewer = false) {
  const auth = handle.runtime.auth;
  await auth.createUserByAdmin({ email: "admin@demo.lab", displayName: "Lab Admin", password: adminPassword, role: "admin" });
  if (viewer) await auth.createUserByAdmin({
    email: "viewer@demo.lab", displayName: "Lab Viewer", password: viewerPassword, role: "viewer",
  });
}

export async function fixtureInvite(handle: ServerAppHandle, email: string, role: string) {
  const result = await handle.runtime.auth.issueLink({
    purpose: "join", email, role, actor: "admin@demo.lab", orgId: handle.runtime.config.defaultOrgId,
  });
  return result.code;
}
