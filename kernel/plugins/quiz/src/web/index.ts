import {
  AIRALOGY_DESIGN_TOKENS_CSS,
  domEl as h,
  mountInShadowDom,
  type DomUtilityDefinition,
  type DomWidgetDefinition,
  type ExtendedWidgetContext,
} from "@airalogy/plugin-sdk-web";

type Value = { type_uri: string; answer: string | string[] } | null;
const uri = "airalogy.quiz/question";
const display = (v?: Value) => (Array.isArray(v?.answer) ? v.answer.join(", ") : v?.answer || "—");

const KIND_LABELS: Record<string, string> = {
  single: "Single Choice · 单选",
  multiple: "Multiple Select · 多选",
  true_false: "True / False · 判断",
  blank: "Fill in the Blank · 填空",
  open: "Short Answer · 简答",
  scale: "Rating Scale · 量表",
};

const QUIZ_CSS = `
:host {
  display: block;
  font: 13.5px/1.5 "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #18181b;
}
*, *::before, *::after { box-sizing: border-box; }
.quiz-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 8px;
  font-size: 11.5px;
  color: #71717a;
}
.quiz-kind-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: #f4f3ef;
  border: 1px solid rgba(24, 24, 27, 0.09);
  color: #3f3f46;
  font-weight: 600;
}
.answers {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.answers.is-scale {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(72px, 1fr));
  gap: 6px;
}
label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid rgba(24, 24, 27, 0.16);
  background: #ffffff;
  color: #18181b;
  border-radius: 8px;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  transition: border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
}
label:hover {
  border-color: rgba(24, 24, 27, 0.34);
  background: #fcfbf9;
}
label:has(:checked) {
  background: #ecfdf5;
  border-color: #059669;
  color: #065f46;
  box-shadow: 0 0 0 1px rgba(5, 150, 105, 0.25);
}
.answers.is-scale label {
  flex-direction: column;
  justify-content: center;
  text-align: center;
  gap: 4px;
  padding: 9px 8px;
}
.scale-step {
  font-size: 11px;
  font-weight: 700;
  color: #71717a;
}
label:has(:checked) .scale-step {
  color: #047857;
}
input[type=radio], input[type=checkbox] {
  accent-color: #059669;
  margin: 0;
  cursor: pointer;
}
textarea, input[type=text] {
  font: inherit;
  font-size: 13.5px;
  width: 100%;
  border: 1px solid rgba(24, 24, 27, 0.18);
  border-radius: 8px;
  padding: 8px 11px;
  background: #ffffff;
  color: #18181b;
  transition: border-color 150ms ease, box-shadow 150ms ease;
}
textarea {
  min-height: 76px;
  resize: vertical;
  line-height: 1.55;
}
textarea:focus, input[type=text]:focus {
  outline: none;
  border-color: #18181b;
  box-shadow: 0 0 0 3px rgba(24, 24, 27, 0.09);
}
.quiz-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid #18181b;
  background: #18181b;
  color: #ffffff;
  border-radius: 7px;
  cursor: pointer;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
}
button:hover:not(:disabled) {
  background: #27272a;
}
button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
output {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
output:empty {
  display: none;
}
output.is-correct {
  background: #ecfdf5;
  color: #047857;
  border: 1px solid rgba(4, 120, 87, 0.22);
}
output.is-partial {
  background: #fffbeb;
  color: #b45309;
  border: 1px solid rgba(180, 83, 9, 0.24);
}
output.is-incorrect {
  background: #fef2f2;
  color: #b91c1c;
  border: 1px solid rgba(185, 28, 28, 0.22);
}
output.is-neutral {
  background: #f4f4f5;
  color: #3f3f46;
  border: 1px solid rgba(24, 24, 27, 0.1);
}
.ro-answer {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: 7px;
  background: #f4f3ef;
  border: 1px solid rgba(24, 24, 27, 0.1);
  font-weight: 560;
}
`;

export const widget: DomWidgetDefinition<Value> = {
  typeUri: uri,
  modes: ["editor", "compact", "readonly", "diff"],
  mount(el, initial) {
    const doc = el.ownerDocument;
    const { mountPoint: root } = mountInShadowDom(el, QUIZ_CSS, () => {});
    let ctx = initial;
    let answer = ctx.value;
    let seq = 0;

    function render() {
      seq++;
      root.replaceChildren();
      if (ctx.mode === "diff") {
        root.append(h(doc, "span", { className: "ro-answer", text: `${display(ctx.previousValue)} → ${display(answer)}` }));
        return;
      }
      if (ctx.mode === "readonly" || ctx.readonly) {
        root.append(h(doc, "span", { className: "ro-answer", text: display(answer) }));
        return;
      }

      const kind = String(ctx.params.kind ?? "true_false");
      const pts = ctx.params.points !== undefined ? Number(ctx.params.points) : 1;
      if (ctx.mode === "editor") {
        root.append(
          h(doc, "div", { className: "quiz-meta" }, [
            h(doc, "span", { className: "quiz-kind-pill", text: KIND_LABELS[kind] ?? kind }),
            h(doc, "span", { text: `${pts} ${pts === 1 ? "pt" : "pts"}` }),
          ]),
        );
      }

      const answers = h(doc, "div", { className: kind === "scale" ? "answers is-scale" : "answers" });
      const output = h(doc, "output");
      const check = h(doc, "button", { text: "Check answer", attrs: { type: "button" } });
      check.disabled = !answer || ctx.disabled;

      function emit(value: string | string[]) {
        ++seq;
        answer = value.length ? { type_uri: uri, answer: value } : null;
        output.textContent = "";
        output.className = "";
        check.disabled = !answer || ctx.disabled;
        ctx.onChange?.(answer);
      }

      root.append(answers);
      if (kind === "blank" || kind === "open") {
        const input = kind === "open" ? h(doc, "textarea") : h(doc, "input", { attrs: { type: "text" } });
        input.placeholder = kind === "open" ? "Write your explanation or key steps…" : "Type your answer…";
        input.disabled = ctx.disabled;
        input.value = String(answer?.answer ?? "");
        input.oninput = () => emit(input.value);
        answers.append(input);
      } else {
        const options =
          kind === "true_false"
            ? ["true", "false"]
            : String(ctx.params.options ?? "")
                .split(/[\n|]/)
                .map((o) => o.trim())
                .filter(Boolean);
        if (options.length < 2) {
          answers.textContent = "Configure two or more choices (one per line) in question settings.";
        }
        const inputs: HTMLInputElement[] = [];
        options.forEach((option, idx) => {
          const input = h(doc, "input", {
            attrs: { type: kind === "multiple" ? "checkbox" : "radio", name: "choice", value: option },
          });
          inputs.push(input);
          input.disabled = ctx.disabled;
          input.checked = Array.isArray(answer?.answer)
            ? answer.answer.includes(option)
            : answer?.answer === option;
          input.onchange = () =>
            emit(kind === "multiple" ? inputs.filter((i) => i.checked).map((i) => i.value) : option);

          const labelText =
            kind === "true_false"
              ? option === "true"
                ? "True · 正确"
                : "False · 错误"
              : option;
          if (kind === "scale") {
            answers.append(
              h(doc, "label", {}, [
                h(doc, "span", { className: "scale-step", text: `${idx + 1} / ${options.length}` }),
                input,
                h(doc, "span", { text: labelText }),
              ]),
            );
          } else {
            answers.append(h(doc, "label", {}, [input, labelText]));
          }
        });
      }

      if (!ctx.host?.invokeCommand || !ctx.host.projectId || ctx.mode === "compact") return;
      root.append(h(doc, "div", { className: "quiz-footer" }, [check, output]));

      check.onclick = async () => {
        const request = ++seq;
        check.disabled = true;
        try {
          const response = await ctx.host!.invokeCommand!<
            { status: string; earned_score: number; max_score: number }
          >("quiz.preview", {
            project_id: ctx.host!.projectId,
            params: ctx.params,
            value: answer,
          });
          const result = response.result;
          if (request === seq && result) {
            if (result.status === "ungraded") {
              output.className = "is-neutral";
              output.textContent = "No automatic grading configured for this question.";
            } else {
              const st = String(result.status);
              output.className =
                st === "correct" ? "is-correct" : st === "partial" ? "is-partial" : st === "incorrect" ? "is-incorrect" : "is-neutral";
              const prefix = st === "correct" ? "✓ Correct" : st === "partial" ? "◐ Partial" : st === "incorrect" ? "✕ Incorrect" : st;
              output.textContent = `${prefix} · ${result.earned_score} / ${result.max_score}`;
            }
          }
        } catch (err) {
          if (request === seq) {
            output.className = "is-incorrect";
            output.textContent = String(err);
          }
        } finally {
          if (request === seq) check.disabled = false;
        }
      };
    }

    render();
    return {
      update(next: ExtendedWidgetContext<Value>) {
        const activeTag = el.shadowRoot?.activeElement?.tagName;
        const isTypingText =
          (activeTag === "INPUT" || activeTag === "TEXTAREA") &&
          next.mode === ctx.mode &&
          next.readonly === ctx.readonly &&
          next.disabled === ctx.disabled &&
          JSON.stringify(next.params) === JSON.stringify(ctx.params) &&
          JSON.stringify(next.value) === JSON.stringify(answer);
        if (isTypingText) {
          ctx = next;
          return;
        }
        const change =
          next.mode !== ctx.mode ||
          next.readonly !== ctx.readonly ||
          next.disabled !== ctx.disabled ||
          next.previousValue !== ctx.previousValue ||
          JSON.stringify(next.params) !== JSON.stringify(ctx.params) ||
          JSON.stringify(next.value) !== JSON.stringify(answer);
        ctx = next;
        answer = next.value;
        if (change) render();
      },
      unmount() {
        ++seq;
        root.replaceChildren();
      },
    };
  },
};
const SELF_CHECK_CSS =
  AIRALOGY_DESIGN_TOKENS_CSS +
  `
:host{display:block;font:13px/1.45 var(--font-sans);color:var(--text-primary)}
*,*::before,*::after{box-sizing:border-box}
.q-box{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:var(--radius-control);background:var(--bg-surface);border:1px solid var(--border-subtle)}
.q-prompt{font-weight:600;color:var(--text-primary)}
.q-opts{display:flex;flex-direction:column;gap:5px}
.q-opt{text-align:left;padding:7px 10px;border-radius:var(--radius-sm);border:1px solid var(--border-default);background:var(--paper-warm);color:var(--text-primary);font:inherit;cursor:pointer}
.q-opt:hover{background:var(--paper-anodized)}
.q-opt.ok{background:var(--success-soft);border-color:var(--success);color:var(--success)}
.q-opt.bad{background:var(--danger-soft);border-color:var(--danger);color:var(--danger)}
.q-fb{font-size:12px;color:var(--text-secondary)}
`;

export const selfCheckUtility: DomUtilityDefinition<{ prompt?: string; options?: string[]; answer?: string }> = {
  utilityUri: "airalogy.quiz/self-check",
  title: "SOP Self-Check Card",
  category: "training",
  pinnable: true,
  multiInstance: false,
  topbarPillCapable: false,
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let ctx = initialCtx;
    let picked: string | null = null;
    const { mountPoint, cleanup } = mountInShadowDom(container, SELF_CHECK_CSS, () => {});

    const draw = () => {
      const prompt = ctx.config?.prompt || "Before emasculating pea flowers, verify anthers are still unopened.";
      const options =
        Array.isArray(ctx.config?.options) && ctx.config.options.length > 0
          ? ctx.config.options
          : ["True — emasculate before pollen dehiscence", "False — emasculate after full bloom"];
      const answer = ctx.config?.answer || options[0]!;
      const optsEl = h(doc, "div", { className: "q-opts" });
      for (const opt of options) {
        const isPicked = picked === opt;
        const cls = isPicked ? (opt === answer ? "q-opt ok" : "q-opt bad") : "q-opt";
        const btn = h(doc, "button", { className: cls, text: opt, attrs: { type: "button" } });
        btn.onclick = () => {
          picked = opt;
          draw();
        };
        optsEl.append(btn);
      }
      const fb =
        picked === null
          ? h(doc, "span", { className: "q-fb", text: "Ephemeral SOP self-check — not saved to record.data." })
          : h(doc, "span", {
              className: "q-fb",
              text: picked === answer ? "Verified — ready for benchtop step." : `Expected: ${answer}`,
            });
      mountPoint.replaceChildren(
        h(doc, "div", { className: "q-box" }, [h(doc, "div", { className: "q-prompt", text: prompt }), optsEl, fb]),
      );
    };

    draw();
    return {
      update(nextCtx) {
        ctx = nextCtx;
        draw();
      },
      unmount: cleanup,
    };
  },
};

export const utilities: DomUtilityDefinition[] = [selfCheckUtility];

export default widget;
