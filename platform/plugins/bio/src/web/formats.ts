import type { DnaSequenceValue } from "./index.js";

export function readSequence(text: string) {
  const raw = text.trim();
  let body = raw;
  let topology: DnaSequenceValue["topology"] | undefined;
  if (raw.startsWith(">")) {
    body = raw.replace(/^>[^\n]*/, "");
    if (/^>/m.test(body)) throw new Error("Import one FASTA record at a time.");
  } else if (/^LOCUS\s/i.test(raw)) {
    const parts = raw.split(/^ORIGIN\b/im);
    if (parts.length !== 2 || /^LOCUS\s/im.test(parts[1]!)) throw new Error("Expected one GenBank record with ORIGIN.");
    body = parts[1]!.split("//")[0]!.replace(/^\s*\d+/gm, "");
    topology = /\bcircular\b/i.test(raw.split("\n")[0]!) ? "circular" : "linear";
  }
  const sequence = body.toUpperCase().replace(/\s/g, "");
  if (!/^[ACGTN]+$/.test(sequence)) throw new Error("Expected one sequence using A, C, G, T or N.");
  return { sequence, topology };
}

export function genBank(value: DnaSequenceValue) {
  const lines = [
    "LOCUS       " + "Airalogy".padEnd(16) + String(value.sequence.length).padStart(11) +
      " bp    DNA     " + value.topology.padEnd(8) + " SYN " +
      new Date().toUTCString().slice(5, 16).replaceAll(" ", "-").toUpperCase(),
    "FEATURES             Location/Qualifiers",
  ];
  for (const a of value.annotations ?? []) {
    const range = a.start + ".." + a.end;
    const key = /^[a-zA-Z_][\w-]{0,14}$/.test(a.feature_type ?? "") ? a.feature_type! : "misc_feature";
    lines.push("     " + key.padEnd(16) + (a.strand === -1 ? "complement(" + range + ")" : range),
      '                     /label="' + a.name.replace(/[\r\n]/g, " ").replaceAll('"', '""') + '"');
  }
  lines.push("ORIGIN");
  for (let i = 0; i < value.sequence.length; i += 60) {
    lines.push(String(i + 1).padStart(9) + " " + value.sequence.slice(i, i + 60).toLowerCase().match(/.{1,10}/g)!.join(" "));
  }
  return lines.join("\n") + "\n//\n";
}
