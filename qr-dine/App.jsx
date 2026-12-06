import React from "react";
import Customer from "./Customer.jsx";
import Admin from "./Admin.jsx";
import Kitchen from "./Kitchen.jsx";

export default function App() {
  const path = window.location.pathname;
  if (path.startsWith("/admin")) return <Admin />;
  if (path.startsWith("/kitchen")) return <Kitchen />;
  return <Customer />;
}