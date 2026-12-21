const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

/**
 * Pure TypeScript FIPS 180-4 SHA-256 over UTF-8 bytes so `@airalogy/spec/jcs` runs
 * identically in Node.js, HappyDOM, and browser bundles without `node:crypto`.
 */
export function sha256Utf8Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!;
      const w2 = w[i - 2]!;
      const s0 = (rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3)) >>> 0;
      const s1 = (rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10)) >>> 0;
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}

export const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

/**
 * Serialize a string per RFC 8785 §3.2.2.2, rejecting unpaired UTF-16 surrogates.
 */
function escapeJcsString(value: string): string {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      throw new Error(`Unpaired high surrogate at index ${i} is invalid in JCS`);
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error(`Unpaired low surrogate at index ${i} is invalid in JCS`);
    }
  }
  // ECMAScript JSON.stringify matches RFC 8785 string escaping for valid Unicode scalar sequences.
  return JSON.stringify(value);
}

/**
 * Serialize any JSON-compatible value into an RFC 8785 canonical JSON string.
 */
export function canonicalizeJcs(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite number ${String(value)} is forbidden in JCS`);
    }
    if (Object.is(value, -0)) {
      return "0";
    }
    // ECMAScript Number::toString matches RFC 8785 §3.2.2.3 directly.
    return JSON.stringify(value);
  }
  if (typeof value === "string") {
    return escapeJcsString(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJcs(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    // RFC 8785 §3.2.3: sort property names by UTF-16 code units (native JS `<` / `>` order)
    const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const parts: string[] = [];
    for (const key of keys) {
      const propVal = record[key];
      if (propVal === undefined) {
        continue;
      }
      parts.push(`${escapeJcsString(key)}:${canonicalizeJcs(propVal)}`);
    }
    return `{${parts.join(",")}}`;
  }
  throw new Error(`Value of type ${typeof value} is not JSON-serializable`);
}

export function sha256Jcs(value: unknown): string {
  const canonical = canonicalizeJcs(value);
  return `sha256:${sha256Utf8Hex(canonical)}`;
}

export function computeProtocolIrDigest(ir: Record<string, unknown>): string {
  const payload: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(ir)) {
    if (key !== "ir_digest") {
      payload[key] = val;
    }
  }
  return sha256Jcs(payload);
}

export function computeRecordContentDigest(record: Record<string, unknown>): string {
  const payload: Record<string, unknown> = {
    protocol_ref: record.protocol_ref,
    lifecycle_state: record.lifecycle_state,
    data: record.data,
    steps: record.steps,
    checks: record.checks,
    derived: record.derived,
    extension_data: record.extension_data,
    artifacts: record.artifacts,
  };
  if (record.capture_mode !== undefined) {
    payload.capture_mode = record.capture_mode;
  }
  if (record.performed_at !== undefined && record.performed_at !== null) {
    payload.performed_at = record.performed_at;
  }
  if (record.stage_states !== undefined) {
    payload.stage_states = record.stage_states;
  }
  if (record.telemetry !== undefined) {
    payload.telemetry = record.telemetry;
  }
  return sha256Jcs(payload);
}

/**
 * Cryptographic RFC 8785 JCS SHA-256 digest scoped to a single temporal protocol stage.
 */
export function computeStageDigest(
  record: Record<string, unknown>,
  stageId: string,
  protocolIr: Record<string, unknown>,
): string {
  const irFields = (protocolIr.fields ?? {}) as {
    vars?: Array<{ id: string; stage_id?: string }>;
    steps?: Array<{ id: string; stage_id?: string }>;
    checks?: Array<{ id: string; stage_id?: string }>;
  };
  const stages = (protocolIr.stages as Array<{ id: string }> | undefined) ?? [];
  const defaultStageId = stages[0]?.id ?? "main";
  const matchStage = (sid?: string) => (sid ?? defaultStageId) === stageId;

  const data = (record.data ?? {}) as Record<string, unknown>;
  const steps = (record.steps ?? {}) as Record<string, unknown>;
  const checks = (record.checks ?? {}) as Record<string, unknown>;
  const derived = (record.derived ?? {}) as Record<string, unknown>;

  const stageData: Record<string, unknown> = {};
  const stageDerived: Record<string, unknown> = {};
  for (const v of irFields.vars ?? []) {
    if (!matchStage(v.stage_id)) continue;
    if (v.id in data) stageData[v.id] = data[v.id];
    if (v.id in derived) stageDerived[v.id] = derived[v.id];
  }
  const stageSteps: Record<string, unknown> = {};
  for (const s of irFields.steps ?? []) {
    if (!matchStage(s.stage_id)) continue;
    if (s.id in steps) stageSteps[s.id] = steps[s.id];
  }
  const stageChecks: Record<string, unknown> = {};
  for (const c of irFields.checks ?? []) {
    if (!matchStage(c.stage_id)) continue;
    if (c.id in checks) stageChecks[c.id] = checks[c.id];
  }
  return sha256Jcs({
    protocol_ref: record.protocol_ref,
    stage_id: stageId,
    capture_mode: record.capture_mode ?? "guided",
    data: stageData,
    steps: stageSteps,
    checks: stageChecks,
    derived: stageDerived,
  });
}

export function computeRecordRevisionDigest(
  record: Record<string, unknown>,
  contentDigest?: string,
): string {
  const integrity = record.integrity as Record<string, unknown> | undefined;
  const resolved = contentDigest ?? (integrity?.content_digest as string);
  return sha256Jcs({
    envelope_version: record.envelope_version,
    record_id: record.record_id,
    revision: record.revision,
    content_digest: resolved,
    provenance: record.provenance,
    audit: record.audit,
  });
}
