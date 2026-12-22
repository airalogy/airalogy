export const css = `
.airalogy-plugin-shadow-root{container-type:inline-size;font-variant-numeric:tabular-nums}
.f-bar,.f-row,.f-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.f-bar,.f-row{justify-content:space-between}.f-bar{margin-bottom:14px}.f-bar input{flex:1 1 190px;min-width:120px}
.f-bar nav button[aria-pressed=true],nav button[aria-current=true]{color:var(--accent-teal);background:var(--bg-surface);box-shadow:inset 0 -2px 0 var(--accent-teal)}
nav button[aria-current=false],.f-bar nav button[aria-pressed=false]{border:0;background:transparent;color:var(--text-secondary);box-shadow:none}
.f-note{margin:8px 0 14px;font-size:12px;line-height:1.6}
.f-book{display:grid;padding:0;overflow:hidden}
.f-book{grid-template-columns:minmax(245px,38%) minmax(0,1fr)}
.f-index,.f-side{max-height:clamp(435px,71vh,910px);overflow:auto;overscroll-behavior:contain}
.f-side{padding:18px 20px;border-left:1px solid var(--border-subtle);overflow-wrap:anywhere;min-width:0}
.f-index{background:var(--paper-warm)}.f-index .f-item,.f-main .f-item{width:100%;display:block;text-align:left;border:0;border-radius:0;background:transparent;height:auto;white-space:normal;line-height:1.55;padding:14px 18px;border-bottom:1px solid var(--border-subtle);overflow-wrap:anywhere;box-shadow:none}
.f-index .f-item:hover,.f-main .f-item:hover{background:var(--paper-anodized)}
.f-index .f-item[aria-current=true],.f-main .f-item[aria-current=true]{background:var(--paper-anodized);box-shadow:inset 3px 0 var(--accent-teal)}
.f-item small{display:block;margin-top:4px;font-weight:450}.f-bold,.f-label{font-weight:620}.f-label{color:var(--accent-teal);font-size:12px;letter-spacing:.02em}
.f-side [data-selected]{background:var(--paper-anodized);box-shadow:inset 3px 0 var(--accent-teal);padding-left:10px}
.f-side h2{font:600 22px/1.4 var(--font-editorial);margin:5px 0}.f-side h3{margin:15px 0 5px}
.f-info{display:grid;grid-template-columns:minmax(75px,25%) minmax(0,1fr);font-size:13px;line-height:1.6;gap:7px 14px;margin:14px 0}
.f-info dd{margin:0}.f-info dt{color:var(--text-muted)}
.f-entry{border-top:1px solid var(--border-subtle);padding:12px 0;line-height:1.7;overflow-wrap:anywhere}
.f-entry p{font-size:13px;margin-top:5px;white-space:pre-wrap}
.f-warn{color:var(--warn)}.f-error{color:var(--danger);overflow-wrap:anywhere}
.f-link.f-link{background:transparent;border:0;height:auto;text-align:left;padding:3px 0;color:var(--accent-teal);white-space:normal;overflow-wrap:anywhere;min-height:25px;justify-content:flex-start;box-shadow:none}
.f-link:hover{text-decoration:underline;text-underline-offset:3px}.f-line{display:block;width:100%;margin-top:3px}
.f-form{max-width:var(--measure-reading,1020px);margin:auto}.f-form label{min-width:0}.f-form .pp-field{min-width:0}
.f-form [hidden]{display:none!important}.f-form input{width:100%}.f-form .f-tools{align-items:stretch}.f-form .f-tools>div{flex:1 1 220px;min-width:0}
@container(max-width:780px){.f-book{grid-template-columns:minmax(0,1fr)}.f-index{max-height:200px}.f-side{border:0;border-top:1px solid var(--border-default);max-height:none}.f-bar nav{margin:0}}
`;
