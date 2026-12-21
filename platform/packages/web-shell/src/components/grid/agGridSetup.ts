import {
  CellStyleModule,
  CheckboxEditorModule,
  ClientSideRowModelApiModule,
  ClientSideRowModelModule,
  ColumnApiModule,
  ColumnAutoSizeModule,
  ColumnHoverModule,
  CsvExportModule,
  CustomEditorModule,
  ModuleRegistry,
  NumberEditorModule,
  NumberFilterModule,
  QuickFilterModule,
  RowDragModule,
  RowStyleModule,
  ScrollApiModule,
  TextEditorModule,
  TextFilterModule,
  TooltipModule,
  ValidationModule,
  themeQuartz,
} from "ag-grid-community";

let registered = false;

export function ensureAgGridRegistered(): void {
  if (registered) return;
  ModuleRegistry.registerModules([
    ClientSideRowModelModule,
    ClientSideRowModelApiModule,
    ColumnApiModule,
    ColumnAutoSizeModule,
    ColumnHoverModule,
    CellStyleModule,
    RowStyleModule,
    ScrollApiModule,
    QuickFilterModule,
    TextFilterModule,
    NumberFilterModule,
    TextEditorModule,
    NumberEditorModule,
    CustomEditorModule,
    CheckboxEditorModule,
    RowDragModule,
    CsvExportModule,
    TooltipModule,
    ValidationModule,
  ]);
  registered = true;
}

/**
 * Dieter Rams × Edward Tufte AG Grid v37 Quartz theme:
 * warm archival paper, anodized neutral header, crisp hairlines, Braun Signal Orange accent.
 */
export const airalogyGridTheme = themeQuartz.withParams({
  backgroundColor: "#fcfbf9",
  headerBackgroundColor: "#f4f3ef",
  oddRowBackgroundColor: "#ffffff",
  rowHoverColor: "#f7f6f4",
  borderColor: "rgba(24, 24, 27, 0.09)",
  columnBorder: false,
  rowBorder: true,
  headerColumnResizeHandleColor: "rgba(24, 24, 27, 0.18)",
  foregroundColor: "#18181b",
  headerTextColor: "#52525b",
  accentColor: "#d9531e",
  fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  fontSize: 13,
  headerFontSize: 11.5,
  headerFontWeight: 600,
  spacing: 6,
  rowVerticalPaddingScale: 0.95,
  wrapperBorderRadius: 10,
});
