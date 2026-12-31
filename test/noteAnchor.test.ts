/**
 * TCK-2185 — the anchor of quoted words: what it refuses, and the values it stores. That each anchor
 * lands on its words in the reading view is checked in the Noesis repository
 * (src/frontend/src/lib/__tests__/toolNoteAnchors.test.ts), with the web app's own resolver.
 */
import { describe, it, expect } from 'vitest';
import { bodyOffset, extractBlocks, findAnchor, findBlockIndex, hashBlock, noteSegments, paragraphHashes } from '../src/tools/noteAnchor.js';

const NOTE = [
  '---',
  'title: Secret words',
  '---',
  '# The page title',
  '',
  'Alpha beta gamma.',
  '',
  '```js',
  'const fenced = 1;',
  '```',
  '',
  '$$',
  'mathblock',
  '$$',
  '',
  '<details><summary>rawsummary</summary></details>',
  '',
  'See ![picturealt](x.png) after, and $$x^2$$ inline, and a note[^1] here.',
  '',
  'one line  ',
  'after a hard break',
  '',
  '| Left | Right |',
  '|---|---|',
  '| west | east |',
  '',
  '[^1]: footnotebody',
  '',
].join('\n');

const reason = (quote: string, extra: object = {}) => {
  const r = findAnchor(NOTE, { quote, ...extra });
  return r.ok ? 'ok' : r.reason;
};

describe('findAnchor refuses what a mark cannot sit on', () => {
  it('frontmatter, the title, code, math, raw HTML, a picture and a footnote', () => {
    for (const quote of ['Secret words', 'The page title', 'const fenced', 'mathblock', 'rawsummary', 'picturealt', 'x^2', 'footnotebody']) {
      expect(reason(quote), quote).toBe('not_found');
    }
  });

  it('a quote that runs over two blocks, two cells, a hard break, a picture or a footnote number', () => {
    for (const quote of ['gamma. const', 'west east', 'Left Right', 'one line after', 'See after', 'a note here', 'and inline']) {
      expect(reason(quote), quote).toBe('not_found');
    }
    for (const quote of ['Alpha beta gamma.', 'west', 'after a hard break', 'after, and', 'inline, and a note']) {
      expect(reason(quote), quote).toBe('ok');
    }
  });

  it('words that an inline tag keeps apart on the page, and text inside a tag that the page removes', () => {
    expect(findAnchor('first<br>second\n', { quote: 'firstsecond' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor('see <script>bad</script> here\n', { quote: 'see bad' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor('see <span style="color:red">red</span> here\n', { quote: 'see red here' })).toMatchObject({ ok: true });
  });

  it('an empty quote and one that is not there', () => {
    expect(reason('   ')).toBe('empty');
    expect(reason('**')).toBe('not_found');
    expect(reason('zebra')).toBe('not_found');
    expect(reason('alpha beta')).toBe('not_found');
  });

  it('a quote with several places, and says what is around each one', () => {
    const r = findAnchor('a cat sat. a cat ran.\n\nno cat here\n', { quote: 'a cat' });
    expect(r).toEqual({ ok: false, reason: 'ambiguous', matches: [{ before: '', after: ' sat. a cat ran.' }, { before: 'a cat sat. ', after: ' ran.' }] });
    expect(findAnchor('a cat sat. a cat ran.\n', { quote: 'a cat', after: 'ran' }).ok).toBe(true);
    expect(findAnchor('a cat sat. a cat ran.\n', { quote: 'a cat', before: 'ran' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor('x '.repeat(20), { quote: 'x' })).toMatchObject({ reason: 'ambiguous', matches: expect.any(Array) });
    expect((findAnchor('x '.repeat(20), { quote: 'x' }) as { matches: unknown[] }).matches).toHaveLength(5);
  });

  it('a copy that the web app could not tell from another one in the same block', () => {
    const table = '| k | v |\n|---|---|\n| a | yes |\n| b | yes |\n';
    expect(findAnchor(table, { quote: 'yes' })).toMatchObject({ ok: false, reason: 'ambiguous' });
    // The same two words in two blocks are told apart by the block number.
    expect(findAnchor('yes\n\nno, yes and no\n', { quote: 'yes', after: 'and' }).ok).toBe(true);
    const list = '- done\n- done\n';
    expect(findAnchor(list, { quote: 'done' })).toMatchObject({ ok: false, reason: 'ambiguous' });
  });
});

describe('the anchor', () => {
  it('has the block number and hash of the web app', () => {
    const r = findAnchor(NOTE, { quote: 'beta' });
    // Blocks of the raw note, split at empty lines: the frontmatter and title are block 0.
    expect(r).toEqual({
      ok: true,
      anchor: {
        anchor_text: 'beta', anchor_prefix: 'Alpha ', anchor_suffix: ' gamma.', block_index: 1, block_hash: '17_Alpha be_a gamma.',
        place: expect.stringMatching(/^[0-9a-f]{16}:6$/),
      },
    });
  });

  it('takes the quote with other white space, and with its Markdown', () => {
    expect(findAnchor('one\ntwo   three\n', { quote: '  one two\tthree ' })).toMatchObject({ ok: true, anchor: { anchor_text: 'one two   three' } });
    expect(findAnchor('a **b** _c_ `d_e` [f](u)\n', { quote: '**b** _c_ `d_e` [f](u)' })).toMatchObject({ ok: true, anchor: { anchor_text: 'b c d_e f' } });
    expect(findAnchor('## Why\n\ntext\n', { quote: '## Why' })).toMatchObject({ ok: true, anchor: { anchor_text: 'Why' } });
    // The quote as it is wins over the quote without Markdown.
    expect(findAnchor('2 ** 3 is eight\n', { quote: '2 ** 3' })).toMatchObject({ ok: true, anchor: { anchor_text: '2 ** 3' } });
  });

  it('keeps at most 120 characters each side and never half of an emoji', () => {
    const long = `${'😀'.repeat(80)}TARGET${'😀'.repeat(80)}\n`;
    const r = findAnchor(long, { quote: 'TARGET' });
    if (!r.ok) throw new Error(r.reason);
    expect(r.anchor.anchor_prefix.length).toBeLessThanOrEqual(120);
    expect(r.anchor.anchor_suffix.length).toBeLessThanOrEqual(120);
    for (const side of [r.anchor.anchor_prefix, r.anchor.anchor_suffix]) expect(side).toMatch(/^(?:😀)+$/u);
    const odd = `${'a'.repeat(5)}😀${'b'.repeat(119)}TARGET${'c'.repeat(119)}😀${'d'.repeat(5)}\n`;
    const o = findAnchor(odd, { quote: 'TARGET' });
    if (!o.ok) throw new Error(o.reason);
    expect(o.anchor.anchor_prefix).toBe('b'.repeat(119));
    expect(o.anchor.anchor_suffix).toBe('c'.repeat(119));
  });

  it('answers for a long note with a common word without splitting it again and again', () => {
    const long = `${'the quick fox. '.repeat(10)}\n\n`.repeat(1500);
    const segments = noteSegments(long);
    const started = Date.now();
    for (let i = 0; i < 20; i++) findAnchor(long, { quote: 'the quick fox', before: 'fox.', after: '. the' }, segments);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('the text next to the words, as the app will find it', () => {
  const sides = (note: string, request: { quote: string; before?: string; after?: string }) => {
    const r = findAnchor(note, request);
    return r.ok ? [r.anchor.anchor_prefix, r.anchor.anchor_suffix] : r.reason;
  };

  it('is a space at the edge of a paragraph, and empty only at the very first and last words', () => {
    const note = 'first words here\n\nsecond one\n\nthe last words\n';
    expect(sides(note, { quote: 'second one' })).toEqual([' ', ' ']);
    expect(sides(note, { quote: 'first' })).toEqual(['', ' words here']);
    expect(sides(note, { quote: 'last words' })).toEqual(['the ', '']);
  });

  it('is the other cells of a table, with nothing between them', () => {
    const note = 'x\n\n| a | b |\n|---|---|\n| c | dee |\n\ny\n';
    expect(sides(note, { quote: 'dee' })).toEqual(['abc', ' ']);
    expect(sides(note, { quote: 'b' })).toEqual(['a', 'cdee']);
  });

  it('refuses a copy that the app would have to guess', () => {
    // The first and the last words of the page, with another copy in the same block: one side is empty.
    expect(sides('cache the cache\n\nmore\n', { quote: 'cache', after: 'the' })).toBe('ambiguous');
    expect(sides('more\n\ncache the cache\n', { quote: 'cache', before: 'the' })).toBe('ambiguous');
    expect(sides('x\n\ncache the cache\n\ny\n', { quote: 'cache', before: 'the' })).toEqual(['cache the ', ' ']);
    // The same words and surroundings twice in one block: two items of a list that read the same way.
    const list = 'x\n\n- say yes now\n- say yes now\n\ny\n';
    expect(sides(list, { quote: 'yes' })).toBe('ambiguous');
    // Two items that differ only further away than the kept text: \`before\` can name one, the app could not.
    const long = `- A ${'x '.repeat(70)}tail here\n- B ${'x '.repeat(70)}tail here\n`;
    expect(sides(`x\n\n${long}\ny\n`, { quote: 'tail', before: `A ${'x '.repeat(70)}` })).toBe('ambiguous');
    // A table cell that the other cells around it tell apart.
    const table = 'x\n\n| yes | no |\n|---|---|\n| yes please | ok |\n\ny\n';
    expect(sides(table, { quote: 'yes', after: 'please' })).toEqual(['yesno', ' pleaseok']);
    // A quote that its block holds once is found by the block, whatever its surroundings look like.
    expect(sides('cache\n\nand more words\n', { quote: 'cache' })).toEqual(['', ' ']);
  });
});

describe('a quote copied from the Markdown', () => {
  const found = (note: string, quote: string) => {
    const r = findAnchor(note, { quote });
    return r.ok ? r.anchor.anchor_text : r.reason;
  };

  it('keeps what a code span holds, so it never moves to another sentence', () => {
    const note = 'Never read `_id` from the client. Always read id from the token.\n';
    expect(findAnchor(note, { quote: 'read `_id`' })).toMatchObject({ ok: true, anchor: { anchor_text: 'read _id', anchor_prefix: 'Never ' } });
    expect(found('The `__init__` method\n', 'The `__init__` method')).toBe('The __init__ method');
    expect(found('Read `__name__` here\n', 'Read `__name__`')).toBe('Read __name__');
    expect(found('A `_logger` here. Pass logger in.\n', '`_logger`')).toBe('_logger');
    expect(found('Spread `**kwargs` on. kwargs too.\n', '`**kwargs`')).toBe('**kwargs');
    // Without backticks the underscores are Markdown for bold, and the page shows the word alone.
    expect(found('call __init__ first\n', '__init__')).toBe('init');
    expect(found('call my__init__ first\n', 'my__init__')).toBe('my__init__');
  });

  it('shows entities, escapes, links and tags as the page does', () => {
    expect(found('Fish &amp; chips\n', 'Fish &amp; chips')).toBe('Fish & chips');
    expect(found('so 5 \\* 3 is 15\n', '5 \\* 3')).toBe('5 * 3');
    expect(found('[Lisp](https://en.wikipedia.org/wiki/Lisp_(language)) today\n', '[Lisp](https://en.wikipedia.org/wiki/Lisp_(language)) today')).toBe('Lisp today');
    expect(found('Read [the guide][g] now.\n\n[g]: https://a.b\n', '[the guide][g] now')).toBe('the guide now');
    expect(found('Read [the guide][g] now.\n\n[g]: https://a.b\n', 'the guide now')).toBe('the guide now');
    expect(found('A <mark>marked</mark> word\n', 'A <mark>marked</mark> word')).toBe('A marked word');
    expect(found('> line of it\n> second line\n', 'line of it\n> second line')).toBe('line of it second line');
  });

  it('takes two amounts of money as text, not as a formula', () => {
    expect(found('it costs $5 and then $10 more\n', '$5 and then $10')).toBe('$5 and then $10');
  });
});

describe('a gap inside a paragraph', () => {
  const sides = (note: string, request: { quote: string; before?: string; after?: string }) => {
    const r = findAnchor(note, request);
    return r.ok ? [r.anchor.anchor_prefix, r.anchor.anchor_suffix] : r.reason;
  };

  it('keeps what the page has there: a line end for a <br>, nothing for a picture, the number of a footnote', () => {
    const br = 'x\n\n**Rule**<br>keys expire daily; the other keys never expire.\n\ny\n';
    expect(sides(br, { quote: 'keys', after: 'expire daily' })).toEqual(['Rule\n', ' expire daily; the other keys never expire.']);
    expect(sides('x\n\nend of one  \ntwo start\n\ny\n', { quote: 'two start' })).toEqual(['end of one\n ', ' ']);
    expect(sides('x\n\nleft![p](u.png)right\n\ny\n', { quote: 'right' })).toEqual(['left', ' ']);
    expect(sides('x\n\nbefore[^1]after\n\n[^1]: n\n\ny\n', { quote: 'after' })).toEqual(['before1', ' ']);
    const table = 'x\n\n| qq | two |\n|---|---|\n| three | four |\n\ny\n';
    expect(sides(table, { quote: 'two' })).toEqual(['qq', 'threefour']);
  });

  it('takes the words and their anchor from the page, also with Windows line ends', () => {
    const r = findAnchor('x\r\n\r\nSecond paragraph to mark\r\nover two lines.\r\n', { quote: 'mark over two' });
    expect(r).toMatchObject({ ok: true, anchor: { anchor_text: 'mark over two', anchor_prefix: 'Second paragraph to ', anchor_suffix: ' lines.' } });
    expect(findAnchor('x\n\nfish &amp;\r\n&amp; chips\n', { quote: '& & chips' })).toMatchObject({ ok: true, anchor: { anchor_text: '& & chips' } });
  });

  it('refuses words that repeat when a side is empty, and takes them when the text around them is once', () => {
    const rest = '\n\nThe cache is warm.\n\nWe clear the cache[^1] at night.\n\nThen the cache fills again.\n\n[^1]: n\n';
    expect(sides('Intro.' + rest, { quote: 'the cache', before: 'clear' })).toEqual(['We clear ', '1 at night.']);
    // The first words of the page have nothing before them: the app would choose among the copies.
    expect(findAnchor('Cache - stores.\n\nCache - clears.\n', { quote: 'Cache', after: '- stores' })).toEqual({ ok: false, reason: 'ambiguous' });
    expect(findAnchor('Cache - stores.\n\nThen it clears.\n', { quote: 'Cache' })).toMatchObject({ ok: true });
  });

  it('counts the copies that the page shows from a footnote, a code block and a raw HTML block', () => {
    // The note of a footnote is at the end of the page: the last words of the body have a copy there.
    expect(sides('Intro[^1] here.\n\nThe end: qq\n\n[^1]: about qq\n', { quote: 'qq' })).toEqual(['The end: ', ' ']);
    const paragraph = 'a qq b\n\nmore\n\n';
    expect(sides(paragraph, { quote: 'qq' })).toEqual(['a ', ' b']);
    for (const other of ['```\na qq b\n```\n', '<div>a qq b</div>\n']) {
      expect(findAnchor(paragraph + other, { quote: 'qq' }), other).toMatchObject({ ok: false, reason: 'ambiguous' });
    }
    // The words of a tag's attribute are not on the page: they do not count there.
    expect(findAnchor(`${paragraph}<div data-x="a qq b"></div>\n`, { quote: 'qq' })).toMatchObject({ ok: true });
  });

  it('counts a copy that runs from one block into the next, and two copies that overlap', () => {
    const across = '| h | k |\n|---|---|\n| x | a b |\n\n```\nresults\n```\n\na b results\n';
    expect(findAnchor(across, { quote: 'a b results' })).toMatchObject({ ok: false, reason: 'ambiguous' });
    expect(findAnchor('- aa aa\n- aa\n', { quote: 'aa aa' })).toMatchObject({ ok: false, reason: 'ambiguous' });
    expect(findAnchor('x go go go y\n', { quote: 'go go' })).toMatchObject({ ok: false, reason: 'ambiguous' });
  });

  it('counts a copy that the app reads across two items of a list', () => {
    // The third item holds "bold &", and so do the first two items read together.
    expect(findAnchor('- bold\n- &\n  - **bold** &\n', { quote: 'bold &' })).toMatchObject({ ok: false, reason: 'ambiguous' });
  });

  it('leaves out an element that the page removes with its text', () => {
    const note = 'Press <button>here</button> to go on.\n';
    expect(findAnchor(note, { quote: 'here' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor(note, { quote: 'Press  to go' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor(note, { quote: 'to go on' })).toMatchObject({ ok: true });
    const nested = 'x <object><object>inner</object> hidden</object> shown\n';
    expect(findAnchor(nested, { quote: 'hidden' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor(nested, { quote: 'shown' })).toMatchObject({ ok: true });
  });

  it('refuses words that the page does not draw, in a table and after a tag that is never closed', () => {
    const gone = { ok: false, reason: 'not_found' };
    // The header has two columns, so the page leaves out a third cell, also one that a pipe in code makes.
    expect(findAnchor('The hidden word list.\n\n| Command | What |\n|---|---|\n| ls | lists | hidden words here |\n', { quote: 'hidden words here' })).toEqual(gone);
    expect(findAnchor('The counts differ.\n\n| Command | What it does |\n|---|---|\n| `ls | wc -l` | counts the files |\n', { quote: 'counts the files' })).toEqual(gone);
    for (const tag of ['<select>', '<select/>', '<button/>']) {
      const note = `The pay button fails.\n\nUse the ${tag} element.\n\nThe pay button works later today.\n`;
      expect(findAnchor(note, { quote: 'pay button works later' }), tag).toEqual(gone);
      expect(findAnchor(note, { quote: 'Use the' }), tag).toMatchObject({ ok: true });
    }
    expect(findAnchor('The first words stay.\n\n<button>\n\nThe first hidden words.\n\n</button>\n\nend\n', { quote: 'first hidden words' })).toEqual(gone);
  });

  it('refuses words that the web app loses when it rewrites code blocks inside <details>', () => {
    const inside = (fence: string) =>
      `Restart the job first.\n\n<details>\n<summary>Code</summary>\n\n${fence}\nvar a = 1;\n\`\`\`\n\nRestart the job after the build.\n\n</details>\n`;
    for (const fence of ['```c#', '``` json', '```shell-session']) {
      expect(findAnchor(inside(fence), { quote: 'Restart the job after' }), fence).toEqual({ ok: false, reason: 'not_found' });
      expect(findAnchor(inside(fence), { quote: 'Restart the job first' }), fence).toMatchObject({ ok: true });
    }
    // A plain word after the fence is read well, and then nothing is lost.
    expect(findAnchor(inside('```csharp'), { quote: 'Restart the job after' })).toMatchObject({ ok: true });
    // `<details>` and `</details>` on one line leave the app inside: a later such fence loses the rest.
    const oneLine = '<details><summary>x</summary>y</details>\n\n```c#\nvar a = 1;\n```\n\nRestart the job after the build.\n';
    expect(findAnchor(oneLine, { quote: 'Restart the job after' })).toEqual({ ok: false, reason: 'not_found' });
    const inCode = 'First words here.\n\n```html\n<details>\n```\n\n```\nx\n```\n\nLast words here.\n';
    expect(findAnchor(inCode, { quote: 'Last words' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor(inCode, { quote: 'First words' })).toMatchObject({ ok: true });
  });

  it('follows the rewrite of a <summary> line and the heading that moves into it', () => {
    const note = 'Intro.\n\n<details>\n<summary>Plan</summary>\n\n## Plan\n\nThe plan is short.\n\n</details>\n';
    // The heading is drawn once, inside the summary: the words of the paragraph below stay.
    expect(findAnchor(note, { quote: 'plan is short' })).toMatchObject({ ok: true });
    // Unmoved, the heading would be a second copy of the word beside the summary: the pages differ there.
    expect(findAnchor(note, { quote: 'Plan' })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('counts the copies that only the rewritten page shows', () => {
    // Between two fences that the app reads badly, a link turns into text, and its address with it.
    const note =
      '<details>\n<summary>s</summary>\n\n```c#\nx\n```\n\nsee [docs](https://x.io/qq) now\n\n```c#\ny\n```\n\n</details>\n\nthe end qq\n';
    expect(findAnchor(note, { quote: 'qq' })).toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('reads a `</details>` that does not stand alone, and code inside <details>, as the app does', () => {
    // Not alone on its line, the closing tag does not count for the app: the later fence loses the rest.
    const inline = '<details>\n<summary>s</summary>\n\nbody </details>\n\n```c#\nv\n```\n\nlast words\n';
    expect(findAnchor(inline, { quote: 'last words' })).toEqual({ ok: false, reason: 'not_found' });
    // A tag in the code of a fence that the app turns into HTML stays text there.
    const code = '<details>\n<summary>s</summary>\n\n```js\nconst a = "<select>";\n```\n\nlast words\n\n</details>\n';
    expect(findAnchor(code, { quote: 'last words' })).toMatchObject({ ok: true });
  });

  it('rewrites a <summary> line only where the app does: not in code, and not under an id', () => {
    const fenced = '~~~\n<details>\n<summary>x</summary>\n~~~\n\nlast words\n';
    expect(findAnchor(fenced, { quote: 'last words' })).toMatchObject({ ok: true });
    const plan = (tag: string) => `${tag}\n<summary>Plan</summary>\n\n## \u2b50 Plan\n\nbody\n\n</details>\n`;
    expect(findAnchor(plan('<details id="a">'), { quote: '\u2b50 Plan' })).toMatchObject({ ok: true });
    // Without an id the app moves the heading into the summary, and the star goes.
    expect(findAnchor(plan('<details>'), { quote: '\u2b50 Plan' })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('tells code blocks apart as the app does: a longer fence, another sign, and a fence with a language', () => {
    const tail = '\n\n<details>\n<summary>x</summary> gone words\n\nbody\n\n</details>\n';
    for (const fences of ['````\n```\n````', '~~~\n```\n~~~', '```\n```python\n```']) {
      expect(findAnchor(fences + tail, { quote: 'gone words' }), fences).toEqual({ ok: false, reason: 'not_found' });
    }
  });

  it('takes no words when the markup that the app adds shows as text', () => {
    // The unclosed <style> turns the rest into text, the app's own toggle picture too.
    const note = 'Read this line.\n\n> <style> <svg>\n\n<details>\n<summary>More</summary>\n\nbody\n\n</details>\n\nlast line\n';
    expect(findAnchor(note, { quote: 'Read this line' })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('leaves out an input or a use that the page cleans away, with the words inside it', () => {
    // In SVG these tags hold what follows them. The page drops them.
    expect(findAnchor('a <svg> <input> inside words\n', { quote: 'inside words' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor('a <svg> <use href="x.svg"> inside words\n', { quote: 'inside words' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor('a <svg> <use href="#dot"> inside words\n', { quote: 'inside words' })).toMatchObject({ ok: true });
  });

  it('draws the box of a partly done task, which closes an open <select> as in the web app', () => {
    const note = '- [ ] <select> one\n- [/] two words\n';
    expect(findAnchor(note, { quote: 'two words' })).toMatchObject({ ok: true });
    expect(findAnchor('- [ ] <select> one\n- two words\n', { quote: 'two words' })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('gives one place to a paragraph however its lines are wrapped or ended', () => {
    const at = (note: string) => {
      const r = findAnchor(note, { quote: 'word here' });
      return r.ok ? r.anchor.place : r.reason;
    };
    expect(at('keep the\nword here\n')).toBe(at('keep the word here\n'));
    expect(at('keep the\r\nword here\r\n')).toBe(at('keep the word here\n'));
  });

  it('reads each quote on the same tree: a partly done box is put back after each look', () => {
    const note = '- [/] review it\n- ship it later\n';
    const segments = noteSegments(note);
    const first = findAnchor(note, { quote: 'review it' }, segments);
    expect(first).toMatchObject({ ok: true });
    expect(findAnchor(note, { quote: 'review it' }, segments)).toEqual(first);
  });

  it('keeps a formula apart from the words around it, and the cells of a raw HTML table together', () => {
    const r = findAnchor('x\n\nbefore $$a$$ after words\n\ny\n', { quote: 'words' });
    expect(r).toMatchObject({ ok: true, anchor: { anchor_prefix: ' after ', anchor_suffix: ' ' } });
    // The page keeps no space between the two cells, so they read "qq": a second copy of the last words.
    const table = '<table>\n<tr>\n<td>q</td>\n<td>q</td>\n</tr>\n</table>\n\nqq\n';
    expect(findAnchor(table, { quote: 'qq' })).toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('keeps the text after a closing tag that closes nothing, and around an element that draws itself', () => {
    expect(findAnchor('a </button> b and more\n', { quote: 'b and more' })).toMatchObject({ ok: true });
    expect(findAnchor('before <input> after here\n', { quote: 'after here' })).toMatchObject({ ok: true });
    // The page drops this box, so the words on its two sides are next to each other there.
    expect(findAnchor('before <input> after here\n', { quote: 'before after' })).toMatchObject({ ok: true, anchor: { anchor_text: 'before  after' } });
  });

  it('does not take the box of a partly done task for text', () => {
    expect(findAnchor('- [/] review it\n', { quote: 'review it' })).toMatchObject({ ok: true, anchor: { anchor_prefix: ' ' } });
    expect(findAnchor('- [/] review it\n', { quote: '[/] review' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor('a [/] review\n', { quote: '[/] review' })).toMatchObject({ ok: true });
    // Only the first words of the item are a box: not a second paragraph, and not the words after a <br>.
    expect(findAnchor('- one\n\n  [/] two\n', { quote: '[/] two' })).toMatchObject({ ok: true });
    expect(findAnchor('- one<br>[/] two\n', { quote: '[/] two' })).toMatchObject({ ok: true });
    expect(findAnchor('1. [/] first\n', { quote: '[/] first' })).toMatchObject({ ok: true });
    expect(findAnchor('- [/] <button>x</button> the rest\n', { quote: '[/]' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor('- [/] **now** review\n', { quote: '[/] now' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor('- [/] \n', { quote: '[/]' })).toMatchObject({ ok: true });
  });
});

describe('the place', () => {
  const place = (note: string, request: { quote: string; before?: string; after?: string }) => {
    const r = findAnchor(note, request);
    if (!r.ok) throw new Error(r.reason);
    return r.anchor.place;
  };

  it('stays when other paragraphs change, and tells two starts of one paragraph apart', () => {
    const paragraph = 'The quick fox saw the quick dog.';
    const first = place(`# T\n\n${paragraph}\n`, { quote: 'quick', before: 'The' });
    expect(place(`# T\n\nA new line.\n\n${paragraph}\n\nMore.\n`, { quote: 'quick', before: 'The' })).toBe(first);
    const second = place(`# T\n\n${paragraph}\n`, { quote: 'quick', before: 'saw the' });
    expect(second.split(':')).toEqual([first.split(':')[0], '22']);
  });

  it('has its paragraph in the list of the note, once for each text', () => {
    const note = '- same\n- same\n- other\n\n```\ncode\n```\n';
    const list = paragraphHashes(noteSegments(note));
    expect(list).toHaveLength(2);
    expect(list).toContain(place(note, { quote: 'other' }).split(':')[0]);
  });

  it('differs for two paragraphs, and after the paragraph was edited', () => {
    const a = place('x\n\nCache - stores.\n\nCache - clears.\n', { quote: 'Cache', after: '- stores' });
    const b = place('x\n\nCache - stores.\n\nCache - clears.\n', { quote: 'Cache', after: '- clears' });
    expect(a.split(':')[0]).not.toBe(b.split(':')[0]);
    expect(place('Cache - stores all.\n', { quote: 'Cache' })).not.toBe(a);
  });
});

describe('the block functions are those of the web app', () => {
  it('splits at empty lines and finds the block of a place', () => {
    const text = '# t\n\n\n\nfirst\nstill first\n\nsecond\n';
    expect(extractBlocks(text)).toEqual(['# t', 'first\nstill first', 'second\n']);
    expect(findBlockIndex(text, 0)).toBe(0);
    expect(findBlockIndex(text, text.indexOf('still'))).toBe(1);
    expect(findBlockIndex(text, text.indexOf('second'))).toBe(2);
    expect(findBlockIndex(text, 3)).toBe(2);
    expect(findBlockIndex(text, 999)).toBe(2);
    expect(hashBlock('  a   long   piece of text  ')).toBe('20_a long p_ of text');
    // After several empty lines the walk finds where the next block really starts, as the web app's does.
    const gaps = 'a\n\n\n\n\n\n\n\nbbbbbbbbbb\n\nc';
    expect(findBlockIndex(gaps, gaps.indexOf('bbbbbbbbbb') + 9)).toBe(1);
  });

  it('takes no quote from the title of a note with CRLF line ends', () => {
    expect(findAnchor('# T title\r\n\r\nbody\r\n', { quote: 'T title' })).toEqual({ ok: false, reason: 'not_found' });
    expect(findAnchor('# T title\r\n\r\nbody\r\n', { quote: 'body' })).toMatchObject({ ok: true });
  });

  it('finds where the drawn body begins', () => {
    expect(bodyOffset('plain')).toBe(0);
    expect(bodyOffset('# T\n\nbody')).toBe('# T\n\n'.length);
    expect(bodyOffset('---\na: 1\n---\n# T\n\nbody')).toBe('---\na: 1\n---\n# T\n\n'.length);
    expect(bodyOffset('---\r\na: 1\r\n---\r\nbody')).toBe('---\r\na: 1\r\n---\r\n'.length);
    // A separator line at the start is not frontmatter.
    expect(bodyOffset('---\n\ntext\n---\n')).toBe(0);
    expect(bodyOffset('## Not a title\n')).toBe(0);
  });
});
