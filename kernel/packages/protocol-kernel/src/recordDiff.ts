/**
 * Semantic ELN Record revision diffing (`_row_id`-keyed) and tamper-evident hash-chain verification.
 * 100% pure zero-I/O TypeScript.
 */

import {
  canonicalizeJcs,
  computeRecordContentDigest,
  computeRecordRevisionDigest,
} from "@airalogy/spec";

function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === undefined || b === undefined) return a === b;
  try {
    return canonicalizeJcs(a) === canonicalizeJcs(b);
  } catch {
    return false;
  }
}

function lexSort(values: Iterable<string>): string[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function verifyRevisionChain(
  revisions: ReadonlyArray<Record<string, unknown>>,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const ordered = [...revisions].sort((a, b) => Number(a.revision ?? 0) - Number(b.revision ?? 0));
  let prevRevDigest: string | null = null;

  ordered.forEach((env, i) => {
    const idx = i + 1;
    const revNum = Number(env.revision ?? 0);
    if (revNum !== idx) {
      errors.push(`Expected revision ${idx}, found ${revNum}`);
    }

    const integrity = (env.integrity as Record<string, unknown> | undefined) ?? {};
    const expectedContent = computeRecordContentDigest(env);
    if (integrity.content_digest !== expectedContent) {
      errors.push(`rev ${revNum}: content_digest mismatch`);
    }
    const expectedRev = computeRecordRevisionDigest(env, expectedContent);
    if (integrity.revision_digest !== expectedRev) {
      errors.push(`rev ${revNum}: revision_digest mismatch`);
    }

    const audit = (env.audit as Record<string, unknown> | undefined) ?? {};
    const parentDigest = (audit.parent_revision_digest as string | null | undefined) ?? null;
    if (idx === 1) {
      if (parentDigest !== null) {
        errors.push("rev 1: parent_revision_digest must be null");
      }
    } else if (parentDigest !== prevRevDigest) {
      errors.push(
        `rev ${revNum}: parent_revision_digest '${String(parentDigest)}' != rev ${idx - 1} digest '${String(prevRevDigest)}'`,
      );
    }
    prevRevDigest = (integrity.revision_digest as string | undefined) ?? null;
  });

  return { valid: errors.length === 0, errors };
}

function redactIfNeeded(val: unknown, redact: boolean): unknown {
  if (redact && val !== null && val !== undefined && val !== "") {
    return "•••••••• (redacted)";
  }
  return val;
}

function isRowTable(val: unknown): val is Array<Record<string, unknown>> {
  return (
    Array.isArray(val) &&
    val.every(
      (r) => r && typeof r === "object" && typeof (r as Record<string, unknown>)._row_id === "string",
    )
  );
}

function diffTableRows(
  beforeRows: Array<Record<string, unknown>>,
  afterRows: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const bMap = new Map<string, Record<string, unknown>>();
  const aMap = new Map<string, Record<string, unknown>>();
  const orderedIds: string[] = [];
  const seen = new Set<string>();

  for (const r of beforeRows) {
    const rid = String(r._row_id);
    bMap.set(rid, r);
    if (!seen.has(rid)) {
      seen.add(rid);
      orderedIds.push(rid);
    }
  }
  for (const r of afterRows) {
    const rid = String(r._row_id);
    aMap.set(rid, r);
    if (!seen.has(rid)) {
      seen.add(rid);
      orderedIds.push(rid);
    }
  }

  const rowChanges: Array<Record<string, unknown>> = [];
  for (const rid of orderedIds) {
    const br = bMap.get(rid);
    const ar = aMap.get(rid);
    if (!br && ar) {
      rowChanges.push({ row_id: rid, status: "added", after: ar, cell_changes: [] });
    } else if (br && !ar) {
      rowChanges.push({ row_id: rid, status: "removed", before: br, cell_changes: [] });
    } else if (br && ar && !jsonEqual(br, ar)) {
      const cols = lexSort(
        [...new Set([...Object.keys(br), ...Object.keys(ar)])].filter((k) => k !== "_row_id"),
      );
      const cells: Array<Record<string, unknown>> = [];
      for (const col of cols) {
        if (!jsonEqual(br[col], ar[col])) {
          cells.push({ column_id: col, before: br[col] ?? null, after: ar[col] ?? null });
        }
      }
      if (cells.length > 0) {
        rowChanges.push({ row_id: rid, status: "changed", cell_changes: cells });
      }
    }
  }
  return rowChanges;
}

export function diffRecordEnvelopes(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  protocolIr?: Record<string, unknown> | null,
): Record<string, unknown> {
  const varsMeta = new Map<string, Record<string, unknown>>();
  if (protocolIr) {
    const vars = ((protocolIr.fields as Record<string, unknown> | undefined)?.vars ?? []) as Array<
      Record<string, unknown>
    >;
    for (const v of vars) varsMeta.set(String(v.id), v);
  }

  const bData = (before.data as Record<string, unknown> | undefined) ?? {};
  const aData = (after.data as Record<string, unknown> | undefined) ?? {};
  const dataChanges: Array<Record<string, unknown>> = [];
  for (const fid of lexSort(new Set([...Object.keys(bData), ...Object.keys(aData)]))) {
    const bv = bData[fid];
    const av = aData[fid];
    if (jsonEqual(bv, av)) continue;
    const meta = varsMeta.get(fid) ?? {};
    const redact = Boolean((meta.security as Record<string, unknown> | undefined)?.redact_external);
    const label = String(meta.label ?? fid);
    const status = !(fid in bData) ? "added" : !(fid in aData) ? "removed" : "changed";
    const entry: Record<string, unknown> = {
      field_id: fid,
      label,
      kind: meta.kind ?? (isRowTable(bv) || isRowTable(av) ? "table" : "scalar"),
      status,
      before: redactIfNeeded(bv ?? null, redact),
      after: redactIfNeeded(av ?? null, redact),
    };
    if (
      (meta.kind === "table" || isRowTable(bv) || isRowTable(av)) &&
      Array.isArray(bv ?? []) &&
      Array.isArray(av ?? [])
    ) {
      entry.row_changes = diffTableRows(
        Array.isArray(bv) ? (bv as Array<Record<string, unknown>>) : [],
        Array.isArray(av) ? (av as Array<Record<string, unknown>>) : [],
      );
    }
    dataChanges.push(entry);
  }

  const bDer = (before.derived as Record<string, unknown> | undefined) ?? {};
  const aDer = (after.derived as Record<string, unknown> | undefined) ?? {};
  const derivedChanges: Array<Record<string, unknown>> = [];
  for (const fid of lexSort(new Set([...Object.keys(bDer), ...Object.keys(aDer)]))) {
    const bv = bDer[fid];
    const av = aDer[fid];
    if (jsonEqual(bv, av)) continue;
    const meta = varsMeta.get(fid) ?? {};
    derivedChanges.push({
      field_id: fid,
      label: String(meta.label ?? fid),
      status: !(fid in bDer) ? "added" : !(fid in aDer) ? "removed" : "changed",
      before: bv ?? null,
      after: av ?? null,
    });
  }

  const bSteps = (before.steps as Record<string, unknown> | undefined) ?? {};
  const aSteps = (after.steps as Record<string, unknown> | undefined) ?? {};
  const stepChanges = lexSort(new Set([...Object.keys(bSteps), ...Object.keys(aSteps)]))
    .filter((sid) => !jsonEqual(bSteps[sid], aSteps[sid]))
    .map((sid) => ({ id: sid, before: bSteps[sid] ?? null, after: aSteps[sid] ?? null }));

  const bChecks = (before.checks as Record<string, unknown> | undefined) ?? {};
  const aChecks = (after.checks as Record<string, unknown> | undefined) ?? {};
  const checkChanges = lexSort(new Set([...Object.keys(bChecks), ...Object.keys(aChecks)]))
    .filter((cid) => !jsonEqual(bChecks[cid], aChecks[cid]))
    .map((cid) => ({ id: cid, before: bChecks[cid] ?? null, after: aChecks[cid] ?? null }));

  const bArts = new Map<string, Record<string, unknown>>();
  for (const a of (before.artifacts as Array<Record<string, unknown>> | undefined) ?? []) {
    bArts.set(String(a.artifact_id), a);
  }
  const aArts = new Map<string, Record<string, unknown>>();
  for (const a of (after.artifacts as Array<Record<string, unknown>> | undefined) ?? []) {
    aArts.set(String(a.artifact_id), a);
  }
  const artifactsAdded = lexSort([...aArts.keys()].filter((id) => !bArts.has(id))).map(
    (id) => aArts.get(id)!,
  );
  const artifactsRemoved = lexSort([...bArts.keys()].filter((id) => !aArts.has(id))).map(
    (id) => bArts.get(id)!,
  );

  const totalChanges =
    dataChanges.length +
    derivedChanges.length +
    stepChanges.length +
    checkChanges.length +
    artifactsAdded.length +
    artifactsRemoved.length;

  const bInt = (before.integrity as Record<string, unknown> | undefined) ?? {};
  const aInt = (after.integrity as Record<string, unknown> | undefined) ?? {};
  const aAudit = (after.audit as Record<string, unknown> | undefined) ?? {};

  return {
    record_id: after.record_id ?? before.record_id,
    from_revision: before.revision ?? null,
    to_revision: after.revision ?? null,
    from_lifecycle: before.lifecycle_state ?? null,
    to_lifecycle: after.lifecycle_state ?? null,
    from_revision_digest: bInt.revision_digest ?? null,
    to_revision_digest: aInt.revision_digest ?? null,
    from_content_digest: bInt.content_digest ?? null,
    to_content_digest: aInt.content_digest ?? null,
    to_actor: aAudit.created_by ?? null,
    to_comment: aAudit.comment ?? null,
    summary: {
      total_changes: totalChanges,
      data_changed: dataChanges.length,
      derived_changed: derivedChanges.length,
      steps_changed: stepChanges.length,
      checks_changed: checkChanges.length,
      artifacts_added: artifactsAdded.length,
      artifacts_removed: artifactsRemoved.length,
    },
    data_changes: dataChanges,
    derived_changes: derivedChanges,
    step_changes: stepChanges,
    check_changes: checkChanges,
    artifacts_added: artifactsAdded,
    artifacts_removed: artifactsRemoved,
  };
}
