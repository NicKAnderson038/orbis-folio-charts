import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./styles/variables.css";
import "./styles/reset.css";
import "./App.css";

import App from "./App";
import { initCollections } from "./db/collections";

const container = document.getElementById("root");

if (!container) {
  throw new Error("Root container #root is missing from index.html");
}

const root = createRoot(container);

/**
 * Render gate: nothing mounts until the database and its collections exist, so
 * no component can call useLiveQuery against an uninitialised collection.
 *
 * Storage failure (private mode, blocked upgrade) is not fatal — §13 says the
 * app keeps working in memory — so render anyway and leave the banner to a
 * later task.
 */
async function bootstrap(): Promise<void> {
  try {
    await initCollections();
  } catch (error) {
    console.error("[orbis-folio] Storage unavailable — data will not persist", error);
  }

  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void bootstrap();
