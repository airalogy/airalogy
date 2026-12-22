// Pre-register deployments wrote four kinds without an owner. Only those
// original packs may claim them, even if another pack reuses a disabled kind.
// The compatibility boundary is read-only. New rows always store their owner.
const owners = new Map([
  ["site", "airalogy.places"],
  ["room", "airalogy.places"],
  ["equipment", "airalogy.equipment"],
  ["shipment", "airalogy.shipments"],
]);

export function legacyOwner(kind: string): string | undefined {
  return owners.get(kind);
}
