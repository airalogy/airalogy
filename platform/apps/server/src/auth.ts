/**
 * Scrypt password hashing (wire-compatible with Airalogy 2.0 DB hashes),
 * HTTP-only session lifecycle, and RBAC helpers.
 */

import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { newUlidId, OperationError, utcNowIso } from "@airalogy/plugin-sdk";
import type { Database, SqlExecutor } from "./db.js";

export const VALID_ROLES = new Set(["admin", "researcher", "viewer"]);

const workFactor = { N: 16384, r: 8, p: 5 };

function checkPassword(password: string) {
  if (password.trim().length < 15 || password.length > 256) {
    throw new OperationError("weak_password", "Use 15 to 256 characters for your password.", { statusCode: 422 });
  }
}

function normalizeEmail(email: string) {
  const value = email.trim().toLowerCase();
  if (value.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw new OperationError("invalid_email", "Enter a valid email address.", { statusCode: 422 });
  }
  return value;
}

function encodePassword(salt: Buffer, key: Buffer) {
  const { N, r, p } = workFactor;
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export function hashPassword(password: string): string {
  checkPassword(password);
  const salt = randomBytes(16);
  return encodePassword(salt, scryptSync(password, salt, 32, workFactor));
}

function parseHash(stored: string) {
  const [scheme, n, r, p, salt, digest, extra] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !digest || extra !== undefined) return null;
  const key = Buffer.from(digest, "base64");
  if (key.length !== 32) return null;
  return { key, salt: Buffer.from(salt, "base64"), options: { N: Number(n), r: Number(r), p: Number(p) } };
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const hash = parseHash(storedHash);
  if (!hash) return false;
  try {
    return timingSafeEqual(scryptSync(password, hash.salt, 32, hash.options), hash.key);
  } catch {
    return false;
  }
}

// Use the async crypto worker for HTTP requests. Old scrypt hashes carry their own work factor.
function derive(password: string, salt: Buffer, options = workFactor): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, options, (err, key) => err ? reject(err) : resolve(key));
  });
}

async function newPasswordHash(password: string) {
  checkPassword(password);
  const salt = randomBytes(16);
  return encodePassword(salt, await derive(password, salt));
}

async function matches(password: string, storedHash?: string) {
  const hash = parseHash(storedHash ?? "");
  const actual = await derive(password.slice(0, 256), hash?.salt ?? randomBytes(16), hash?.options);
  return Boolean(hash && password.length <= 256 && timingSafeEqual(actual, hash.key));
}

export function hashSessionToken(rawToken: string): string {
  return `sha256:${createHash("sha256").update(rawToken, "utf8").digest("hex")}`;
}

export interface AuthenticatedUser {
  readonly user_id: string;
  readonly org_id: string;
  readonly email: string;
  readonly display_name: string;
  /** Lab-specific name, independent of the shared account profile. */
  readonly member_name?: string | null;
  readonly role: string;
}

type AccountRow = AuthenticatedUser & Record<string, unknown> & { password_hash: string };

export interface OrganizationMembership {
  id: string;
  slug: string;
  name: string;
  role: string;
}

export const ACTIVE_ROLE_BY_EMAIL = `SELECT m.role FROM core_org_memberships m
  JOIN core_users u ON u.user_id = m.user_id
  WHERE m.org_id = :org_id AND u.email = :email AND m.disabled_at IS NULL`;

export class AuthService {
  private readonly db: Database;
  private readonly defaultOrgId: string;
  private readonly sessionTtlDays: number;

  constructor(db: Database, options: { defaultOrgId: string; sessionTtlDays?: number }, private readonly sharedThrottle = false) {
    this.db = db;
    this.defaultOrgId = options.defaultOrgId;
    this.sessionTtlDays = options.sessionTtlDays ?? 14;
  }

  // Embedded deployments can throttle locally. Replicas must share the same buckets.
  private readonly attempts = new Map<string, { count: number; until: number }>();

  async limitAttempts(key: string, maximum = 8) {
    const now = Date.now();
    if (this.sharedThrottle) {
      // Use the database clock for every replica. Persist only a digest of
      // the account/peer key and bound the number of outstanding buckets.
      const bucket = createHash("sha256").update(key).digest("hex");
      const allowed = await this.db.transaction(async tx => {
        await tx.queryOne("SELECT pg_advisory_xact_lock(18992021,2)");
        await tx.execute("DELETE FROM core_auth_limits WHERE expires_at <= CURRENT_TIMESTAMP");
        return tx.queryOne(
          `INSERT INTO core_auth_limits(bucket,hits,expires_at)
           SELECT :bucket,1,CURRENT_TIMESTAMP + INTERVAL '5 minutes'
             WHERE EXISTS(SELECT 1 FROM core_auth_limits WHERE bucket=:bucket)
                OR (SELECT COUNT(*) FROM core_auth_limits)<4096
           ON CONFLICT(bucket) DO UPDATE SET hits=core_auth_limits.hits+1
           WHERE core_auth_limits.hits < :maximum RETURNING hits`, { bucket, maximum });
      });
      if (!allowed) throw new OperationError("too_many_attempts", "Too many attempts. Try again in a few minutes.", { statusCode: 429 });
      return;
    }
    const previous = this.attempts.get(key);
    if (previous && previous.until > now) {
      if (previous.count >= maximum) {
        throw new OperationError("too_many_attempts", "Too many attempts. Try again in a few minutes.", { statusCode: 429 });
      }
      previous.count++;
      return;
    }
    if (this.attempts.size >= 4096) {
      for (const [id, entry] of this.attempts) if (entry.until <= now) this.attempts.delete(id);
      if (this.attempts.size >= 4096) {
        throw new OperationError("too_many_attempts", "Try again in a few minutes.", { statusCode: 429 });
      }
    }
    this.attempts.set(key, { count: 1, until: now + 5 * 60_000 });
  }

  private async isPassword(userId: string, candidate: string) {
    const row = await this.db.queryOne<{ password_hash: string }>(
      "SELECT password_hash FROM core_users WHERE user_id = :id AND disabled_at IS NULL", { id: userId },
    );
    if (!row) throw new OperationError("account_required", "Sign in again.", { statusCode: 403 });
    return matches(candidate, row.password_hash);
  }

  async confirmPassword(userId: string, candidate: string) {
    await this.limitAttempts("reveal:" + userId);
    if (!await this.isPassword(userId, candidate)) {
      throw new OperationError("password_mismatch", "Check your current password and try again.", { statusCode: 403 });
    }
  }

  async rejectLoginPassword(userId: string, candidate: string) {
    if (candidate.length > 256) return;
    await this.limitAttempts("service-key:" + userId, 15);
    if (await this.isPassword(userId, candidate)) {
      throw new OperationError("invalid_service_key", "Use a service key, never your sign-in password.", { statusCode: 422 });
    }
  }

  // The original account columns are only the home lab and the legacy migration source.
  // Never overwrite an existing membership (including disabled ones) at startup.
  async migrateMemberships(): Promise<void> {
    await this.db.execute(
      `INSERT INTO core_org_memberships (org_id, user_id, role, created_at, disabled_at)
       SELECT org_id, user_id, role, created_at, disabled_at FROM core_users WHERE 1 = 1
       ON CONFLICT (org_id, user_id) DO NOTHING`,
    );
  }

  // Generated locally by a server operator or by a signed-in lab admin. Only the digest persists.
  async issueLink(options:
    | { purpose: "reset"; email: string }
    | { purpose: "join"; email: string; orgId: string; role: string; actor: string }
  ) {
    const email = normalizeEmail(options.email);
    const join = options.purpose === "join";
    if (join && !VALID_ROLES.has(options.role)) {
      throw new OperationError("invalid_role", "Choose a valid lab role.", { statusCode: 422 });
    }
    const code = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + (join ? 48 * 60 : 15) * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    await this.db.transaction(async tx => {
      if (join) {
        const member = await tx.queryOne(
          `SELECT m.user_id FROM core_org_memberships m JOIN core_users u ON u.user_id = m.user_id
           WHERE m.org_id = :org AND u.email = :email`, { email, org: options.orgId });
        if (member) throw new OperationError("already_member", "This person is already in the member list.", { statusCode: 409 });
        await tx.execute("DELETE FROM core_account_links WHERE email = :email AND purpose = 'join' AND org_id = :org",
          { email, org: options.orgId });
      } else {
        if (!await tx.queryOne("SELECT user_id FROM core_users WHERE email = :email", { email })) {
          throw new OperationError("unknown_account", "Account not found.", { statusCode: 404 });
        }
        await tx.execute("DELETE FROM core_account_links WHERE email = :email AND purpose = 'reset'", { email });
      }
      await tx.execute(
        `INSERT INTO core_account_links (digest, purpose, email, org_id, role, created_by, expires_at)
         VALUES (:digest, :purpose, :email, :org, :role, :actor, :expires)`, {
          digest: hashSessionToken(code), purpose: options.purpose, email, org: join ? options.orgId : null,
          role: join ? options.role : null, actor: join ? options.actor : "server", expires: expiresAt,
        });
    });
    return { code, expires_at: expiresAt };
  }

  private async consumeLink(tx: SqlExecutor, purpose: "join" | "reset", code: string, email?: string) {
    const digest = hashSessionToken(code);
    const link = await tx.queryOne<{ email: string; org_id: string | null; role: string | null; created_by: string }>(
      "SELECT email, org_id, role, created_by FROM core_account_links WHERE digest = :digest AND purpose = :purpose AND expires_at > :now",
      { digest, purpose, now: utcNowIso() });
    const invalid = () => new OperationError("invalid_link", "Link expired, already used or for a different account.", { statusCode: 403 });
    if (!link || (email && link.email !== email)) throw invalid();
    if (purpose === "join") {
      if (!link.org_id || !link.role || !VALID_ROLES.has(link.role)) throw invalid();
      const issuer = await tx.queryOne(ACTIVE_ROLE_BY_EMAIL, { org_id: link.org_id, email: link.created_by });
      if (issuer?.role !== "admin") throw invalid();
    }
    if (await tx.execute("DELETE FROM core_account_links WHERE digest = :digest", { digest }) !== 1) throw invalid();
    return link;
  }

  async acceptInvite(rawToken: string, user: AuthenticatedUser, code: string) {
    return this.db.transaction(async tx => {
      const invite = await this.consumeLink(tx, "join", code, user.email);
      const org = invite.org_id!;
      await tx.execute(
        `INSERT INTO core_org_memberships (org_id, user_id, role, created_at) VALUES (:org, :uid, :role, :now)
         ON CONFLICT (org_id, user_id) DO NOTHING`, { org, uid: user.user_id, role: invite.role, now: utcNowIso() });
      await this.switchOrganization(rawToken, user, org, tx);
      return org;
    });
  }

  async resetPassword(code: string, password: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw new OperationError("invalid_link", "Invalid reset link.", { statusCode: 403 });
    const hash = await newPasswordHash(password);
    await this.db.transaction(async tx => {
      const { email } = await this.consumeLink(tx, "reset", code);
      await tx.execute("UPDATE core_users SET password_hash = :hash WHERE email = :email", { hash, email });
      await tx.execute(
        `UPDATE core_sessions SET revoked_at = :now WHERE user_id IN (SELECT user_id FROM core_users WHERE email = :email)
         AND revoked_at IS NULL`, { email, now: utcNowIso() });
      await tx.execute("DELETE FROM core_account_links WHERE email = :email AND purpose = 'reset'", { email });
    });
  }

  async register(params: {
    email: string; displayName: string; password: string; labName?: string; invite?: string;
  }): Promise<{ user: AuthenticatedUser; token: string }> {
    const email = normalizeEmail(params.email);
    await this.limitAttempts("register:" + email);
    const displayName = params.displayName.trim() || email.split("@")[0]!;
    const labName = params.labName?.trim() || `${displayName}’s Lab`;
    if (labName.length > 180 || displayName.length > 160) {
      throw new OperationError("invalid_name", "Shorten the account or lab name.", { statusCode: 422 });
    }
    const passwordHash = await newPasswordHash(params.password);
    const now = utcNowIso();
    return this.db.transaction(async tx => {
      const existing = await tx.queryOne("SELECT user_id FROM core_users WHERE email = :email", { email });
      if (existing || ["admin@demo.lab", "viewer@demo.lab"].includes(email)) {
        throw new OperationError("registration_unavailable", "Couldn't create this account. Try signing in or recovering access.", { statusCode: 409 });
      }
      const invite = params.invite ? await this.consumeLink(tx, "join", params.invite, email) : null;
      const orgId = invite?.org_id ?? newUlidId("org");
      const role = invite?.role ?? "admin";
      if (!invite) {
        await tx.execute("INSERT INTO core_organizations (id, slug, name, created_at) VALUES (:id, :slug, :name, :now)",
          { id: orgId, slug: "lab-" + orgId.slice(-16), name: labName, now });
      }
      const user = { user_id: newUlidId("usr"), org_id: orgId, display_name: displayName, email, role };
      await tx.execute(
        `INSERT INTO core_users (user_id, org_id, email, display_name, role, password_hash, created_at)
         VALUES (:user_id, :org_id, :email, :display_name, :role, :hash, :now)`,
        { ...user, hash: passwordHash, now },
      );
      await tx.execute(
        "INSERT INTO core_org_memberships (org_id, user_id, role, created_at) VALUES (:org, :uid, :role, :now)",
        { org: orgId, uid: user.user_id, role, now },
      );
      return { user, token: await this.createSession(user, tx) };
    });
  }

  async login(params: {
    email: string;
    password: string;
  }): Promise<{ user: AuthenticatedUser; token: string }> {
    const normEmail = params.email.trim().toLowerCase().slice(0, 201);
    const bucket = "login:" + normEmail;
    await this.limitAttempts(bucket);
    const row = await this.db.queryOne<AccountRow>(
      `SELECT u.user_id, u.email, u.display_name, u.password_hash, m.member_name, m.org_id, m.role
       FROM core_users u JOIN core_org_memberships m ON u.user_id = m.user_id
       WHERE u.email = :email AND m.disabled_at IS NULL
       ORDER BY CASE WHEN m.org_id = u.org_id THEN 0 ELSE 1 END, m.created_at, m.org_id LIMIT 1`,
      { email: normEmail },
    );

    const valid = await matches(params.password, row?.password_hash);
    // Retire the two publicly documented starter passwords on upgraded installations.
    const legacySeed = row && ["usr_01jfk7000000000000000admin", "usr_01jfk700000000000000viewer"].includes(row.user_id);
    if (!row || !valid || (legacySeed && params.password.length < 15)) {
      throw new OperationError("invalid_credentials", "Invalid email or password.", {
        statusCode: 401,
      });
    }

    const user: AuthenticatedUser = {
      user_id: row.user_id,
      org_id: row.org_id,
      email: row.email,
      display_name: row.display_name,
      member_name: row.member_name,
      role: row.role,
    };
    const token = await this.db.transaction(async tx => {
      const current = await tx.queryOne(
        "SELECT user_id FROM core_users WHERE user_id = :uid AND password_hash = :hash" +
          (tx.dialect === "postgresql" ? " FOR UPDATE" : ""),
        { uid: user.user_id, hash: row.password_hash },
      );
      if (!current) throw new OperationError("invalid_credentials", "Sign in again.", { statusCode: 401 });
      return this.createSession(user, tx);
    });
    if (this.sharedThrottle) {
      await this.db.execute("DELETE FROM core_auth_limits WHERE bucket=:key",
        { key: createHash("sha256").update(bucket).digest("hex") });
    } else this.attempts.delete(bucket);
    return { user, token };
  }

  private async createSession(user: AuthenticatedUser, tx: SqlExecutor): Promise<string> {
    const rawToken = `aira2_ses_${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(Date.now() + this.sessionTtlDays * 86_400_000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    await tx.execute(
      `INSERT INTO core_sessions (session_id, user_id, org_id, token_sha256, created_at, expires_at)
       VALUES (:session_id, :user_id, :org_id, :token_sha256, :created_at, :expires_at)`,
      {
        session_id: newUlidId("ses"),
        user_id: user.user_id,
        org_id: user.org_id,
        token_sha256: hashSessionToken(rawToken),
        created_at: utcNowIso(),
        expires_at: expiresAt,
      },
    );
    return rawToken;
  }

  async resolveSession(rawToken: string | null | undefined): Promise<AuthenticatedUser | null> {
    if (!rawToken) return null;
    return this.db.queryOne<AuthenticatedUser & Record<string, unknown>>(
      `SELECT u.user_id, u.email, u.display_name, m.member_name, m.org_id, m.role
       FROM core_sessions s JOIN core_users u ON u.user_id = s.user_id
       JOIN core_org_memberships m ON m.user_id = s.user_id AND m.org_id = s.org_id
       WHERE s.token_sha256 = :h AND s.revoked_at IS NULL AND s.expires_at > :now
         AND m.disabled_at IS NULL`,
      { h: hashSessionToken(rawToken), now: utcNowIso() },
    );
  }

  async listOrganizations(userId: string): Promise<OrganizationMembership[]> {
    return this.db.queryAll<OrganizationMembership & Record<string, unknown>>(
      `SELECT o.id, o.name, o.slug, m.role
       FROM core_org_memberships m JOIN core_organizations o ON m.org_id = o.id
       WHERE m.user_id = :uid AND m.disabled_at IS NULL ORDER BY o.name, o.id`,
      { uid: userId },
    );
  }

  /** A read-only directory. Each lab supplies its own role, never the current session's role. */
  async labDirectory(user: AuthenticatedUser) {
    // Apply the same open / principal visibility rule as resolveUserGrant before counting.
    // The LEFT JOIN keeps labs with no visible projects, without revealing hidden totals.
    const rows = await this.db.queryAll<{
      id: string; name: string; slug: string; role: string; member_name: string | null;
      member_count: number; project_id: string | null; project_name: string | null;
      project_slug: string | null; protocol_count: number; record_count: number;
    }>(
      `SELECT o.id, o.name, o.slug, m.role, m.member_name,
              (SELECT COUNT(*) FROM core_org_memberships a
               WHERE a.org_id = o.id AND a.disabled_at IS NULL) AS member_count,
              p.id AS project_id, p.name AS project_name, p.slug AS project_slug,
              (SELECT COUNT(DISTINCT v.protocol_id) FROM core_protocol_versions v
               LEFT JOIN core_reference_datasets d USING (org_id, project_id, protocol_id)
               WHERE v.org_id = o.id AND v.project_id = p.id AND d.protocol_id IS NULL) AS protocol_count,
              (SELECT COUNT(DISTINCT r.record_id) FROM core_record_revisions r
               WHERE r.org_id = o.id AND r.project_id = p.id) AS record_count
       FROM core_org_memberships m
       JOIN core_organizations o ON o.id = m.org_id
       LEFT JOIN core_projects p ON p.org_id = o.id AND (
         m.role = 'admin' OR p.visibility = 'open' OR EXISTS (
           SELECT 1 FROM core_project_principals pp
           WHERE pp.org_id = o.id AND pp.project_id = p.id
             AND (pp.principal_id = m.user_id OR pp.principal_id = :email)
         )
       )
       WHERE m.user_id = :uid AND m.disabled_at IS NULL
       ORDER BY o.name, o.id, p.created_at DESC, p.id`,
      { uid: user.user_id, email: user.email },
    );
    const labs = new Map<string, OrganizationMembership & {
      member_name: string | null; member_count: number;
      projects: { project_id: string; name: string; slug: string; protocol_count: number; record_count: number }[];
    }>();
    for (const row of rows) {
      let lab = labs.get(row.id);
      if (!lab) {
        lab = {
          id: row.id, name: row.name, slug: row.slug, role: row.role,
          member_name: row.member_name, member_count: Number(row.member_count), projects: [],
        };
        labs.set(row.id, lab);
      }
      if (row.project_id && row.project_name !== null && row.project_slug !== null) {
        lab.projects.push({
          project_id: row.project_id, name: row.project_name, slug: row.project_slug,
          protocol_count: Number(row.protocol_count), record_count: Number(row.record_count),
        });
      }
    }
    return [...labs.values()];
  }

  async switchOrganization(
    rawToken: string, actor: AuthenticatedUser, orgId: string, tx: SqlExecutor = this.db,
  ): Promise<void> {
    const changed = await tx.execute(
      `UPDATE core_sessions SET org_id = :target
       WHERE token_sha256 = :token AND user_id = :uid AND org_id = :current
         AND revoked_at IS NULL AND expires_at > :now
         AND EXISTS (SELECT 1 FROM core_org_memberships
                     WHERE user_id = :uid AND org_id = :target AND disabled_at IS NULL)`,
      {
        target: orgId, token: hashSessionToken(rawToken), uid: actor.user_id,
        current: actor.org_id, now: utcNowIso(),
      },
    );
    if (changed !== 1) {
      throw new OperationError("organization_unavailable", "You no longer have access to this lab. Refresh to see available labs.", { statusCode: 403 });
    }
  }

  async createOrganization(rawToken: string, actor: AuthenticatedUser, name: string): Promise<OrganizationMembership> {
    name = name.trim();
    if (!name || name.length > 180) {
      throw new OperationError("invalid_org_name", "Organization name must be between 1 and 180 characters.", { statusCode: 422 });
    }
    const id = newUlidId("org");
    const prefix = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-|-$/g, "");
    const slug = (prefix || "lab") + "-" + id.slice(-10);
    const now = utcNowIso();
    await this.db.transaction(async (tx) => {
      await tx.execute(
        "INSERT INTO core_organizations (id, slug, name, created_at) VALUES (:id, :slug, :name, :now)",
        { id, slug, name, now },
      );
      await tx.execute(
        "INSERT INTO core_org_memberships (org_id, user_id, role, created_at) VALUES (:id, :uid, 'admin', :now)",
        { id, uid: actor.user_id, now },
      );
      await this.switchOrganization(rawToken, actor, id, tx);
    });
    return { id, name, slug, role: "admin" };
  }

  async revokeSession(rawToken: string | null | undefined): Promise<void> {
    if (!rawToken) return;
    await this.db.execute(
      "UPDATE core_sessions SET revoked_at = :now WHERE token_sha256 = :h AND revoked_at IS NULL",
      { now: utcNowIso(), h: hashSessionToken(rawToken) },
    );
  }

  async createUserByAdmin(params: {
    email: string;
    displayName: string;
    password: string;
    role?: string;
    orgId?: string;
  }): Promise<AuthenticatedUser> {
    const normEmail = normalizeEmail(params.email);
    const role = params.role ?? "researcher";
    if (!VALID_ROLES.has(role)) {
      throw new OperationError(
        "invalid_role",
        `Role must be one of ${JSON.stringify([...VALID_ROLES].sort())}.`,
        { statusCode: 422 },
      );
    }

    const pwHash = await newPasswordHash(params.password);
    const userId = newUlidId("usr");
    const existing = await this.db.queryOne<{ user_id: string }>(
      "SELECT user_id FROM core_users WHERE email = :email",
      { email: normEmail },
    );
    if (existing) {
      throw new OperationError(
        "email_already_registered",
        `Email '${normEmail}' is already registered.`,
        { statusCode: 409 },
      );
    }

    const orgId = params.orgId ?? this.defaultOrgId;
    const displayName = params.displayName.trim() || normEmail.split("@")[0]!;
    const createdAt = utcNowIso();
    await this.db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO core_users (user_id, org_id, email, display_name, role, password_hash, created_at)
         VALUES (:user_id, :org_id, :email, :display_name, :role, :password_hash, :created_at)`,
        {
          user_id: userId, org_id: orgId, email: normEmail, display_name: displayName,
          role, password_hash: pwHash, created_at: createdAt,
        },
      );
      await tx.execute(
        "INSERT INTO core_org_memberships (org_id, user_id, role, created_at) VALUES (:org, :uid, :role, :now)",
        { org: orgId, uid: userId, role, now: createdAt },
      );
    });

    return {
      user_id: userId,
      org_id: orgId,
      email: normEmail,
      display_name: displayName,
      role,
    };
  }

  async updateUserByAdmin(
    userId: string,
    patch: { role?: string; disabled?: boolean; displayName?: string },
    actorUserId: string | null,
    orgId: string,
  ): Promise<Record<string, unknown>> {
    const target = await this.db.queryOne<{
      user_id: string;
      org_id: string;
      email: string;
      display_name: string;
      role: string;
      created_at: string;
      disabled_at: string | null;
    }>(
      `SELECT u.user_id, u.email, COALESCE(m.member_name, u.display_name) AS display_name,
              m.org_id, m.role, m.created_at, m.disabled_at
       FROM core_users u JOIN core_org_memberships m ON u.user_id = m.user_id
       WHERE u.user_id = :uid AND m.org_id = :org`,
      { uid: userId, org: orgId },
    );
    if (!target) {
      throw new OperationError("user_not_found", `User '${userId}' not found.`, { statusCode: 404 });
    }

    const nextRole = patch.role !== undefined ? patch.role : target.role;
    if (!VALID_ROLES.has(nextRole)) {
      throw new OperationError(
        "invalid_role",
        `Role must be one of ${JSON.stringify([...VALID_ROLES].sort())}.`,
        { statusCode: 422 },
      );
    }

    const nextDisabledAt =
      patch.disabled === undefined
        ? target.disabled_at
        : patch.disabled
          ? target.disabled_at ?? utcNowIso()
          : null;

    if (actorUserId && actorUserId === target.user_id) {
      if (nextDisabledAt !== null) {
        throw new OperationError("cannot_disable_self", "You cannot disable your own account.", {
          statusCode: 422,
        });
      }
      if (target.role === "admin" && nextRole !== "admin") {
        throw new OperationError("cannot_demote_self", "You cannot remove your own admin role.", {
          statusCode: 422,
        });
      }
    }

    // Prevent leaving the organization with zero active admins
    if (target.role === "admin" && target.disabled_at === null && (nextRole !== "admin" || nextDisabledAt !== null)) {
      const cntRow = await this.db.queryOne<{ cnt: number | string }>(
        "SELECT COUNT(*) AS cnt FROM core_org_memberships WHERE org_id = :org_id AND role = 'admin' AND disabled_at IS NULL",
        { org_id: target.org_id },
      );
      if (Number(cntRow?.cnt ?? 0) <= 1) {
        throw new OperationError(
          "last_admin_protected",
          "Cannot demote or disable the last active organization admin.",
          { statusCode: 422 },
        );
      }
    }

    // A lab admin must never rename an account shared with another lab.
    const nextDisplayName = patch.displayName?.trim() || target.display_name;
    await this.db.transaction(async (tx) => {
      if (nextDisplayName !== target.display_name) {
        const changed = await tx.execute(
          `UPDATE core_users SET display_name = :name WHERE user_id = :uid AND org_id = :org
           AND NOT EXISTS (SELECT 1 FROM core_org_memberships WHERE user_id = :uid AND org_id <> :org)`,
          { uid: userId, org: orgId, name: nextDisplayName },
        );
        if (!changed) {
          throw new OperationError("shared_profile", "Only the account owner can rename a shared profile.", { statusCode: 403 });
        }
      }
      await tx.execute(
        `UPDATE core_org_memberships SET role = :role, disabled_at = :disabled
         WHERE user_id = :uid AND org_id = :org`,
        { uid: userId, org: orgId, role: nextRole, disabled: nextDisabledAt },
      );
      if (nextDisabledAt !== null) {
        await tx.execute(
          "UPDATE core_sessions SET revoked_at = :now WHERE user_id = :uid AND org_id = :org AND revoked_at IS NULL",
          { now: utcNowIso(), uid: userId, org: orgId },
        );
      }
    });

    return {
      user_id: target.user_id,
      org_id: target.org_id,
      email: target.email,
      display_name: nextDisplayName,
      role: nextRole,
      created_at: target.created_at,
      disabled_at: nextDisabledAt,
    };
  }

  async updateProfile(
    userId: string,
    orgId: string,
    patch: { displayName?: string; currentPassword?: string; newPassword?: string },
  ): Promise<{ user: AuthenticatedUser; token: string | null }> {
    const row = await this.db.queryOne<AccountRow>(
      `SELECT u.user_id, u.email, u.display_name, u.password_hash, m.member_name, m.org_id, m.role
       FROM core_users u JOIN core_org_memberships m ON u.user_id = m.user_id
       WHERE u.user_id = :uid AND m.org_id = :org AND m.disabled_at IS NULL`,
      { uid: userId, org: orgId },
    );
    if (!row) {
      throw new OperationError("user_not_found", "User account not found.", { statusCode: 404 });
    }

    const nextDisplayName =
      patch.displayName !== undefined ? patch.displayName.trim() : row.display_name;
    if (!nextDisplayName || nextDisplayName.length > 160) {
      throw new OperationError("invalid_display_name", "Enter a display name of up to 160 characters.", {
        statusCode: 422,
      });
    }

    let nextPasswordHash: string | undefined;
    if (patch.newPassword !== undefined) {
      await this.limitAttempts("password:" + userId);
      if (!patch.currentPassword || !await matches(patch.currentPassword, row.password_hash)) {
        throw new OperationError("invalid_current_password", "Current password is incorrect.", { statusCode: 401 });
      }
      nextPasswordHash = await newPasswordHash(patch.newPassword);
    }
    const user = {
      user_id: row.user_id, org_id: row.org_id, email: row.email,
      display_name: nextDisplayName, member_name: row.member_name, role: row.role,
    };
    return this.db.transaction(async tx => {
      if (nextPasswordHash) {
        const changed = await tx.execute(
          "UPDATE core_users SET password_hash = :next WHERE user_id = :uid AND password_hash = :old",
          { next: nextPasswordHash, uid: userId, old: row.password_hash },
        );
        if (changed !== 1) throw new OperationError("password_changed", "Please sign in again.", { statusCode: 409 });
        await tx.execute("UPDATE core_sessions SET revoked_at = :now WHERE user_id = :uid AND revoked_at IS NULL",
          { uid: userId, now: utcNowIso() });
        await tx.execute("DELETE FROM core_account_links WHERE email = :email AND purpose = 'reset'", { email: row.email });
      }
      if (patch.displayName !== undefined) {
        await tx.execute("UPDATE core_users SET display_name = :name WHERE user_id = :uid", { name: nextDisplayName, uid: userId });
      }
      return { user, token: nextPasswordHash ? await this.createSession(user, tx) : null };
    });
  }

  async listSessionsForUser(
    userId: string,
    currentRawToken?: string | null,
  ): Promise<Array<Record<string, unknown>>> {
    const currentHash = currentRawToken ? hashSessionToken(currentRawToken) : null;
    const nowIso = utcNowIso();
    const rows = await this.db.queryAll<{
      session_id: string;
      token_sha256: string;
      created_at: string;
      expires_at: string;
      revoked_at: string | null;
    }>(
      `SELECT session_id, token_sha256, created_at, expires_at, revoked_at
       FROM core_sessions
       WHERE user_id = :uid
       ORDER BY created_at DESC
       LIMIT 30`,
      { uid: userId },
    );
    return rows.map((r) => ({
      session_id: r.session_id,
      created_at: r.created_at,
      expires_at: r.expires_at,
      revoked_at: r.revoked_at ?? null,
      is_current: currentHash !== null && r.token_sha256 === currentHash,
      active: !r.revoked_at && r.expires_at > nowIso,
    }));
  }

  async revokeSessionById(userId: string, sessionId: string): Promise<string> {
    const row = await this.db.queryOne<{ session_id: string }>(
      "SELECT session_id FROM core_sessions WHERE session_id = :sid AND user_id = :uid",
      { sid: sessionId, uid: userId },
    );
    if (!row) {
      throw new OperationError("session_not_found", `Session '${sessionId}' not found.`, {
        statusCode: 404,
      });
    }
    const now = utcNowIso();
    await this.db.execute(
      "UPDATE core_sessions SET revoked_at = :now WHERE session_id = :sid AND revoked_at IS NULL",
      { now, sid: sessionId },
    );
    return now;
  }

  async listUsers(orgId: string): Promise<Array<Record<string, unknown>>> {
    return this.db.queryAll(
      `SELECT u.user_id, u.email, COALESCE(m.member_name, u.display_name) AS display_name,
              m.org_id, m.role, m.created_at, m.disabled_at
       FROM core_org_memberships m JOIN core_users u ON m.user_id = u.user_id
       WHERE m.org_id = :org ORDER BY m.created_at, u.user_id`,
      { org: orgId },
    );
  }
}

export function requireRole(
  user: AuthenticatedUser | null,
  allowedRoles: ReadonlySet<string>,
  authRequired: boolean,
): AuthenticatedUser | null {
  if (!user) {
    if (authRequired) {
      throw new OperationError(
        "authentication_required",
        "Please sign in to perform this action.",
        { statusCode: 401 },
      );
    }
    return null;
  }
  if (!allowedRoles.has(user.role)) {
    throw new OperationError(
      "insufficient_role",
      `Role '${user.role}' is not permitted for this action (requires one of ${JSON.stringify([...allowedRoles].sort())}).`,
      { statusCode: 403 },
    );
  }
  return user;
}
