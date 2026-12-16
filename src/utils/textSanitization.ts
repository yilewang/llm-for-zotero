// In Unicode mode a valid surrogate pair is one code point outside this
// range. Only an unpaired surrogate needs a replacement character.
const INVALID_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF]/gu;

export function sanitizeText(text: string): string {
  return text.replace(INVALID_TEXT, (char) =>
    char.charCodeAt(0) >= 0xd800 ? "\uFFFD" : "",
  );
}

export function escapeNoteHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
