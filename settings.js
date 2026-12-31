import { useEffect, useState } from "react";
import { api } from "./api.js";

// Restaurant settings the customer page and the receipts need (name, paper width, location rule)
export const DEFAULT_PUBLIC = { name: "", receiptFooter: "Thank you for dining with us!", paperWidth: 80, geo: { enabled: false, radius: 150 } };
let cache = null;
let pending = null;
const subs = new Set();

export const getPublicSettings = () => cache || DEFAULT_PUBLIC;

export function loadPublicSettings(force = false) {
  if (pending && !force) return pending;
  pending = api("/settings/public")
    .then((s) => {
      cache = s;
      subs.forEach((f) => f(s));
      return s;
    })
    .catch(() => cache || DEFAULT_PUBLIC);
  return pending;
}

export function usePublicSettings() {
  const [s, setS] = useState(getPublicSettings());
  useEffect(() => {
    subs.add(setS);
    loadPublicSettings();
    return () => subs.delete(setS);
  }, []);
  return s;
}

// Asks the phone for its position (the browser shows its own permission question)
export function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      return reject(new Error("This phone cannot share its location, so we cannot check that you are at the restaurant. Please ask a member of staff."));
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      () => reject(new Error("Please allow location access in your browser so we can check that you are at the restaurant, then try again.")),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
    );
  });
}
