/**
 * Heals incomplete Markdown constructs at the streaming tail so live incremental
 * assistant output does not flash raw unclosed fences, bold/italic markers, or broken links.
 * @experimental
 */
export function healStreamingMarkdown(source: string): string {
  if (!source) return source;
  const lines = source.split("\n");
  let openFenceMarker: string | null = null;

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (openFenceMarker === null) {
      const openMatch = /^(`{3,}|~{3,})/u.exec(trimmed);
      if (openMatch && openMatch[1]) {
        openFenceMarker = openMatch[1];
      }
    } else {
      const char = openFenceMarker[0] ?? "`";
      const minLen = openFenceMarker.length;
      const closeRe = new RegExp(`^${char}{${minLen},}\\s*$`, "u");
      if (closeRe.test(trimmed)) {
        openFenceMarker = null;
      }
    }
  }

  if (openFenceMarker !== null) {
    const needsNewline = !source.endsWith("\n");
    return `${source}${needsNewline ? "\n" : ""}${openFenceMarker}`;
  }

  const lastNewline = source.lastIndexOf("\n");
  const head = lastNewline >= 0 ? source.slice(0, lastNewline + 1) : "";
  const tail = lastNewline >= 0 ? source.slice(lastNewline + 1) : source;
  return head + healInlineTail(tail);
}

function healInlineTail(line: string): string {
  if (!line) return line;

  // Count unescaped inline backticks first; an open inline code span absorbs other markers.
  let backticks = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\" && i + 1 < line.length) {
      i += 1;
      continue;
    }
    if (line[i] === "`") backticks += 1;
  }
  if (backticks % 2 === 1) {
    return `${line}\``;
  }

  // Strip code spans before counting emphasis markers outside code.
  const withoutCode = line.replace(/`[^`]*`/gu, (match) => " ".repeat(match.length));

  // Heal an incomplete trailing link `[label](partial-url` by showing its label text cleanly.
  const partialLink = /\[([^\]\n]+)\]\((?:[^\s)\n]*)$/u.exec(withoutCode);
  if (partialLink && partialLink.index !== undefined) {
    const rawLabel = line.slice(partialLink.index + 1, partialLink.index + 1 + (partialLink[1]?.length ?? 0));
    return line.slice(0, partialLink.index) + rawLabel;
  }

  let healed = line;
  const strikethroughCount = (withoutCode.match(/~~/gu) ?? []).length;
  if (strikethroughCount % 2 === 1) {
    healed += "~~";
  }

  const boldStarCount = (withoutCode.match(/\*\*/gu) ?? []).length;
  if (boldStarCount % 2 === 1) {
    healed += "**";
  } else {
    const remainingStars = withoutCode.replace(/\*\*/gu, "").match(/\*/gu)?.length ?? 0;
    if (remainingStars % 2 === 1) {
      healed += "*";
    }
  }

  const boldUnderCount = (withoutCode.match(/__/gu) ?? []).length;
  if (boldUnderCount % 2 === 1) {
    healed += "__";
  }

  return healed;
}
