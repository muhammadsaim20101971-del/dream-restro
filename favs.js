import { useState } from "react";
import { api } from "./api.js";

// Favourite dishes (the heart). They live on the customer's own phone; the server only counts the hearts.
const KEY = "favDishes";
const read = () => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(v) ? v.filter((x) => Number.isInteger(x)) : [];
  } catch {
    return [];
  }
};

export function useFavs() {
  const [ids, setIds] = useState(read);
  const toggle = (id) => {
    const on = !ids.includes(id);
    const next = on ? [...ids, id] : ids.filter((x) => x !== id);
    setIds(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* storage blocked: the heart still works until the page closes */
    }
    api(`/menu/${id}/like`, { method: "POST", body: { on } }).catch(() => {});
  };
  return { ids, has: (id) => ids.includes(id), toggle };
}
