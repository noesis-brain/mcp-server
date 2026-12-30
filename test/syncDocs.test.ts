import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The texts that tell Claude Code how to resolve a sync conflict (TCK-1996 AC10). Since INC-4b the
 * local file holds a merge draft and `resolved: true` merges against the whole cloud text, so a
 * text that says "write the merged text" (the whole file from the hunks) would push every cloud
 * change outside the hunks as a deletion.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(HERE, '..', rel), 'utf8').replace(/\s+/g, ' ');
const SKILL = read('skill-templates/noesis-sync.md');
const BLOCK = read('templates/claude-md-block.md');
const README = read('README.md');
const PKG = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8')) as { version: string };

describe('noesis-sync.md Step 4: resolving a conflict', () => {
  it('says the local file holds the merge draft, and to edit only the hunks', () => {
    expect(SKILL).toContain('It also writes a merge draft into the local file: every change that merged from both sides, with your LOCAL text in each conflicting hunk.');
    expect(SKILL).toContain('Edit only the conflicting hunks in the local file.');
    expect(SKILL).toContain('Do not rewrite the rest of the file: a cloud change that is missing from the file is pushed as a deletion.');
  });

  it('says what keep-local and keep-cloud mean for a hunk, not for the whole file', () => {
    expect(SKILL).toContain('For `keep-local`, leave the hunk as it is. For `keep-cloud`, replace the hunk\'s text with its CLOUD text.');
    expect(SKILL).not.toContain('For `keep-cloud`, write the CLOUD text.');
  });

  it('covers the whole-file conflict, which has no draft', () => {
    expect(SKILL).toContain('A whole-file conflict (no saved base text) has no draft: write the whole merged note, starting from the full CLOUD text (`mcp__noesis__get_note`) with your local changes applied.');
  });

  it('names resolved: true, the error case, and never curl', () => {
    expect(SKILL).toContain('Call `mcp__noesis__sync_notes(files: ["<absolute path>"], resolved: true)`.');
    expect(SKILL).toContain('If it returns an error (for example "merge push failed" after a concurrent change), the record is kept: run it with `resolved: true` again.');
    expect(SKILL).toContain('Always use `resolved: true` for a resolved file.');
    expect(SKILL).not.toMatch(/curl[^.]*clear-conflict[^.]*\(via/);
    expect(SKILL).not.toContain('POST /api/mcp/notes/:id/clear-conflict');
  });
});

describe('the CLAUDE.md block and the changelog', () => {
  it('the block names the merge draft and resolved: true', () => {
    expect(BLOCK).toContain('for a conflict that remains, the local file gets a merge draft: edit its conflicting hunks, then call `sync_notes(files, resolved: true)`');
  });

  it('the README keeps the changelog section of 2.29.0', () => {
    expect(README).toContain('### Sentence merge and resolved conflicts (2.29.0)');
  });

  it('the README has a changelog section for the package version', () => {
    const version = PKG.version.replace(/\./g, '\\.');
    // read() joins the README into one line, so the heading is matched without line anchors.
    expect(README).toMatch(new RegExp(`### [^#()]+ \\(${version}\\)`));
  });
});
