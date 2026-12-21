import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import "./styles.css";
import ExplorerClient from "./explorer-client";

createRoot(document.getElementById("root")!).render(<StrictMode><ExplorerClient /></StrictMode>);
