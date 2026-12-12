import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { DemoDashboard } from "./components/dashboard/DemoDashboard";

import "leaflet/dist/leaflet.css";

import L from "leaflet";
import iconUrl from "leaflet/dist/images/marker-icon.png";
import shadowUrl from "leaflet/dist/images/marker-shadow.png";

L.Icon.Default.mergeOptions({
  iconUrl,
  shadowUrl,
});

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    {new URLSearchParams(window.location.search).get("demo") === "1" ? <DemoDashboard /> : <App />}
  </React.StrictMode>
);
