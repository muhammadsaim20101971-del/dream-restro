import React from "react";

const PRESETS = {
  Size: { name: "Size", required: true, multi: false, choices: [{ name: "Regular", price: "" }, { name: "Large", price: "" }] },
  Spice: { name: "Spice level", required: false, multi: false, choices: [{ name: "Mild", price: "" }, { name: "Medium", price: "" }, { name: "Hot", price: "" }] },
  Extras: { name: "Extras", required: false, multi: true, choices: [{ name: "Extra cheese", price: "" }, { name: "Extra sauce", price: "" }] },
};

// Turns the saved groups of a menu item into something the form can edit
export const toEditable = (groups) =>
  (groups || []).map((g) => ({
    name: g.name,
    multi: g.multi,
    required: g.required,
    choices: g.choices.map((c) => ({ name: c.name, price: c.price ? String(c.price) : "" })),
  }));

// ...and back into what the server expects (empty rows are dropped)
export const toPayload = (groups) =>
  groups
    .map((g) => ({
      name: g.name.trim(),
      multi: g.multi,
      required: g.required,
      choices: g.choices
        .filter((c) => c.name.trim())
        .map((c) => ({ name: c.name.trim(), price: c.price === "" ? 0 : Number(c.price) })),
    }))
    .filter((g) => g.name || g.choices.length);

export default function OptionsEditor({ groups, onChange }) {
  const setGroup = (gi, patch) => onChange(groups.map((g, i) => (i === gi ? { ...g, ...patch } : g)));
  const setChoice = (gi, ci, patch) =>
    setGroup(gi, { choices: groups[gi].choices.map((c, i) => (i === ci ? { ...c, ...patch } : c)) });

  return (
    <div className="opt-editor">
      <div className="opt-title">Customizations <span className="muted">(optional: size, spice level, extras...)</span></div>

      {groups.map((g, gi) => (
        <div className="opt-group" key={gi}>
          <div className="opt-head">
            <input
              className="input"
              placeholder="Group name, e.g. Size"
              maxLength={30}
              value={g.name}
              onChange={(e) => setGroup(gi, { name: e.target.value })}
            />
            <select className="input" value={g.multi ? "multi" : "single"} onChange={(e) => setGroup(gi, { multi: e.target.value === "multi" })}>
              <option value="single">Choose one</option>
              <option value="multi">Choose many</option>
            </select>
            <label className="opt-req">
              <input type="checkbox" checked={g.required} onChange={(e) => setGroup(gi, { required: e.target.checked })} /> Required
            </label>
            <button type="button" className="btn ghost" onClick={() => onChange(groups.filter((_, i) => i !== gi))}>Remove group</button>
          </div>
          {g.choices.map((c, ci) => (
            <div className="opt-choice" key={ci}>
              <input
                className="input"
                placeholder="Choice, e.g. Large"
                maxLength={30}
                value={c.name}
                onChange={(e) => setChoice(gi, ci, { name: e.target.value })}
              />
              <input
                className="input"
                type="number"
                min="0"
                placeholder="Extra price (Rs.)"
                value={c.price}
                onChange={(e) => setChoice(gi, ci, { price: e.target.value })}
              />
              <button
                type="button"
                className="btn ghost"
                aria-label="Remove choice"
                onClick={() => setGroup(gi, { choices: g.choices.filter((_, i) => i !== ci) })}
              >
                ✕
              </button>
            </div>
          ))}
          {g.choices.length < 12 && (
            <button type="button" className="btn ghost" onClick={() => setGroup(gi, { choices: [...g.choices, { name: "", price: "" }] })}>
              + Add choice
            </button>
          )}
        </div>
      ))}

      {groups.length < 6 && (
        <div className="opt-add">
          {Object.entries(PRESETS).map(([k, p]) => {
            const added = groups.some((g) => g.name.trim().toLowerCase() === p.name.toLowerCase());
            return (
              <button
                key={k}
                type="button"
                className="chip"
                disabled={added}
                title={added ? `${p.name} is already added below` : ""}
                style={added ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
                onClick={() => onChange([...groups, structuredClone(p)])}
              >
                {added ? `✓ ${k} added` : `+ ${k}`}
              </button>
            );
          })}
          <button type="button" className="chip" onClick={() => onChange([...groups, { name: "", multi: false, required: false, choices: [{ name: "", price: "" }] }])}>
            + Custom group
          </button>
        </div>
      )}
    </div>
  );
}