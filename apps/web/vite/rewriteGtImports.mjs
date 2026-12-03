const BRANDED = new Set(["T", "useGT", "useMessages"]);

export function splitSpecifiers(inner) {
  const parts = [];
  let current = "";
  let depth = 0;
  for (const ch of inner) {
    if (ch === "{" || ch === "(") depth += 1;
    else if (ch === "}" || ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** Move T, useGT, and useMessages to the fleet wrapper. Other gt-react imports stay. */
export function rewriteGtImports(code, packageName, replacement) {
  // The clause is one brace list, so a match cannot run from an earlier import into this one.
  const pattern = new RegExp(
    String.raw`(^[ \t]*)import\s+(\{[^{}]*\})\s+from\s+(['"])${packageName}\3\s*;?`,
    "gm",
  );
  return code.replace(pattern, (full, indent, clause, quote) => {
    const trimmed = clause.trim();
    if (trimmed.startsWith("type ")) return full;
    const brace = trimmed.match(/^\{([\s\S]*)\}$/);
    if (!brace) return full;
    const branded = [];
    const rest = [];
    for (const spec of splitSpecifiers(brace[1])) {
      const imported = spec
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)[0]
        .trim();
      if (!spec.startsWith("type ") && BRANDED.has(imported)) branded.push(spec);
      else rest.push(spec);
    }
    if (branded.length === 0) return full;
    const lines = [];
    if (rest.length > 0) {
      lines.push(`${indent}import { ${rest.join(", ")} } from ${quote}${packageName}${quote};`);
    }
    lines.push(`${indent}import { ${branded.join(", ")} } from ${quote}${replacement}${quote};`);
    return lines.join("\n");
  });
}
