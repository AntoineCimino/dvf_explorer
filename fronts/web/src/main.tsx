import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "./styles.css";
import ExplorerClient from "./explorer-client";
import { applyTheme, storedTheme } from "./theme.ts";
import { Boundary } from "./ui.tsx";

// Before the first render: the site policy refuses a script written in the page itself.
applyTheme(storedTheme());
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Boundary fallback={() => (
      <div className="mx-auto max-w-xl px-4 py-24 text-center">
        <h1 className="text-lg">La page n’a pas pu s’afficher</h1>
        <p className="mt-2 text-ink-2">Une erreur est survenue. Vos recherches ne sont pas perdues : l’adresse de la page les contient.</p>
        <button type="button" className="btn btn-primary mt-5" onClick={() => window.location.reload()}>Recharger la page</button>
      </div>
    )}>
      <ExplorerClient />
    </Boundary>
  </StrictMode>,
);
