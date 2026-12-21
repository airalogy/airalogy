import type { ICellEditorComp, ICellEditorParams } from "ag-grid-community";
import { ensureLightSdkStyles, mountChoiceControl, type ManagedControlHandle } from "@airalogy/plugin-sdk-web";

/** Keep focus inside the cell while the SDK opens the list in the browser's top layer. */
export class ChoiceCellEditor implements ICellEditorComp {
  private gui!: HTMLElement;
  private control?: ManagedControlHandle;
  private value?: string | null;
  private firstKey: string | null = null;

  init(params: ICellEditorParams & { values: string[] }) {
    const doc = params.eGridCell.ownerDocument;
    ensureLightSdkStyles(doc);
    this.gui = doc.createElement("div");
    this.gui.style.width = "100%";
    this.value = params.value;
    this.firstKey = params.eventKey;
    this.control = mountChoiceControl(this.gui, {
      label: params.colDef.headerName,
      options: params.values,
      value: this.value,
      mode: "compact",
      readonly: false,
      disabled: false,
      clearable: false,
      onChange: (value) => {
        this.value = value;
        params.stopEditing();
      },
    });
    this.gui.addEventListener("keydown", (event) => {
      if (event.key !== "Tab") event.stopPropagation();
    });
    this.gui.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        params.api.stopEditing(true);
      }
    }, true);
  }

  getGui() { return this.gui; }
  getValue() { return this.value; }
  destroy() { this.control?.unmount(); }

  afterGuiAttached() {
    this.gui.querySelector<HTMLButtonElement>(".asdk-trigger")?.click();
    const search = this.gui.querySelector<HTMLInputElement>(".asdk-search-input");
    if (search && this.firstKey?.length === 1 && this.firstKey.trim()) {
      search.value = this.firstKey;
      search.dispatchEvent(new Event("input"));
    }
  }
}
