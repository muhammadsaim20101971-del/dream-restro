import { lineDetails } from "./ItemLine.jsx";
import { getPublicSettings, loadPublicSettings } from "./settings.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export const paperMm = (w) => (Number(w) === 58 ? 48 : 72); // the printable width of 58 mm and 80 mm rolls

// Prints a small HTML snippet on a receipt printer roll (58 mm or 80 mm), without leaving the page
export function printHtml(body, paperWidth) {
  const mm = paperMm(paperWidth);
  const f = document.createElement("iframe");
  f.setAttribute("aria-hidden", "true");
  f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(f);
  const d = f.contentWindow.document;
  d.open();
  d.write(`<!doctype html><html><head><meta charset="utf-8"><title>Print</title><style>
    @page { size: ${mm}mm auto; margin: 1mm; }
    * { box-sizing: border-box; }
    body { margin: 0; width: ${mm}mm; font: ${mm < 60 ? 12 : 14}px/1.35 "Courier New", monospace; color: #000; }
    .c { text-align: center; } .b { font-weight: 800; }
    .big { font-size: ${mm < 60 ? 24 : 30}px; font-weight: 800; text-align: center; margin: 4px 0; }
    hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
    .item { font-size: ${mm < 60 ? 14 : 17}px; font-weight: 800; margin-top: 4px; }
    .sub { padding-left: 14px; font-size: ${mm < 60 ? 11 : 13}px; }
    .row { display: flex; justify-content: space-between; gap: 8px; }
    .tot { font-size: ${mm < 60 ? 15 : 18}px; font-weight: 800; }
  </style></head><body>${body}</body></html>`);
  d.close();
  setTimeout(() => {
    try {
      f.contentWindow.focus();
      f.contentWindow.print();
    } finally {
      setTimeout(() => f.remove(), 2000);
    }
  }, 200);
}

// The slip that goes to the kitchen: big table number, items with their options and notes
export async function printTicket(order) {
  await loadPublicSettings();
  const st = getPublicSettings();
  const t = new Date(order.createdAt);
  const items = order.items
    .map((i) => {
      const det = lineDetails(i);
      return `<div class="item">${esc(i.qty)} x ${esc(i.name)}</div>${det ? `<div class="sub">${esc(det)}</div>` : ""}`;
    })
    .join("");
  printHtml(
    `<div class="c b">KITCHEN TICKET</div>
     <div class="big">Table ${esc(order.table)}</div>
     <div class="c">Order #${esc(order.id)} &nbsp; ${t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div>
     ${order.parentId ? `<div class="c b">ADD-ON to order #${esc(order.parentId)}</div>` : ""}
     ${order.adminNote ? `<div class="c b">** ${esc(order.adminNote)} **</div>` : ""}
     <hr/>${items}<hr/>
     ${order.note ? `<div><b>Customer note:</b> ${esc(order.note)}</div><hr/>` : ""}
     <div class="c">${esc(st.name || "")}</div>`,
    st.paperWidth
  );
}
