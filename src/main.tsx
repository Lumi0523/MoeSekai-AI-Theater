import React from "react";
import ReactDOM from "react-dom/client";
import { configureStoryCore } from "@moesekai/story-core";
import App from "./App";
import { ErrorBoundary, reportClientError } from "./ErrorBoundary";
import "./styles.css";

configureStoryCore({
  defaultAssetLine: "backup",
  assetDomainMain: "https://storage.exmeaning.com",
  assetDomainBackup: "https://storage.exmeaning.com",
  live2dSite: "https://storage.exmeaning.com",
  masterDataDomainMain: "https://metadata.exmeaning.com",
  masterDataDomainBackup: "https://metadata.exmeaning.com",
  sseWebSite: "https://storage.exmeaning.com/",
});

document.documentElement.dataset.theme = "dark";
document.documentElement.classList.add("dark");

window.addEventListener("error", (e) => {
  reportClientError({ type: "window.error", message: e.message, filename: e.filename, lineno: e.lineno, colno: e.colno, error: e.error?.stack });
});
window.addEventListener("unhandledrejection", (e) => {
  const r: any = e.reason;
  reportClientError({ type: "unhandledrejection", reason: r?.stack || r?.message || String(r) });
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <ErrorBoundary scope="root">
    <App />
  </ErrorBoundary>
);
