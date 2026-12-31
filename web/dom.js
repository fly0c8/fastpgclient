// Small helpers for building the page.

/** Makes an element. `props` are properties, except `class` and `data`; on* are listeners. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") el.className = v;
    else if (k === "role" || k.startsWith("aria-")) el.setAttribute(k, v);
    else el[k] = v;
  }
  el.append(...children.filter((c) => c != null));
  return el;
}

/** Makes `bar` report pointer positions while it is dragged. */
export function onDrag(bar, move) {
  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    bar.setPointerCapture(e.pointerId);
    bar.onpointermove = move;
    bar.onpointerup = bar.onpointercancel = () => { bar.onpointermove = null; };
  });
}

/** Shows a dialog and resolves to whether it was accepted. `check` may refuse by returning a message. */
export function ask({ title, body = [], ok = "Close", danger = false, cancel = true, check = async () => "" }) {
  return new Promise((resolve) => {
    const error = h("p", { class: "failed", role: "alert", hidden: true });
    const accept = h("button", { class: `solid ${danger ? "danger" : "primary"}`, textContent: ok });
    const form = h("form", { method: "dialog", noValidate: true }, h("h2", { textContent: title }), ...body, error,
      h("div", { class: "buttons" },
        cancel ? h("button", { type: "button", class: "solid", textContent: "Cancel", onclick: () => box.close() }) : null, accept));
    const box = h("dialog", {}, form);
    let accepted = false;
    form.onsubmit = async (e) => {
      e.preventDefault();
      accept.disabled = true;
      const why = await check().catch((err) => err.message);
      accept.disabled = false;
      error.textContent = why;
      error.hidden = !why;
      if (!why) { accepted = true; box.close(); }
    };
    box.onclose = () => { box.remove(); resolve(accepted); };
    document.body.append(box);
    box.showModal();
    (form.querySelector("input, textarea") ?? accept).focus();
  });
}

export const notice = (title, text) => ask({ title, body: [h("p", { textContent: text })], cancel: false });

/** Opens a context menu of {label, danger, run} at a point. */
export function menu(x, y, items) {
  document.querySelector(".menu")?.remove();
  const back = document.activeElement;
  const box = h("div", { class: "menu", role: "menu" });
  const away = (e) => { if (!box.contains(e.target)) close(); };
  const close = () => {
    document.removeEventListener("pointerdown", away, true);
    removeEventListener("blur", close);
    box.remove();
  };
  for (const it of items) {
    box.append(h("button", { role: "menuitem", class: it.danger ? "danger" : "", textContent: it.label, onclick: () => { close(); back?.focus?.(); it.run(); } }));
  }
  box.onkeydown = (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      const all = [...box.children];
      all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus();
    } else if (e.key === "Escape") { close(); back?.focus?.(); } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  document.body.append(box);
  const r = box.getBoundingClientRect();
  box.style.left = `${Math.max(0, Math.min(x, innerWidth - r.width))}px`;
  box.style.top = `${Math.max(0, Math.min(y, innerHeight - r.height))}px`;
  document.addEventListener("pointerdown", away, true);
  addEventListener("blur", close);
  box.firstChild.focus();
}
