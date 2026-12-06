import { useEffect, useRef, useState } from "react";
import { api } from "./api.js";

export const rs = (n) => "Rs. " + Number(n).toLocaleString();

export const CUSTOMER_STATUS = {
  pending: "Order received",
  in_kitchen: "Sent to the kitchen",
  preparing: "Being prepared",
  ready: "Ready",
  served: "Served",
  cancelled: "Cancelled",
};

export const STAFF_STATUS = {
  pending: "Needs review",
  in_kitchen: "In kitchen queue",
  preparing: "Preparing",
  ready: "Ready to serve",
  served: "Served",
  cancelled: "Cancelled",
};

export const STEPS = [
  { key: "pending", label: "Received" },
  { key: "in_kitchen", label: "Kitchen" },
  { key: "preparing", label: "Preparing" },
  { key: "ready", label: "Ready" },
  { key: "served", label: "Served" },
];

export function timeAgo(ts) {
  const m = Math.floor((Date.now() - ts) / 60000);
  return m < 1 ? "just now" : `${m} min ago`;
}

let audioCtx = null;
export function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.frequency.value = 880;
    gain.gain.value = 0.15;
    osc.start();
    osc.stop(audioCtx.currentTime + 0.25);
  } catch {
    /* audio not available */
  }
}

// Calls fn now and then every `ms` milliseconds. Always uses the latest fn.
export function usePolling(fn, ms = 3000) {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    let alive = true;
    const run = () => {
      if (alive) saved.current();
    };
    run();
    const t = setInterval(run, ms);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [ms]);
}

export function useSound() {
  const [on, setOn] = useState(() => localStorage.getItem("sound") === "1");
  const toggle = () => {
    const next = !on;
    localStorage.setItem("sound", next ? "1" : "0");
    setOn(next);
    if (next) beep();
  };
  return [on, toggle];
}

export function useNotifications(token, onAuthError, soundOn) {
  const [items, setItems] = useState([]);
  const lastId = useRef(null);

  const load = async () => {
    try {
      const list = await api("/notifications", { token });
      const maxId = list.reduce((m, n) => Math.max(m, n.id), 0);
      if (lastId.current !== null && maxId > lastId.current && soundOn) beep();
      lastId.current = maxId;
      setItems(list);
    } catch (e) {
      if (e.status === 401) onAuthError();
    }
  };
  usePolling(load, 3000);

  const markAllRead = async () => {
    try {
      await api("/notifications/read", { method: "POST", token, body: {} });
      await load();
    } catch (e) {
      if (e.status === 401) onAuthError();
    }
  };

  return { items, unread: items.filter((n) => !n.read).length, markAllRead };
}