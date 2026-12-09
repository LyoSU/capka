/**
 * What a paste into the composer turns into. Pure, so the rules are tested
 * without a DOM (`paste-as-text`, `paste-naming`).
 */

/** Pasted plain text at or above this length becomes a .txt attachment instead
 *  of landing in the box, so a dumped log or document keeps the composer readable. */
export const PASTE_AS_FILE_CHARS = 2000;

const stamp = () => new Date().toTimeString().slice(0, 8).replace(/:/g, "-"); // HH-MM-SS

/** Turn a big paste into a named .txt File. Timestamped so repeat pastes don't collide. */
export function pastedTextFile(text: string): File {
  return new File([text], `pasted-text-${stamp()}.txt`, { type: "text/plain" });
}

/** A chip made by {@link pastedTextFile} (and still holding its bytes), as opposed to a file the person chose. */
export function isPastedText(af: { name: string; file?: File }): boolean {
  return !!af.file && /^pasted-text-[\d-]+\.txt$/.test(af.name);
}

/** `text` placed over the selection `[start, end)` of `value`; `caret` lands after it. */
export function insertAtCaret(value: string, text: string, start: number, end: number): { value: string; caret: number } {
  return { value: value.slice(0, start) + text + value.slice(end), caret: start + text.length };
}

/**
 * Clipboard screenshots all arrive named "image.png" (or blank), so two pastes
 * would land on one sandbox path and dedupe into one file. Give each a unique
 * name; a copied file from Finder/Explorer keeps its real one.
 */
export function uniquelyNamedPaste(file: File): File {
  if (file.name && !/^image\.\w+$/i.test(file.name)) return file;
  const ext = /\.\w+$/.exec(file.name)?.[0] ?? (file.type.startsWith("image/") ? `.${file.type.slice(6)}` : "");
  return new File([file], `pasted-image-${stamp()}-${Math.random().toString(36).slice(2, 5)}${ext}`, { type: file.type });
}
