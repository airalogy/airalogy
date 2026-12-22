import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { ExtensionHost } from "@airalogy/extension-host";
import { checkIrCompatibility, compileProtocolSources } from "@airalogy/protocol-kernel";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const type = "airalogy.field-botany/phenology-stage";
const aimd = read("./pea-genomics/02-plant/protocol.aimd") + "\nGrowth stage: {{stage_code}}\n";
const toml = read("./pea-genomics/02-plant/protocol.toml") + `\n[fields.stage_code]\ntype = "${type}"\n`;

// A document may reference a plugin type, but cannot install the plugin itself.
assert.throws(() => compileProtocolSources(aimd, toml), /Unknown or disabled plugin type/);
const host = new ExtensionHost();
host.registerDeclarativePack(JSON.parse(read("../plugins/field-botany/plugin.manifest.json")));
const registry = host.activeTypeRegistry();
const before = compileProtocolSources(aimd, toml, { registry });
host.verifyProtocolDependencies(before);

// The same fields can have different acceptance rules. A difference of exactly
// 1 cm now requires a repeat measurement, even though both readings are valid.
const revised = toml.replace("abs(height_a - height_b) > 1", "abs(height_a - height_b) >= 1");
const after = compileProtocolSources(aimd, revised, { registry });
const report = checkIrCompatibility(before, after);
assert.ok(report.changes.some((change) => change.code === "check_guard_changed"));
assert.equal(report.suggested_bump, "major");
console.log({ type, original: before.ir_digest, revised: after.ir_digest, ...report });
