import { expect, it } from "vitest";
import { buildDraftPreviewIr } from "../src/utils/isomorphicKernel.js";
import aimd from "../../../contract-tests/fixtures/sources/pcr-sample-qc/protocol.aimd?raw";
import toml from "../../../contract-tests/fixtures/sources/pcr-sample-qc/protocol.toml?raw";
import golden from "../../../contract-tests/fixtures/pcr-sample-qc/protocol.ir.json";

it("produces the canonical server and CLI protocol in the author preview", () => {
  expect(buildDraftPreviewIr(aimd, toml)).toEqual(golden);
});
