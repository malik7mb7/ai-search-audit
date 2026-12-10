// Make text from logs and web pages safe to print in a terminal.

// Control characters (including escape sequences) and bidirectional overrides.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g;

export function clean(value, max = 200) {
  const text = String(value).replace(UNSAFE, "?");
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

/** Plain-text table with left-aligned columns. */
export function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r) => r.map((cell, i) => String(cell).padEnd(widths[i])).join("  ").trimEnd()).join("\n");
}
