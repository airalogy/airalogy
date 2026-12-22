/**
 * A service key is not a sign-in credential. Use a single-row textarea so login
 * heuristics don't pair it with a nearby name, even inside a shadow root.
 * Only the in-memory draft retains the actual key after each edit.
 */
export function prepareCredentialInput(
  field: HTMLTextAreaElement,
  onChange: (value: string) => void,
  initial = "",
) {
  field.rows = 1;
  field.wrap = "off";
  field.autocomplete = "off";
  field.autocapitalize = "off";
  field.spellcheck = false;
  field.setAttribute("autocorrect", "off");
  field.setAttribute("data-private-credential", "");
  field.setAttribute("data-1p-ignore", "");
  field.setAttribute("data-lpignore", "true");
  field.setAttribute("data-bwignore", "");
  field.style.resize = "none";
  field.style.overflow = "hidden";
  field.style.minHeight = "0";
  field.maxLength = 4096;
  let draft = initial;
  const mask = () => { field.value = "•".repeat(draft.length); };
  mask();
  field.oninput = () => {
    const text = field.value;
    // Edits replace a contiguous range between unchanged, masked parts. The
    // caret identifies the split for deletions, where both parts look alike.
    const start = text.search(/[^•]/);
    const left = start < 0 ? field.selectionStart : start;
    const right = start < 0 ? text.length - left : text.match(/•*$/)![0].length;
    const caret = text.length - right;
    const inserted = text.slice(left, caret);
    if (left + right > draft.length || inserted.includes("•")) {
      draft = "";
      mask();
      onChange("");
      field.setCustomValidity("Paste the original key, including all characters.");
      return;
    }
    draft = draft.slice(0, left) + inserted + draft.slice(draft.length - right);
    mask();
    field.setSelectionRange(caret, caret);
    field.setCustomValidity("");
    onChange(draft);
  };
  field.onkeydown = event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    field.form?.requestSubmit();
  };
}

export function matchesServiceKey(value: string, prefix: string) {
  const key = value.trim();
  return key.length <= 4096 && key.startsWith(prefix) && /^[A-Za-z0-9_-]{12,}$/.test(key.slice(prefix.length));
}
