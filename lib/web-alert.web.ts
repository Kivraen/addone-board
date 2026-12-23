import { Alert, type AlertButton } from "react-native";

// react-native-web ships Alert.alert as an empty function, so every confirm dialog
// in the app (sign out, discard changes, factory reset, ...) would silently do
// nothing in a browser. This draws them with the browser's own <dialog>: it traps
// focus, closes on Escape, and offers every button at once.

const STYLE_ID = "addone-alert-style";
const CSS = `
.addone-alert{border:1px solid rgba(244,245,247,.12);border-radius:20px;background:#1c1d20;color:#f9f9f9;
  padding:22px;width:min(380px,calc(100vw - 40px));box-sizing:border-box;font-family:system-ui,sans-serif;
  box-shadow:0 18px 48px rgba(0,0,0,.5)}
.addone-alert::backdrop{background:rgba(0,0,0,.6)}
.addone-alert h2{font-size:19px;line-height:25px;font-weight:600;margin:0;letter-spacing:-.3px}
.addone-alert p{font-size:15px;line-height:22px;color:#bcbdc1;margin:8px 0 0;white-space:pre-line;overflow-wrap:anywhere}
.addone-alert div{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}
.addone-alert button{flex:1 1 auto;white-space:nowrap;min-height:46px;border-radius:14px;border:0;padding:0 16px;cursor:pointer;
  font:600 15px system-ui,sans-serif;background:#eaeae7;color:#0a0b0d}
.addone-alert button[data-style=cancel]{background:#24262a;color:#f9f9f9}
.addone-alert button[data-style=destructive]{background:#ff9589;color:#0a0b0d}
.addone-alert button:focus-visible{outline:2px solid #a5f6ce;outline-offset:2px}
`;

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}

let nextId = 0;

function webAlert(title: string, message?: string, buttons?: AlertButton[]) {
  ensureStyle();
  const list: AlertButton[] = buttons && buttons.length > 0 ? buttons : [{ text: "OK" }];
  // Escape does what Cancel does. Without a Cancel button it does nothing more than
  // a lone OK button would; with several choices the person has to pick one.
  const escape = list.find((button) => button.style === "cancel") ?? (list.length === 1 ? list[0] : null);
  const id = `addone-alert-${++nextId}`;

  const dialog = document.createElement("dialog");
  dialog.className = "addone-alert";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-labelledby", `${id}-title`);
  const heading = document.createElement("h2");
  heading.id = `${id}-title`;
  heading.textContent = title;
  dialog.append(heading);
  if (message?.trim()) {
    const body = document.createElement("p");
    body.id = `${id}-body`;
    body.textContent = message;
    dialog.setAttribute("aria-describedby", body.id);
    dialog.append(body);
  }

  const finish = (button: AlertButton) => {
    if (!dialog.isConnected) return;
    dialog.close();
    dialog.remove();
    button.onPress?.();
  };

  const row = document.createElement("div");
  for (const button of list) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = button.text ?? "OK";
    element.dataset.style = button.style ?? "default";
    if (button === escape) element.autofocus = true;
    element.addEventListener("click", () => finish(button));
    row.append(element);
  }
  dialog.append(row);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (escape) finish(escape);
  });

  document.body.append(dialog);
  dialog.showModal();
}

Alert.alert = webAlert as typeof Alert.alert;

export {};
