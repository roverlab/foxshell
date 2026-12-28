// Command output is shown inline inside the AI transcript, which is one big
// selectable area. nsgo's Windows selection hit-test uses each Text's full
// layout frame and does not clip that frame to a nested Scroll viewport, so a
// scrollable output box would shadow (and steal selection from) the entries
// below it. Keep every inline excerpt short enough to render without its own
// scroll viewport; the full output stays available through "复制输出".

/** Lines shown before the output is truncated for the compact excerpt. */
export const COMMAND_OUTPUT_PREVIEW_LINES = 7;
/** Character budget for the compact excerpt, bounding a single huge line. */
export const COMMAND_OUTPUT_PREVIEW_CHARS = 280;
/** Longest excerpt shown after the user expands the output inline. */
export const COMMAND_OUTPUT_EXPANDED_LINES = 200;
export const COMMAND_OUTPUT_EXPANDED_CHARS = 20000;

export interface CommandOutputExcerpt {
  /** The part of the output to render, already cut on a character boundary. */
  text: string;
  /** Total non-trailing-empty lines of the output. */
  totalLines: number;
  /** Lines that made it (at least partly) into the excerpt. */
  shownLines: number;
  /** Whole lines left out of the excerpt. */
  omittedLines: number;
  /** Whether anything of the output is left out. */
  truncated: boolean;
}

// normalizeOutputLines splits on any line ending and drops only trailing blank
// lines, which would otherwise render as an empty tail or inflate the count.
function normalizeOutputLines(output: string): string[] {
  const lines = output.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

// clipLine cuts line to at most max characters without splitting a UTF-16
// surrogate pair (those are the code units rendering counts).
function clipLine(line: string, max: number): string {
  if (max <= 0) return "";
  if (line.length <= max) return line;
  let end = max;
  const last = line.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return line.slice(0, end);
}

function takeExcerpt(output: string, maxLines: number, maxChars: number): CommandOutputExcerpt {
  const lines = normalizeOutputLines(output);
  const totalLines = lines.length;
  const shown: string[] = [];
  let used = 0;
  let clipped = false;
  const lineLimit = Math.max(1, maxLines);
  for (let i = 0; i < lines.length && i < lineLimit; i += 1) {
    const line = lines[i];
    const separator = shown.length > 0 ? 1 : 0;
    const room = maxChars - used - separator;
    if (room <= 0) {
      clipped = true;
      break;
    }
    if (line.length > room) {
      const piece = clipLine(line, room);
      if (piece !== "") {
        shown.push(piece);
        used += separator + piece.length;
      }
      clipped = true;
      break;
    }
    shown.push(line);
    used += separator + line.length;
  }
  const omittedLines = Math.max(0, totalLines - shown.length);
  return {
    text: shown.join("\n"),
    totalLines,
    shownLines: shown.length,
    omittedLines,
    truncated: clipped || omittedLines > 0,
  };
}

/** Compact excerpt shown when a command card is expanded. */
export function commandOutputPreview(output: string): CommandOutputExcerpt {
  return takeExcerpt(output, COMMAND_OUTPUT_PREVIEW_LINES, COMMAND_OUTPUT_PREVIEW_CHARS);
}

/** Larger excerpt shown after the user asks to expand the output inline. */
export function commandOutputExpanded(output: string): CommandOutputExcerpt {
  return takeExcerpt(output, COMMAND_OUTPUT_EXPANDED_LINES, COMMAND_OUTPUT_EXPANDED_CHARS);
}
