import type { ProjectResource as Node, ResourceIndex } from "@airalogy/spec";

export class ResourceGraph {
  readonly items: Node[];
  readonly unavailable: string[];
  private anchors = new Map<string, Node[]>();
  private incoming = new Map<string, Node[]>();
  constructor(index: ResourceIndex) {
    this.items = index.items;
    this.unavailable = index.unavailable;
    for (const n of this.items)
      for (const a of n.anchors ?? []) {
        const bucket = this.anchors.get(a) ?? [];
        bucket.push(n);
        this.anchors.set(a, bucket);
      }
    for (const n of this.items)
      for (const link of n.links ?? []) {
        const target = this.resolve(link.target);
        if (!target) continue;
        const bucket = this.incoming.get(target.key) ?? [];
        bucket.push(n);
        this.incoming.set(target.key, bucket);
      }
  }
  // Ambiguous parent references must not silently choose a location.
  resolve(key: string) {
    const nodes = this.anchors.get(key);
    return nodes?.length === 1 ? nodes[0] : undefined;
  }
  target(n: Node, rel: string) {
    const key = n.links?.find((l) => l.rel === rel)?.target;
    return key ? this.resolve(key) : undefined;
  }
  location(n?: Node): Node | undefined {
    const seen = new Set<string>();
    while (n && !seen.has(n.key)) {
      if (n.point) return n;
      seen.add(n.key);
      n = this.target(n, "parent");
    }
    return undefined;
  }
  route(n: Node) {
    return [this.location(this.target(n, "origin")), this.location(this.target(n, "destination"))] as const;
  }
  related(n: Node) {
    const result = new Set(this.incoming.get(n.key));
    for (const l of n.links ?? []) {
      const node = this.resolve(l.target);
      if (node) result.add(node);
    }
    for (const a of n.anchors ?? []) for (const node of this.anchors.get(a) ?? []) result.add(node);
    result.delete(n);
    return [...result];
  }
}
