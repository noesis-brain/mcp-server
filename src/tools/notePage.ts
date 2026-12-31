/**
 * The text of a note's page, as the Noesis web app draws it (TCK-2185).
 *
 * It runs the same library steps as the web app's renderer: the Markdown tree, then HTML
 * (mdast-util-to-hast), then the raw HTML read as a browser reads it (hast-util-raw). So what the page
 * leaves out is left out here too, such as a table cell with no column or the text after an unclosed
 * `<select>`. The text is collected as the web app collects it (src/frontend/src/lib/domTextWalker.ts).
 */
import { toHast } from 'mdast-util-to-hast';
import { raw } from 'hast-util-raw';

export interface MdNode {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean;
  checked?: boolean | null;
  children?: MdNode[];
  position?: { start: { offset?: number } };
}

interface HtmlNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: { className?: unknown; href?: unknown };
  children?: HtmlNode[];
}

export interface Page {
  text: string;
  /** For each character of `text`, the number of the paragraph, table or other block that draws it. */
  block: number[];
}

/** Elements that the page removes with their text (noesisSanitize.ts, STRIP_ENTIRELY of the web app). */
const REMOVED_WITH_TEXT = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'noscript', 'select', 'option', 'optgroup', 'datalist',
  'fieldset', 'legend', 'textarea', 'button', 'template',
]);
/** Elements whose text stands on its own, apart from the text before and after. */
const BLOCKS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'pre', 'table', 'blockquote', 'details', 'summary',
  'div', 'section', 'hr', 'dl', 'dt', 'dd',
]);
/**
 * The web app's clean-up drops a stray `<input>`, and a `<use>` that points outside the note, with what is
 * in them (noesisSanitize.ts, rehypeStripOrphanedElements). In SVG such a tag can hold the words that
 * follow it. The `<input>` of a task box holds nothing, so every `<input>` can be left out here.
 */
function isOrphan(node: HtmlNode, tag: string): boolean {
  if (tag === 'input') return true;
  return tag === 'use' && !String(node.properties?.href ?? '').trim().startsWith('#');
}
/** The page keeps no space that stands alone between the parts of a table. */
const TABLE_PARTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr']);
/** The web app shows `[/] ` at the start of a list item as a partly-done box, not as text (partialTaskMarkdown.ts). */
const PARTIAL_BOX = /^\[\/\]\s(?=\s*\S)/;

/**
 * Turns `[/] ` at the start of a list item into a box, as the web app does, and returns the undo of it.
 * The box is a real `<input>`, which changes how the raw HTML after it is read. `marks` may stand inside.
 */
function drawPartialBoxes(root: MdNode, source: string, marks: string): () => void {
  const undo: Array<() => void> = [];
  const box = new RegExp(`^([${marks}]*)\\[\\/\\]([${marks}]*)\\s`);
  const walk = (node: MdNode) => {
    if (node.type === 'list' && !node.ordered) {
      for (const item of node.children ?? []) {
        if (typeof item.checked === 'boolean' || item.children?.[0]?.type !== 'paragraph') continue;
        const first = item.children[0].children?.[0];
        const offset = first?.position?.start.offset;
        if (first?.type !== 'text' || offset === undefined) continue;
        const lineEnd = source.indexOf('\n', offset);
        if (!PARTIAL_BOX.test(source.slice(offset, lineEnd === -1 ? undefined : lineEnd))) continue;
        const { value } = first;
        const { checked } = item;
        first.value = (value ?? '').replace(box, '$1$2');
        item.checked = false;
        undo.push(() => {
          first.value = value;
          item.checked = checked;
        });
      }
    }
    node.children?.forEach(walk);
  };
  walk(root);
  return () => undo.forEach((step) => step());
}

/**
 * The page of a parsed note. `source` is the Markdown that the tree was read from. `marks` are the
 * characters that the caller put into the tree to find its words again.
 */
export function pageOf(root: MdNode, source: string, marks: string): Page {
  const restore = drawPartialBoxes(root, source, marks);
  let tree: HtmlNode;
  try {
    tree = raw(toHast(root as never, { allowDangerousHtml: true }) as never) as unknown as HtmlNode;
  } finally {
    restore();
  }

  let text = '';
  const block: number[] = [];
  let blocks = 0;
  let current = 0;
  const add = (value: string) => {
    text += value;
    for (let i = 0; i < value.length; i++) block.push(current);
  };
  const walk = (node: HtmlNode, inPre: boolean, inTable: boolean, parent: string) => {
    if (node.type === 'text') {
      const value = node.value ?? '';
      if (TABLE_PARTS.has(parent) && !value.trim()) return;
      // The web app reads every line end as one `\n` before it draws the page.
      const lines = value.replace(/\r\n?/g, '\n');
      add(inPre ? lines : lines.replace(/\n/g, ' '));
      return;
    }
    const tag = node.type === 'element' ? (node.tagName ?? '') : '';
    if (REMOVED_WITH_TEXT.has(tag) || isOrphan(node, tag)) return;
    if (tag === 'br') {
      add('\n');
      return;
    }
    // A formula is drawn by its own renderer: its words never run on into the text around it.
    const formula = String(node.properties?.className ?? '').includes('language-math');
    const own = formula || (!inTable && BLOCKS.has(tag));
    if (own) current = ++blocks;
    node.children?.forEach((child) => walk(child, inPre || tag === 'pre', inTable || tag === 'table', tag));
    if (own) current = ++blocks;
  };
  walk(tree, false, false, '');
  return { text, block };
}
