export const styles = `
:host{display:block;min-width:0;color:#24343b;font:13px/1.5 -apple-system,BlinkMacSystemFont,sans-serif}
*{box-sizing:border-box}
[hidden]{display:none!important}
section{border:1px solid #d8e1e3;border-radius:12px;background:white;overflow:hidden;container-type:inline-size}
header,footer,.row,nav{display:flex;gap:7px;align-items:center;flex-wrap:wrap}
header,footer,main{padding:12px 14px}
header{background:#f4f8f8;border-bottom:1px solid #e1e8ea}
footer{border-top:1px solid #e1e8ea}
b{font-weight:600}
#stats{font-variant-numeric:tabular-nums;flex:1 1 auto}
button,input,textarea,select{font:inherit;color:inherit;border:1px solid #ccd7dc;border-radius:6px;background:white;padding:5px 8px;min-width:0}
button,select{cursor:pointer;font-size:12px;font-weight:550}
button:hover{background:#edf6f5}
button:disabled{opacity:.48;cursor:default}
:focus-visible{outline:2px solid #0b9088;outline-offset:1px}
#save,#annotate{background:#115f5e;color:white;border-color:#115f5e}
textarea,pre{display:block;width:100%;font:14px/1.8 ui-monospace,monospace;letter-spacing:1.6px;word-break:break-all;white-space:pre-wrap;overflow-wrap:anywhere;margin:10px 0;resize:vertical;padding:9px}
textarea::placeholder{font:13px/1.65 system-ui;letter-spacing:0}
textarea[aria-invalid=true]{border-color:#b43f30}
textarea::selection{background:#94e3d4}
pre{max-height:220px;overflow:auto;border:1px solid #dde5e9;border-radius:8px}
small,#hint,output{color:#586e79;font-size:12px}
#importConfirm{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 10px;margin-top:8px;border-radius:8px;border:1px solid #f0c9a5;background:#fff8f1;color:#7c2d12;font-size:12px}
#importConfirm .actions{display:flex;gap:6px;flex-shrink:0}
#importConfirmAccept{background:#b91c1c;color:#fff;border-color:#b91c1c}
#importConfirmAccept:hover{background:#991b1b}
[role=alert]{color:#9d381b;background:#fff3eb;border-radius:6px;padding:7px;margin-top:8px}
:empty[role=alert],#features:empty{display:none}
#map{width:100%;height:60px;display:block;margin:6px 0;overflow:visible}
#plot.circular{position:relative;width:min(100%,318px);margin:0 auto;aspect-ratio:1;container-type:inline-size}
#map.ring{height:100%;margin:0;user-select:none}
#map.ring [data-pos]{cursor:pointer;touch-action:none}
#map.ring [data-pos]:hover,#map.ring [data-pos]:focus-visible{stroke:#12655c;stroke-width:1;outline:none}
#map.ring [aria-pressed=true]{stroke:#102938;stroke-width:1.4;fill-opacity:.65}
#map.ring text{pointer-events:none}
#map.ring .base{font:700 10px ui-monospace,monospace}
#map.ring .length{font:650 14px system-ui}
#map.ring .caption{font:500 8px system-ui;letter-spacing:.4px}
#map.ring .origin{font:600 7px system-ui}
#map.ring .overview{cursor:zoom-in;pointer-events:stroke}
#zoom{margin:4px auto;display:block}
#map [data-index]{cursor:pointer}
#bases{display:flex;flex-wrap:wrap;gap:3px;margin:10px 0}
#bases button{padding:0;width:19px;height:25px;border:0;font:600 14px monospace;border-radius:4px;background:#eef1f5}
#bases [data-b=A]{background:#d9f4e6;color:#12633f}
#bases [data-b=T]{background:#ffe3e3;color:#a43445}
#bases [data-b=G]{background:#fff0ca;color:#834d04}
#bases [data-b=C]{background:#dbeafe;color:#205999}
#bases .selected{box-shadow:inset 0 -3px #102938;outline:1px solid #102938}
nav{justify-content:space-between}
#features{display:grid;gap:5px;margin-top:10px}
#features .row{padding:5px 0;border-top:1px solid #edf0f2}
#features .jump{flex:1;text-align:left;border:0;background:#f7fafb;border-left:4px solid var(--ink, #115f5e);overflow-wrap:anywhere}
#form{background:#f4f8f8;padding:10px;border-radius:8px;margin:10px 0;display:flex;align-items:end;gap:8px;flex-wrap:wrap}
label{display:grid;gap:3px;color:#465963;font-size:12px}
label:first-child{flex:1 1 130px}
input[type=number]{width:86px}
#compact{background:#ecf6f4;color:#155e59;border-radius:20px;padding:3px 8px}
.sr-sel{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.seg{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:8px;background:#e6eef0;border:1px solid #d2dde0}
.seg button{border:0;background:transparent;color:#4a5e67;padding:3px 9px;border-radius:6px;font-size:12px;font-weight:550}
.seg button:hover:not(:disabled){background:rgba(16,41,56,.06);color:#102938}
.seg button[aria-pressed=true]{background:#fff;color:#102938;font-weight:620;box-shadow:0 1px 2px rgba(16,41,56,.12)}
@container (max-width:390px){header,footer,main{padding:9px}#stats{flex-basis:100%}}
`;

export const panel = `
<span id="compact" hidden></span>
<section>
 <header><b id="stats"></b><select aria-label="Topology" id="topology" class="sr-sel" tabindex="-1"><option value="linear">Linear</option><option value="circular">Circular</option></select><span class="seg" id="topologySeg" role="group" aria-label="Topology"><button type="button" data-val="linear">Linear</button><button type="button" data-val="circular">Circular</button></span>
 <input id="file" type="file" accept=".txt,.fa,.fna,.fasta,.gb,.gbk,.genbank" hidden>
 <button type="button" id="import">Import</button><button type="button" id="export">Export .gb</button></header>
 <main>
  <div id="diff"></div>
  <div id="plot"><svg id="map" role="group" aria-label="Sequence overview"></svg></div>
  <button id="zoom" type="button" hidden>Zoom in</button>
  <div id="visual">
   <nav><button type="button" id="prev" aria-label="Previous bases">←</button><small id="page"></small><button type="button" id="next" aria-label="Next bases">→</button></nav>
   <div id="bases"></div>
  </div>
  <textarea id="raw" class="dna-seq" rows="3" aria-label="DNA sequence" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="Type or paste a sequence, or import a FASTA, GenBank or text file."></textarea>
  <pre id="read"></pre>
  <div id="hint"></div>
  <div id="importConfirm" hidden>
   <span>Import sequence and topology only? Current sequence and annotations will be replaced.</span>
   <span class="actions"><button type="button" id="importConfirmCancel">Cancel</button><button type="button" id="importConfirmAccept">Replace Sequence</button></span>
  </div>
  <div role="alert" id="error"></div>
  <div class="row"><output id="selection"></output><button type="button" id="annotate">+ Annotation</button></div>
  <form id="form" hidden>
   <label>Annotation name<input id="name" required maxlength="120"></label>
   <label>Type<input id="kind" placeholder="Optional" maxlength="64"></label>
   <label>Start<input type="number" id="start" min="1" required></label>
   <label>End<input type="number" id="end" min="1" required></label>
   <label>Strand<select id="strand" class="sr-sel" tabindex="-1"><option value="1">+</option><option value="-1">−</option></select><span class="seg" id="strandSeg" role="group" aria-label="Strand"><button type="button" data-val="1">+</button><button type="button" data-val="-1">−</button></span></label>
   <button type="submit" id="save">Save annotation</button><button type="button" id="cancel">Cancel</button>
  </form>
  <div id="features"></div>
  <div class="row" id="defaultRow" hidden style="border-top:1px solid #dbe6e9;margin-top:12px;padding-top:10px">
   <small id="defaultHint"></small>
   <button type="button" id="pin">Use as default</button>
   <button type="button" id="clear">Remove default</button>
  </div>
 </main>
 <footer><b id="count"></b><small id="legend"></small></footer>
</section>`;
