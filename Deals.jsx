import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { rs } from "./shared.js";
import { dealImage, resizePhoto } from "./menuImage.js";

const empty = { name: "", description: "", price: "", items: [], active: true, image: null, photo: undefined };

/* Admin: the Deals tab (combo offers sold for one fixed price) */
export default function Deals({ token, onAuthError }) {
  const [deals, setDeals] = useState(null);
  const [menu, setMenu] = useState([]);
  const [form, setForm] = useState(null); // null = closed; { id?, name, ... } = open
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [d, m] = await Promise.all([api("/deals/all", { token }), api("/menu")]);
      setDeals(d);
      setMenu(m);
    } catch (e) {
      if (e.status === 401) return onAuthError();
      setError(e.message || "Could not load deals.");
    }
  };
  useEffect(() => {
    load();
  }, []);

  async function run(fn) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      if (e.status === 401) return onAuthError();
      setError(e.message || "Something went wrong.");
    }
    setBusy(false);
  }

  const save = () =>
    run(async () => {
      const body = {
        name: form.name,
        description: form.description,
        price: Number(form.price),
        items: form.items,
        active: form.active,
      };
      const saved = await api(form.id ? `/deals/${form.id}` : "/deals", { method: form.id ? "PUT" : "POST", token, body });
      const id = form.id || saved.id;
      // photo: undefined = leave alone, a string = new photo, null = remove it
      if (typeof form.photo === "string") await api(`/deals/${id}/image`, { method: "PUT", token, body: { data: form.photo } });
      else if (form.photo === null && form.image) await api(`/deals/${id}/image`, { method: "DELETE", token });
      setForm(null);
    });
  const toggle = (d) => run(() => api(`/deals/${d.id}/active`, { method: "POST", token, body: { active: !d.active } }));
  const remove = (d) => {
    if (!window.confirm(`Delete the deal "${d.name}"?`)) return;
    run(() => api(`/deals/${d.id}`, { method: "DELETE", token }));
  };

  const choosePhoto = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      setForm((f) => ({ ...f, photoError: "" }));
      const data = await resizePhoto(file);
      setForm((f) => ({ ...f, photo: data }));
    } catch (err) {
      setForm((f) => ({ ...f, photoError: err.message }));
    }
  };
  const setQty = (menuId, qty) =>
    setForm((f) => ({
      ...f,
      items: qty <= 0 ? f.items.filter((x) => x.menuId !== menuId) : f.items.some((x) => x.menuId === menuId)
        ? f.items.map((x) => (x.menuId === menuId ? { ...x, qty: Math.min(10, qty) } : x))
        : [...f.items, { menuId, qty }],
    }));
  const qtyOf = (menuId) => form.items.find((x) => x.menuId === menuId)?.qty || 0;
  const regular = form ? form.items.reduce((s, x) => s + (menu.find((m) => m.id === x.menuId)?.price || 0) * x.qty, 0) : 0;

  if (!deals) return <p className="hint">{error || "Loading..."}</p>;

  return (
    <div>
      <p className="hint">
        A deal bundles several menu items for one fixed price. Customers see active deals at the top of the menu and add the whole
        combo with one tap. The kitchen sees what is inside each combo.
      </p>
      {error && <div className="error">{error}</div>}

      {form ? (
        <div className="card deal-form">
          <h3>{form.id ? "Edit deal" : "New deal"}</h3>
          <input className="input" placeholder="Deal name (e.g. Family Combo)" maxLength={40} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input className="input" placeholder="Short description (optional)" maxLength={120} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <div className="photo-pick">
            {(() => {
              const preview = form.photo === undefined ? (form.image ? dealImage({ id: form.id, image: form.image }) : null) : form.photo;
              return (
                <>
                  {preview ? <img className="thumb" src={preview} alt="" /> : <div className="thumb empty" />}
                  <label className="btn ghost">
                    {preview ? "Change photo" : "Add photo"}
                    <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={choosePhoto} />
                  </label>
                  {preview && (
                    <button type="button" className="btn ghost" onClick={() => setForm({ ...form, photo: null })}>Remove photo</button>
                  )}
                </>
              );
            })()}
          </div>
          {form.photoError && <div className="error">{form.photoError}</div>}
          <div className="opt-name">What is in the deal?</div>
          <div className="deal-pick">
            {menu.map((m) => (
              <div className="deal-pick-row" key={m.id}>
                <span>
                  {m.name} <span className="muted">{rs(m.price)}</span>
                </span>
                <span className="qty">
                  {qtyOf(m.id) > 0 && (
                    <>
                      <button type="button" onClick={() => setQty(m.id, qtyOf(m.id) - 1)}>−</button>
                      <span>{qtyOf(m.id)}</span>
                    </>
                  )}
                  <button type="button" onClick={() => setQty(m.id, qtyOf(m.id) + 1)}>+</button>
                </span>
              </div>
            ))}
          </div>
          <div className="muted">Items bought separately: {rs(regular)}</div>
          <input className="input" type="number" min="1" placeholder="Deal price (Rs.)" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          {Number(form.price) > 0 && regular > 0 && (
            <div className={Number(form.price) < regular ? "deal-save" : "error"}>
              {Number(form.price) < regular
                ? `Customers save ${rs(regular - Number(form.price))}`
                : "This price is not lower than buying the items separately."}
            </div>
          )}
          <label className="hint check">
            <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Show this deal to customers
          </label>
          <div className="actions">
            <button className="btn primary" disabled={busy || !form.name.trim() || form.items.length === 0 || !(Number(form.price) > 0)} onClick={save}>
              {busy ? "Saving..." : "Save deal"}
            </button>
            <button className="btn ghost" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button className="btn primary" onClick={() => setForm({ ...empty })}>+ New deal</button>
      )}

      {deals.length === 0 && !form && <p className="hint">No deals yet. Create your first combo.</p>}
      {deals.map((d) => (
        <div className={`card deal-admin ${d.active ? "" : "off"}`} key={d.id}>
          <div className="row">
            <span className="deal-admin-title">
              {d.image && <img className="thumb" src={dealImage(d)} alt="" />}
              <strong>{d.name}</strong>
            </span>
            <strong>{rs(d.price)}</strong>
          </div>
          {d.description && <div className="muted">{d.description}</div>}
          <div>{d.items.map((x) => `${x.qty} × ${x.name}`).join(" + ")}</div>
          <div className="muted">
            Separately {rs(d.regular)}{d.saving > 0 ? ` • saves ${rs(d.saving)}` : ""}
            {!d.available && " • an item in it is sold out or removed"}
          </div>
          <div className="actions">
            <button className="btn ghost" disabled={busy} onClick={() => toggle(d)}>{d.active ? "Switch off" : "Switch on"}</button>
            <button className="btn ghost" onClick={() => setForm({ id: d.id, name: d.name, description: d.description, price: String(d.price), items: d.items.map((x) => ({ menuId: x.menuId, qty: x.qty })), active: d.active, image: d.image, photo: undefined })}>Edit</button>
            <button className="btn ghost" disabled={busy} onClick={() => remove(d)}>Delete</button>
          </div>
        </div>
      ))}
    </div>
  );
}
