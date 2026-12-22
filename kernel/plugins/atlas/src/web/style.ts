export const mapStyles = `
.f-main{min-width:0}.f-map{position:relative;width:100%;aspect-ratio:900/404;overflow:hidden;background:color-mix(in srgb,var(--accent-teal) 6%,var(--bg-surface));isolation:isolate}
.f-map svg{width:100%;display:block}.f-map .f-land{fill:var(--paper-warm);stroke:var(--border-default);stroke-width:.8}
.f-grid{fill:none;stroke:var(--border-subtle);stroke-width:.8}.f-arc{fill:none;stroke:var(--accent-teal);stroke-width:2;stroke-dasharray:6 5}.f-arrow{fill:var(--accent-teal)}.f-map .held{stroke:var(--warn)}
.f-map .f-pin{position:absolute;transform:translate(-50%,-50%);min-width:0;min-height:0;width:17px;height:17px;padding:0;border-radius:50%;background:var(--accent-teal);border:3px solid var(--bg-surface);box-shadow:0 0 0 5px color-mix(in srgb,var(--accent-teal) 18%,transparent)}
.f-map .f-pin[aria-pressed=true]{background:var(--text-primary);box-shadow:0 0 0 7px color-mix(in srgb,var(--accent-teal) 24%,transparent);z-index:1}
.f-pin span{position:absolute;top:-34px;left:50%;transform:translateX(-50%);background:var(--bg-surface);color:var(--text-primary);padding:3px 8px;border-radius:5px;border:1px solid var(--border-default);white-space:nowrap;line-height:1.35;max-width:110px;overflow:hidden;text-overflow:ellipsis}
.f-pin[aria-pressed=true] span{background:var(--text-primary);color:var(--bg-surface)}
.f-mapfoot{padding:10px 15px;background:var(--paper-warm);border-block:1px solid var(--border-subtle)}
.f-atlas{display:grid;grid-template-columns:minmax(0,1fr) minmax(268px,32%);padding:0;overflow:hidden}
@container(max-width:780px){.f-atlas{grid-template-columns:minmax(0,1fr)}.f-pin span{font-size:11px}.f-pin[aria-pressed=false] span{display:none}}
`;
