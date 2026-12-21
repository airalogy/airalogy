export function extractAndScrubPassFromHash(): string | null {
  if (typeof window === "undefined" || !window.location.hash) return null;
  const rawHash = window.location.hash;
  const withoutHash = rawHash.replace(/^#\/?/, "").trim();
  const qIdx = withoutHash.indexOf("?");
  if (qIdx === -1) return null;
  const slug = withoutHash.slice(0, qIdx).trim();
  const sp = new URLSearchParams(withoutHash.slice(qIdx + 1));
  const passToken = sp.get("pass")?.trim() || null;
  if (!passToken) return null;
  sp.delete("pass");
  sp.delete("handoff");
  const nextQs = sp.toString();
  const scrubbedHash = nextQs ? `#${slug}?${nextQs}` : `#${slug}`;
  window.history.replaceState(null, "", scrubbedHash);
  return passToken;
}
