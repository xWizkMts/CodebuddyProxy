import { render } from "preact";
import "./styles/tokens.css";
import "./styles/global.css";
import "./styles/app.css";
import "./styles/dashboard.css";
import "./styles/chat.css";
import "./styles/clients.css";
import { App } from "./app";
import { ToastProvider } from "./components/Toast";
import { AppStoreProvider } from "./state/app-store";

render(
  <ToastProvider>
    <AppStoreProvider>
      <App />
    </AppStoreProvider>
  </ToastProvider>,
  document.getElementById("app")
);
