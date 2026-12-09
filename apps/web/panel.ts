import { icon } from "./ui";
export function panel(title: string, markup: string, lightDismiss = true) {
  const dialog = document.createElement("dialog");
  const id = "panel-" + crypto.randomUUID();
  dialog.className = "chat-panel";
  dialog.setAttribute("aria-labelledby", id);
  if (lightDismiss) dialog.setAttribute("closedby", "any");
  dialog.innerHTML =
    '<header><h2></h2><button type="button" class="icon close-panel" aria-label="关闭">' +
    icon("close") +
    '</button></header><div class="panel-body">' +
    markup +
    "</div>";
  const heading = dialog.querySelector("h2")!;
  heading.id = id;
  heading.textContent = title;
  document.body.append(dialog);
  const close = () => dialog.close();
  dialog.querySelector<HTMLButtonElement>(".close-panel")!.onclick = close;
  if (lightDismiss && !("closedBy" in HTMLDialogElement.prototype)) {
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) dialog.close();
    });
  }
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.showModal();
  return {
    dialog,
    close,
    el: <T extends HTMLElement = HTMLElement>(selector: string) =>
      dialog.querySelector<T>(selector)!,
  };
}
export function safeText(value: string) {
  return value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}
