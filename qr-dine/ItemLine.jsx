import React from "react";

// "Large, Extra cheese • Note: no onions" for an ordered line (older orders have no options)
export const lineDetails = (i) =>
  [...(i.includes || []), ...(i.options || []).map((o) => o.name), ...(i.note ? [`Note: ${i.note}`] : [])].join(" • ");

// "2 × Zinger Burger" plus the chosen options underneath
export function ItemName({ i }) {
  const details = lineDetails(i);
  return (
    <span className="item-name">
      {i.qty} × {i.name}
      {i.soldOut && <span className="soldout-tag">⚠ Sold out now</span>}
      {details && <span className="opts">{details}</span>}
    </span>
  );
}
