export function sources(id: string, title = "Observation") {
  return {
    "protocol.aimd": `# ${title}\n{{title}}\n`,
    "protocol.toml": `[protocol]
id = "${id}"
version = "1.0.0"
aimd_version = "2.0"
title = "${title}"
[fields.title]
label = "Observation"
`,
    "notes/description.txt": title,
  };
}

export function noteSources(id: string) {
  const files = sources(id);
  return {
    "protocol.aimd": files["protocol.aimd"] + "{{attachment}}\n",
    "protocol.toml": files["protocol.toml"] + `
[fields.attachment]
type = "file?"
[requires]
capabilities = ["artifacts:write"]
[requires.runtime_profiles.default]
kind = "uv"
requires_python = ">=3.13,<3.14"
dependencies = []
network = "none"
[[assigners]]
id = "write_attachment"
scope = "record"
trigger_mode = "auto_readonly"
inputs = ["title"]
outputs = ["attachment"]
runtime = "python-worker"
entrypoint = "workers/note.py:write_note"
profile = "default"
timeout_ms = 5000
memory_mb = 256
deterministic = true
cancellable = true
`,
    "workers/note.py": `def write_note(inputs, runtime):
    return {"attachment": runtime.write_artifact_bytes("note.txt", inputs["title"].encode(), "text/plain")}
`,
  };
}
