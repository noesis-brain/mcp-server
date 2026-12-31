/**
 * The web app changes a note's Markdown before it draws it (MarkdownRenderer.tsx:
 * convertCodeFencesInDetails, then addIdsToDetailsBlocks), and both change what is on the page. So
 * this module makes the same changes (TCK-2185). The two functions are copied, with their odd cases:
 * for example, a ```` ```c# ```` block inside `<details>` makes text go missing on the page. Parts
 * that change no text, such as the ids and the toggle picture, are left out.
 */

/** ```` ```word ```` blocks inside `<details>` become HTML `<pre>` blocks. */
function convertCodeFencesInDetails(markdown: string): string {
  const lines = markdown.split('\n');
  const result: string[] = [];
  let detailsDepth = 0;
  let inCodeFence = false;
  let codeContent: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('<details')) detailsDepth++;
    else if (trimmed === '</details>') detailsDepth--;

    if (detailsDepth > 0) {
      if (/^```(\w*)$/.test(trimmed) && !inCodeFence) {
        inCodeFence = true;
        codeContent = [];
        continue;
      }
      if (trimmed === '```' && inCodeFence) {
        inCodeFence = false;
        const escaped = codeContent.join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        result.push(`<pre><code>${escaped}</code></pre>`);
        continue;
      }
      if (inCodeFence) {
        codeContent.push(line);
        continue;
      }
    }
    result.push(line);
  }
  return result.join('\n');
}

/** Stands where the web app puts its toggle picture, which holds no text. */
export const ICON = '<span class="toggle-icon"></span>';

/** For each line, whether it is part of a fenced code block (src/shared/codeFences.ts). */
function codeFenceMask(lines: string[]): boolean[] {
  let open = false;
  let fenceChar = '';
  let fenceLength = 0;
  return lines.map((line) => {
    const match = /^(`{3,}|~{3,})(.*)$/.exec(line.trim());
    if (!match) return open;
    if (!open) {
      open = true;
      fenceChar = match[1][0];
      fenceLength = match[1].length;
    } else if (match[1][0] === fenceChar && match[1].length >= fenceLength && match[2].trim() === '') {
      open = false;
    }
    return true;
  });
}

/**
 * The line after a `<details>` line is rewritten to its `<summary>` alone. A heading below it with the
 * same words is left out: the app moves it into the summary, which already holds the words.
 */
function rewriteSummaries(markdown: string): string {
  const lines = markdown.split('\n');
  const inCode = codeFenceMask(lines);
  const result: string[] = [];
  const noStar = (text: string) => text.replace(/⭐\s*/g, '').trim();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const opener = /^<details(\s[^>]*)?>$/.exec(line.trim());
    if (!inCode[i] && opener && !/(?:^|\s)id\s*=/i.test(opener[1] ?? '') && i + 1 < lines.length) {
      const summary = lines[i + 1].match(/<summary>(.+?)<\/summary>/);
      if (summary) {
        const words = noStar(summary[1].trim().replace(/<[^>]+>/g, ''));
        let headingAt = -1;
        for (let j = i + 2; j < lines.length && j <= i + 3; j++) {
          const probe = lines[j].trim();
          if (probe === '') continue;
          const heading = /^#{1,6}\s+(.+)$/.exec(probe);
          if (heading && noStar(heading[1].trim()) === words) headingAt = j;
          break;
        }
        const indent = line.match(/^\s*/)?.[0] ?? '';
        result.push(line, `${indent}<summary>${ICON}${summary[1]}</summary>`);
        i = headingAt >= 0 ? headingAt : i + 1;
        continue;
      }
    }
    result.push(line);
  }
  return result.join('\n');
}

/** The Markdown that the web app draws for this body of a note. Every line end is one `\n`. */
export function rewrittenBody(body: string): string {
  return rewriteSummaries(convertCodeFencesInDetails(body.replace(/\r\n?/g, '\n')));
}
