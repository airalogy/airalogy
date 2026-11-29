# Protocol tasks

Use `{{task|review_results, title="Review results", role="reviewer"}}` to declare a human handoff. The identifier shares the var, step and check namespace. Omitting the title displays the identifier. An optional role is resolved by the host project.

Preview, import, draft and historical revision only display the declaration. A dispatch-capable host shows the actual assignee and optional due date before initial Record submission. It verifies access and creates the record and tasks atomically. Retries reuse the same submission identity. A new execution has distinct tasks. Reviews refer to the exact submitted record version. Completing a review, approving it and recording a business acceptance have separate meanings. A host without dispatch support should disclose this before submission.

See spec/work-items for the shared, read-only v1 projection.

Escape the opening brace (`\{{task|example}}`) to show a literal task example in prose. Inline and fenced code also preserve the example.
