/**
 * TCK-2152: `noesis-mcp setup` installs the rule files and tools of the skills in ~/.claude/noesis/, and it never
 * touches the user's own folder there, `local/`. scripts/skill-files.mjs does the work; setup.ts calls it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// @ts-expect-error a plain script without types
import { fillTemplate, installFiles, isInstalledFrom, isOurPath, listFiles } from '../scripts/skill-files.mjs';

const PKG = path.resolve(__dirname, '..');
type Row = { name: string; action: string; path: string };

/** Every file below `dir` with its text, as {relative path: text}. */
const tree = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p); else out[p] = fs.readFileSync(path.join(dir, p), 'utf8');
    }
  };
  if (fs.existsSync(dir)) walk('');
  return out;
};

describe('installFiles', () => {
  let root: string;
  let packageRoot: string;
  let claudeDir: string;
  const source = (rel: string, text: string) => {
    const f = path.join(packageRoot, 'skill-templates', 'files', rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  const live = (rel: string, text: string) => {
    const f = path.join(claudeDir, 'noesis', rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  const drop = (rel: string) => fs.rmSync(path.join(packageRoot, 'skill-templates', 'files', rel));
  const run = (dryRun = false) => (installFiles({ packageRoot, claudeDir, dryRun }) as Row[]).map((r) => [r.name, r.action]);
  const installed = () => { const t = tree(path.join(claudeDir, 'noesis')); delete t['.installed.json']; return t; };
  const manifest = () => Object.keys(JSON.parse(fs.readFileSync(path.join(claudeDir, 'noesis', '.installed.json'), 'utf8')).files);

  beforeEach(() => {
    // A folder with a space, a quote and a dollar sign, as a home folder can have.
    root = fs.mkdtempSync(path.join(os.tmpdir(), "noesis files' $& "));
    packageRoot = path.join(root, 'package');
    claudeDir = path.join(root, 'home', '.claude');
    source('note-rules.md', 'rules 1\n');
    source('tools/note-check.mjs', '// check 1\n');
    source('teach/simple.md', 'simple 1\n');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('creates each file, then says unchanged, then updates only the changed one', () => {
    expect(run()).toEqual([['note-rules.md', 'created'], ['teach/simple.md', 'created'], ['tools/note-check.mjs', 'created']]);
    expect(installed()).toEqual({ 'note-rules.md': 'rules 1\n', 'teach/simple.md': 'simple 1\n', 'tools/note-check.mjs': '// check 1\n' });
    expect(run().map((r) => r[1])).toEqual(['unchanged', 'unchanged', 'unchanged']);
    source('note-rules.md', 'rules 2\n');
    expect(run()).toEqual([['note-rules.md', 'updated'], ['teach/simple.md', 'unchanged'], ['tools/note-check.mjs', 'unchanged']]);
    expect(installed()['note-rules.md']).toBe('rules 2\n');
  });

  it('removes a file that an earlier setup installed and the package has no more, with its empty folder', () => {
    run();
    drop('teach/simple.md');
    expect(run()).toContainEqual(['teach/simple.md', 'removed']);
    expect(Object.keys(installed())).toEqual(['note-rules.md', 'tools/note-check.mjs']);
    expect(fs.existsSync(path.join(claudeDir, 'noesis', 'teach'))).toBe(false);
    expect(manifest()).toEqual(['note-rules.md', 'tools/note-check.mjs']);
    expect(run().map((r) => r[0])).not.toContain('teach/simple.md');
  });

  it('keeps an old file that somebody changed, and says so', () => {
    run();
    live('teach/simple.md', 'my own text\n');
    drop('teach/simple.md');
    expect(run()).toContainEqual(['teach/simple.md', 'kept']);
    expect(installed()['teach/simple.md']).toBe('my own text\n');
  });

  it('never removes a file that it did not install', () => {
    live('mine.md', 'mine\n');
    live('teach/mine.md', 'mine too\n');
    run();
    drop('teach/simple.md');
    run();
    expect(installed()).toMatchObject({ 'mine.md': 'mine\n', 'teach/mine.md': 'mine too\n' });
  });

  it('never touches local/, also when the saved list names it or a path outside the folder', () => {
    run();
    live('local/noesis-sync.md', 'my rules\n');
    fs.writeFileSync(path.join(claudeDir, 'CLAUDE.md'), 'my file\n');
    const sha = (text: string) => { source('probe', text); run(); const h = JSON.parse(fs.readFileSync(path.join(claudeDir, 'noesis', '.installed.json'), 'utf8')).files.probe; drop('probe'); return h; };
    const hashes = { mine: sha('my rules\n'), claude: sha('my file\n') };
    live('.installed.json', JSON.stringify({ files: {
      'local/noesis-sync.md': hashes.mine, 'LOCAL/noesis-sync.md': hashes.mine, 'teach/../local/noesis-sync.md': hashes.mine,
      '../CLAUDE.md': hashes.claude, [path.join(claudeDir, 'CLAUDE.md')]: hashes.claude,
    } }));
    run();
    expect(installed()['local/noesis-sync.md']).toBe('my rules\n');
    expect(fs.readFileSync(path.join(claudeDir, 'CLAUDE.md'), 'utf8')).toBe('my file\n');
  });

  it('refuses a package that holds a local/ folder, before it writes there', () => {
    source('local/noesis-sync.md', 'package text\n');
    expect(() => run()).toThrow('local/ belongs to the user');
    expect(installed()['local/noesis-sync.md']).toBeUndefined();
  });

  it('a preview writes nothing and still says what would happen', () => {
    expect(run(true).map((r) => r[1])).toEqual(['created', 'created', 'created']);
    expect(fs.existsSync(path.join(claudeDir, 'noesis'))).toBe(false);
    run();
    source('note-rules.md', 'rules 2\n');
    drop('teach/simple.md');
    const before = tree(path.join(claudeDir, 'noesis'));
    expect(run(true)).toEqual([['teach/simple.md', 'removed'], ['note-rules.md', 'updated'], ['tools/note-check.mjs', 'unchanged']]);
    expect(tree(path.join(claudeDir, 'noesis'))).toEqual(before);
  });

  it('works on with a broken saved list: nothing is known to be its own, so nothing is removed', () => {
    run();
    for (const broken of ['{', 'null', '{"files":[]}', '{"files":{"note-rules.md":7}}']) {
      live('.installed.json', broken);
      expect(run().map((r) => r[1])).toEqual(['unchanged', 'unchanged', 'unchanged']);
      expect(manifest()).toHaveLength(3);
    }
  });

  it('removes an old file also when an update came between, and works on when the user has deleted it already', () => {
    run();
    source('teach/simple.md', 'simple 2\n');
    run();
    drop('teach/simple.md');
    expect(run()).toContainEqual(['teach/simple.md', 'removed']);
    drop('note-rules.md');
    fs.rmSync(path.join(claudeDir, 'noesis', 'note-rules.md'));
    expect(run()).toEqual([['tools/note-check.mjs', 'unchanged']]);
  });

  it('keeps the file when only the case of its name changes, also on a disk that ignores case', () => {
    run();
    drop('note-rules.md');
    drop('tools/note-check.mjs');
    fs.rmSync(path.join(packageRoot, 'skill-templates', 'files', 'tools'), { recursive: true });
    source('Note-Rules.md', 'rules 1\n');
    source('Tools/note-check.mjs', '// check 2\n');
    live('note-rules.md', 'changed by the user\n');
    const rows = [['Note-Rules.md', 'created'], ['Tools/note-check.mjs', 'created'], ['note-rules.md', 'removed'], ['teach/simple.md', 'unchanged'], ['tools/note-check.mjs', 'removed']];
    expect(run(true).sort()).toEqual(rows);
    expect(run().sort()).toEqual(rows);
    expect(installed()).toEqual({ 'Note-Rules.md': 'rules 1\n', 'Tools/note-check.mjs': '// check 2\n', 'teach/simple.md': 'simple 1\n' });
    expect(run().map((r) => r[1])).toEqual(['unchanged', 'unchanged', 'unchanged']);
  });

  it('never writes or removes through a link, which could lead into local/', () => {
    live('local/my-rules.md', 'my rules\n');
    live('local/tools/note-check.mjs', '// my check\n');
    const at = (p: string) => path.join(claudeDir, 'noesis', p);
    fs.symlinkSync(at('local/my-rules.md'), at('note-rules.md'));
    fs.symlinkSync(at('local/tools'), at('tools'));
    const mine = () => ['local/my-rules.md', 'local/tools/note-check.mjs'].map((f) => fs.readFileSync(at(f), 'utf8'));
    expect(run(true).map((r) => r[1])).toEqual(['created', 'created', 'created']);
    expect(fs.lstatSync(at('tools')).isSymbolicLink()).toBe(true);
    run();
    expect(mine()).toEqual(['my rules\n', '// my check\n']);
    expect([fs.lstatSync(at('note-rules.md')).isFile(), fs.lstatSync(at('tools')).isDirectory()]).toEqual([true, true]);
    expect(installed()['tools/note-check.mjs']).toBe('// check 1\n');
    // The user puts the links back, and the next package has these files no more.
    source('tools/note-check.mjs', '// my check\n');
    run();
    fs.rmSync(at('tools'), { recursive: true });
    fs.symlinkSync(at('local/tools'), at('tools'));
    drop('tools/note-check.mjs');
    run();
    expect(mine()).toEqual(['my rules\n', '// my check\n']);
  });

  it.each(['deep', 'deep/a'])('does the same with a link at %s, two folders above a file', (link) => {
    const at = (p: string) => path.join(claudeDir, 'noesis', p);
    const mine = `local/${link}/${'deep/a/b.md'.slice(link.length + 1)}`;
    const linked = () => { fs.rmSync(at(link), { recursive: true, force: true }); fs.mkdirSync(path.dirname(at(link)), { recursive: true }); fs.symlinkSync(at(`local/${link}`), at(link)); };
    live(mine, 'mine\n');
    source('deep/a/b.md', 'package 1\n');
    linked();
    run();
    expect([fs.readFileSync(at(mine), 'utf8'), fs.readFileSync(at('deep/a/b.md'), 'utf8')]).toEqual(['mine\n', 'package 1\n']);
    // The same text on both sides, so only the link says that the file is the user's.
    source('deep/a/b.md', 'mine\n');
    run();
    linked();
    drop('deep/a/b.md');
    run();
    expect(fs.readFileSync(at(mine), 'utf8')).toBe('mine\n');
  });

  it('writes its own list, never the file that a link in its place leads to', () => {
    live('local/list.json', 'mine\n');
    fs.symlinkSync(path.join(claudeDir, 'noesis', 'local', 'list.json'), path.join(claudeDir, 'noesis', '.installed.json'));
    run();
    expect(fs.readFileSync(path.join(claudeDir, 'noesis', 'local', 'list.json'), 'utf8')).toBe('mine\n');
    expect(manifest()).toHaveLength(3);
  });

  it('a linked ~/.claude/noesis is the user\'s choice of a place, and works', () => {
    const elsewhere = path.join(root, 'dotfiles');
    fs.mkdirSync(elsewhere);
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.symlinkSync(elsewhere, path.join(claudeDir, 'noesis'));
    run();
    expect(Object.keys(tree(elsewhere)).sort()).toEqual(['.installed.json', 'note-rules.md', 'teach/simple.md', 'tools/note-check.mjs']);
  });

  it('says what is in the way, before it changes anything', () => {
    fs.mkdirSync(path.join(claudeDir, 'noesis', 'note-rules.md'), { recursive: true });
    expect(() => run()).toThrow(`Setup needs this place for its own file: ${path.join(claudeDir, 'noesis', 'note-rules.md')}`);
    fs.rmdirSync(path.join(claudeDir, 'noesis', 'note-rules.md'));
    live('tools', 'a file of the user\n');
    expect(() => run()).toThrow(`Setup needs this place for its own file: ${path.join(claudeDir, 'noesis', 'tools')}`);
    expect(installed()).toEqual({ tools: 'a file of the user\n' });
  });

  it('an old file of its own is not in the way: a file can become a folder, and a folder a file', () => {
    run();
    drop('note-rules.md');
    source('note-rules.md/part.md', 'part\n');
    drop('teach/simple.md');
    fs.rmdirSync(path.join(packageRoot, 'skill-templates', 'files', 'teach'));
    source('teach', 'now a file\n');
    run();
    expect(installed()).toEqual({ 'note-rules.md/part.md': 'part\n', teach: 'now a file\n', 'tools/note-check.mjs': '// check 1\n' });
  });

  it('stops with the same sentence when a file of the user keeps the old folder in the way', () => {
    run();
    live('teach/mine.md', 'mine\n');
    drop('teach/simple.md');
    fs.rmdirSync(path.join(packageRoot, 'skill-templates', 'files', 'teach'));
    source('teach', 'now a file\n');
    expect(() => run()).toThrow(`Setup needs this place for its own file: ${path.join(claudeDir, 'noesis', 'teach')}`);
    expect(installed()['teach/mine.md']).toBe('mine\n');
  });

  it('leaves no half file behind', () => {
    run();
    source('note-rules.md', 'rules 2\n');
    run();
    expect(Object.keys(installed()).sort()).toEqual(['note-rules.md', 'teach/simple.md', 'tools/note-check.mjs']);
  });

  it('leaves hidden files of the package out', () => {
    source('.DS_Store', 'x');
    source('tools/.DS_Store', 'x');
    expect(run()).toHaveLength(3);
    expect(listFiles(path.join(packageRoot, 'skill-templates', 'files'))).toEqual(['note-rules.md', 'teach/simple.md', 'tools/note-check.mjs']);
  });
});

describe('isOurPath', () => {
  it('takes only a plain relative path outside local/', () => {
    for (const ok of ['note-rules.md', 'tools/a.mjs', 'localized/a.md', 'tools/local/a.md']) expect([ok, isOurPath(ok)]).toEqual([ok, true]);
    for (const bad of ['', 'local', 'local/a.md', 'Local/a.md', '../a', 'a/../b', 'a//b', './a', '/a', 'C:/a', 'c:a', 'a\\b', 'a\0b', '.installed.json', 7, null]) {
      expect([bad, isOurPath(bad)]).toEqual([bad, false]);
    }
  });
});

describe('a template and its installed text', () => {
  const T = 'a "{{NOESIS_SCRIPTS_DIR}}/coord-scan.mjs" b\n{{NOESIS_MCP_SCRIPT_PATH}}\n{{OTHER}} `{{NOESIS_CAPTURE_WATCHER_PATH}}` end\n';

  it('fills each known placeholder with a path of the package, and leaves another one alone', () => {
    expect(fillTemplate(T, '/x y/$&')).toBe(
      'a "/x y/$&/scripts/coord-scan.mjs" b\n/x y/$&/scripts/noesis-sync.mjs\n{{OTHER}} `/x y/$&/scripts/noesis-capture-watcher.mjs` end\n',
    );
  });

  it('writes a Windows path with forward slashes, so that it also works inside quotes in Git Bash', () => {
    expect(fillTemplate('{{NOESIS_SCRIPTS_DIR}}', 'C:\\Users\\a b\\pkg')).toBe('C:/Users/a b/pkg/scripts');
  });

  it('is recognised when another copy of the package filled it', () => {
    for (const from of ['/x y/$&', '/npx/abc', 'C:/Users/a b/pkg']) expect([from, isInstalledFrom(fillTemplate(T, from), T)]).toEqual([from, true]);
    expect(isInstalledFrom('plain\n', 'plain\n')).toBe(true);
    // The text after the placeholder is also in the path.
    const space = 'run {{NOESIS_SCRIPTS_DIR}} now\n`{{NOESIS_MCP_SCRIPT_PATH}}`\n';
    for (const from of ['/a now b/pkg', '/a now/ now/pkg']) expect([from, isInstalledFrom(fillTemplate(space, from), space)]).toEqual([from, true]);
  });

  it('is not recognised with any other difference', () => {
    const text = fillTemplate(T, '/p');
    const broken = [
      `${text}more`, text.slice(0, -1), text.replace('a "', 'b "'), text.replace('" b', '" c'), text.replace('` end', '` END'),
      text.replace('/p/scripts/noesis-sync.mjs', '/p/scripts/other.mjs'), text.replace('/p/scripts/noesis-sync.mjs', ''),
      text.replace('/p/scripts/noesis-sync.mjs', '/p/xscripts/noesis-sync.mjs'), T, '',
    ];
    for (const b of broken) expect([b, isInstalledFrom(b, T)]).toEqual([b, false]);
  });
});

describe('noesis-mcp setup and ~/.claude/noesis/', () => {
  let home: string;
  let logs: string[];
  const VARIABLES = ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR'];
  const saved = VARIABLES.map((k) => [k, process.env[k]] as const);
  const isTTY = process.stdin.isTTY;
  const noesis = (...p: string[]) => path.join(home, '.claude', 'noesis', ...p);
  const setup = async (...args: string[]) => {
    vi.resetModules();
    logs = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
    try {
      const { runSetup } = await import('../src/cli/setup.js');
      await runSetup(args);
    } finally {
      log.mockRestore();
    }
  };
  const packaged = () => tree(path.join(PKG, 'skill-templates', 'files'));

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'noesis home with spaces '));
    Object.assign(process.env, { HOME: home, USERPROFILE: home });
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  });
  afterEach(() => {
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    Object.defineProperty(process.stdin, 'isTTY', { value: isTTY, configurable: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('installs the files of the package, names each one, and keeps the user\'s own rules', async () => {
    fs.mkdirSync(noesis('local'), { recursive: true });
    fs.writeFileSync(noesis('local', 'noesis-sync.md'), 'my rules\n');
    await setup();
    const live = tree(noesis());
    delete live['.installed.json'];
    expect(live).toEqual({ ...packaged(), 'local/noesis-sync.md': 'my rules\n' });
    expect(Object.keys(packaged()).length).toBeGreaterThan(0);
    for (const f of Object.keys(packaged())) expect(logs).toContain(`  File noesis/${f}: created`);
    await setup();
    for (const f of Object.keys(packaged())) expect(logs).toContain(`  File noesis/${f}: unchanged`);
    expect(fs.readFileSync(noesis('local', 'noesis-sync.md'), 'utf8')).toBe('my rules\n');
  });

  it('--skills-only installs them too, and --dry-run and --claude-md-only write none', async () => {
    await setup('--dry-run');
    expect(fs.existsSync(path.join(home, '.claude'))).toBe(false);
    expect(logs).toContain('  File noesis/README.md: created');
    await setup('--claude-md-only');
    expect(fs.existsSync(noesis())).toBe(false);
    await setup('--skills-only');
    expect(fs.existsSync(noesis('README.md'))).toBe(true);
  });

  it('fills the paths of a skill with this package, and the close check recognises it', async () => {
    await setup('--skills-only');
    for (const f of fs.readdirSync(path.join(PKG, 'skill-templates')).filter((n) => n.endsWith('.md'))) {
      const template = fs.readFileSync(path.join(PKG, 'skill-templates', f), 'utf8');
      const text = fs.readFileSync(path.join(home, '.claude', 'commands', f), 'utf8');
      expect([f, text === fillTemplate(template, PKG), text.includes('{{'), isInstalledFrom(text, template)]).toEqual([f, true, false, true]);
    }
    expect(fs.readFileSync(path.join(home, '.claude', 'commands', 'noesis-sync.md'), 'utf8')).toContain(`"${PKG.replace(/\\/g, '/')}/scripts/noesis-sync.mjs"`);
  });
});
