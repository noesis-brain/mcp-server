/**
 * The skill /noesis-ticket: two sections are pinned word for word, because one changed word there makes a session take a
 * plan as approved, or end its turn while the owner still waits (TCK-2074), or change a tag that nobody named (TCK-2095).
 * A deliberate change of the text changes test/fixtures/ticket-skill-sections.md too. Until TCK-2152 a private repository
 * held these pins.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const read = (...p: string[]) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const TICKET = read('skill-templates', 'noesis-ticket.md');
const HOOK = read('scripts', 'noesis-ticket-session.mjs');
/** From a heading to the next one of the same or a higher level. */
function section(heading: string): string {
  const lines = TICKET.split('\n');
  const from = lines.indexOf(heading);
  expect(from, heading).toBeGreaterThan(-1);
  const level = /^#+/.exec(heading)![0].length;
  const to = lines.findIndex((l, i) => i > from && /^#+ /.test(l) && /^#+/.exec(l)![0].length <= level);
  return lines.slice(from, to < 0 ? undefined : to).join('\n');
}

describe('/noesis-ticket', () => {
  it('the pinned sections are word for word the fixture', () => {
    expect(['## While your question or plan waits', '### `list [<tag>]`'].map(section).join('\n')).toBe(read('test', 'fixtures', 'ticket-skill-sections.md'));
  });

  it('quotes the openings that the hook writes, so a session recognises them', () => {
    const waits = section('## While your question or plan waits');
    for (const opening of ['[chief] The owner wrote to you', 'Ask the same thing once more']) {
      expect(waits).toContain(opening);
      expect(HOOK).toContain(opening);
    }
    // "go on with that answer" stands only at a question that the owner answered in the terminal.
    expect(waits.split('go on with that answer')).toHaveLength(2);
  });

  it('the session posts the user\'s new input itself, and the hook never does (TCK-2000)', () => {
    const bullet = TICKET.split('\n').find((l) => l.startsWith('- **New input on delivered work (TCK-2000).**')) ?? '';
    for (const part of ['`ready_to_merge` or `iterating`', "post the user's request on the ticket with `backlog_post_message` (their own words, with the English corrected)", 'set the ticket to `iterating`', 'The ticket hook reminds you.']) expect(bullet, part).toContain(part);
    expect(bullet).not.toMatch(/hook posts|posts it for you|posted automatically/i);
  });

  it('names the tag in its argument hint', () => {
    expect(TICKET).toMatch(/^argument-hint: .* \| list \[<tag>\]"?$/m);
  });

  it('names no older text about waiting tickets (TCK-2136)', () => {
    expect(TICKET).not.toMatch(/the ticket hook lists every ticket|comes back at a session start|every `Waiting` question|a session start lists every ticket/);
  });
});
