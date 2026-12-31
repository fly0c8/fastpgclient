// Opening and saving files. Chromium can write back to the file it opened; elsewhere saving downloads a copy.
import { h, notice } from "./dom.js";

const gaveUp = (e) => { if (e.name !== "AbortError") notice("That did not work", e.message); return null; };

/** Resolves to {name, text, handle}, or null if nothing was chosen. */
export async function openFile() {
  try {
    if (window.showOpenFilePicker) {
      const [handle] = await showOpenFilePicker();
      const file = await handle.getFile();
      return { name: file.name, text: await file.text(), handle };
    }
    const input = h("input", { type: "file" });
    const file = await new Promise((resolve) => {
      input.onchange = () => resolve(input.files[0]);
      input.oncancel = () => resolve(null);
      input.click();
    });
    return file && { name: file.name, text: await file.text(), handle: null };
  } catch (e) { return gaveUp(e); }
}

/** Writes to `handle`, or asks where. Resolves to {name, handle}, or null if nothing was saved. */
export async function saveFile(handle, name, text, type) {
  try {
    if (!handle && window.showSaveFilePicker) handle = await showSaveFilePicker({ suggestedName: name });
    if (handle) {
      const out = await handle.createWritable();
      await out.write(text);
      await out.close();
      return { name: handle.name, handle };
    }
    const url = URL.createObjectURL(new Blob([text], { type }));
    h("a", { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return { name, handle: null };
  } catch (e) { return gaveUp(e); }
}
