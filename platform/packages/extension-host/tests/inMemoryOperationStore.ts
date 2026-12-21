import { sha256Jcs } from "@airalogy/spec";
import type { OperationStore, RequestScope } from "../src/index.js";

export class InMemoryOperationStore implements OperationStore {
  private ops = new Map<string, Record<string, unknown>>();
  private claims = new Map<string, { inputDigest: string; operationId: string }>();
  private effects?: (() => void | Promise<void>)[];

  async transaction<T>(run: () => Promise<T>): Promise<T> {
    if (this.effects) return run();
    const previous = { ops: new Map(this.ops), claims: new Map(this.claims) };
    const effects: (() => void | Promise<void>)[] = [];
    this.effects = effects;
    let result: T;
    try {
      result = await run();
    } catch (error) {
      this.ops = previous.ops;
      this.claims = previous.claims;
      throw error;
    } finally {
      this.effects = undefined;
    }
    for (const effect of effects) await effect();
    return result;
  }

  afterCommit(effect: () => void | Promise<void>): void {
    if (this.effects) this.effects.push(effect);
    else void effect();
  }

  async findRequest(scope: RequestScope) {
    const claim = this.claims.get(sha256Jcs(scope));
    if (!claim) return null;
    return { ticket: this.ops.get(claim.operationId)!, inputDigest: claim.inputDigest };
  }

  async claimRequest(scope: RequestScope, inputDigest: string, operationId: string) {
    const key = sha256Jcs(scope);
    if (this.claims.has(key)) return false;
    this.claims.set(key, { inputDigest, operationId });
    return true;
  }

  async saveOperation(record: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.ops.set(String(record.operation_id), structuredClone(record));
    return record;
  }

  async getOperation(operationId: string): Promise<Record<string, unknown> | null> {
    const found = this.ops.get(operationId);
    return found ? structuredClone(found) : null;
  }

  async updateOperation(
    operationId: string,
    patch: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const curr = this.ops.get(operationId)!;
    const next = { ...curr, ...patch };
    this.ops.set(operationId, next);
    return structuredClone(next);
  }

  async listOperations(): Promise<Array<Record<string, unknown>>> {
    return [...this.ops.values()].map((v) => structuredClone(v));
  }
}
