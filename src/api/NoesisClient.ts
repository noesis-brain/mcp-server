/**
 * NoesisClient - HTTP client for Noesis API
 *
 * Replaces direct PostgreSQL access in MCP server.
 * All operations go through authenticated API calls.
 */

import crypto from 'crypto';
import os from 'os';
import path from 'path';
import type { ResolverContext } from '../resolve/noteRef.js';
import { packageVersion } from '../version.js';
import type { ExamData } from '../tools/exam/types.js';
import { buildExamMarkdown } from '../tools/exam/examNoteTemplate.js';
import { MAX_PICTURE_BYTES, READABLE_PICTURE_TYPES, type PictureFetch } from '../tools/ticketPictures.js';

// ============================================================
// Cross-platform OS detection (phase32)
// ============================================================
// The MCP server runs on the user's local machine; process.platform is the
// source of truth for which path to surface to Claude Code. NOESIS_FAKE_PLATFORM
// is a test-only override that lets the same dist/ simulate the other OS.

export type OsKey = 'win32' | 'darwin' | 'linux';

const _envFakePlatform = process.env.NOESIS_FAKE_PLATFORM as OsKey | undefined;
const _realPlatform: OsKey = process.platform === 'darwin' ? 'darwin'
  : process.platform === 'win32' ? 'win32'
  : 'linux';
export const CLIENT_OS: OsKey = (_envFakePlatform === 'win32' || _envFakePlatform === 'darwin' || _envFakePlatform === 'linux')
  ? _envFakePlatform
  : _realPlatform;

/**
 * Expand a leading `~` or `%USERPROFILE%` (home-directory shortcut) against
 * this machine's home directory. Cloud-flow root paths are stored as
 * `~/Noesis/...` in the cloud DB because the cloud cannot know each machine's
 * $HOME -- the MCP server expands here at sync time. No-op for already-absolute
 * paths.
 *
 * `%USERPROFILE%` is accepted because the frontend renders Windows-row root
 * paths as `%USERPROFILE%\Noesis` for display (Windows shells don't expand `~`),
 * and that displayed form ends up on the clipboard via the note's "Copy file
 * path" button. Recognising it here keeps Copy → Paste → `sync_notes` working
 * end-to-end on Windows.
 *
 * Phase 34 introduced this expansion. Older MCP server versions stored
 * `cloud://` sentinels and never expanded; that path is gone.
 */
export function expandHome(p: string): string {
  if (!p) return '';
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2));
  }
  // Windows: `%USERPROFILE%` and `%USERPROFILE%\...` (case-insensitive variable name).
  const envHomeMatch = p.match(/^%USERPROFILE%([\\/].*)?$/i);
  if (envHomeMatch) {
    const tail = envHomeMatch[1];
    if (!tail) return os.homedir();
    return path.join(os.homedir(), tail.slice(1));
  }
  return p;
}

/**
 * Return the OS-active path from a root's local_paths map, or '' if
 * missing. Tilde-prefixed values are expanded against `os.homedir()` for
 * direct fs use. Callers that need an error on miss should use
 * requireActiveRootPath in tools/index.ts instead.
 */
export function getActivePathFromMap(localPaths: Record<string, string> | null | undefined): string {
  if (!localPaths) return '';
  return expandHome(localPaths[CLIENT_OS] || '');
}

/** What the user's own reading says about a note (backend services/readingSignals.ts). */
export interface ReadingSignals {
  note_id: number;
  title: string;
  focus_seconds: number;
  first_active_at: string | null;
  last_active_at: string | null;
  active_days: number;
  own_marks: number;
  accepted_skim_marks: number;
  heading_markers: number;
  bookmarks: number;
  points: number;
  is_favorite: boolean;
  is_pinned: boolean;
  tier: 'read_closely' | 'read' | 'unread';
  score: number;
}

/** One ranked relation candidate (backend services/relationCandidates.ts). */
export interface RelationCandidate {
  id: number;
  title: string;
  description: string | null;
  sources: Array<'graph' | 'identifier' | 'similar' | 'code'>;
  reasons: string[];
  similarity: number | null;
  already_related: boolean;
  reading: Pick<ReadingSignals, 'tier' | 'score' | 'own_marks' | 'focus_seconds' | 'active_days'> | null;
  meets_accept_rule: boolean;
  score: number;
}

// Types matching PostgresAdapter interface
export interface Codebase {
  id: number;
  path: string;
  label?: string;
  branch?: string;
  description?: string;
  repo_url?: string;
  is_archived?: boolean;
  created_at?: string;
  modified_at?: string;
}

export interface Note {
  id: number;
  title: string;
  // Synthesized server-side from joined root.local_paths + relative_path.
  // Prefer relative_path + root.local_paths when constructing a per-OS path.
  file_path: string;
  relative_path?: string;
  content?: string;
  description?: string;
  keywords?: string[];
  aliases?: string[];
  related_codes?: number[];
  related_codebases?: Codebase[];
  catalogs?: string[];
  points?: number;
  is_favorite?: boolean;
  /** The "To read" flag. */
  is_flagged?: boolean;
  modified_at?: string;
  root_id?: number;
  importance_score?: number;
  quality_score?: number;
  relations?: Array<{ type: string; target_id: number; context?: string }>;
  edited_online_at?: string | null;
  conflict_marker?: Record<string, unknown> | null;
}

export interface EditedOnlineNote {
  id: number;
  title: string | null;
  relative_path: string;
  hash: string;
  edited_online_at: string;
  root_id: number;
  // Phase32: backend now returns the full per-OS map. Convenience `root_path`
  // is populated by the client below (getEditedOnlineNotes) to the OS-active
  // value so existing call sites keep working.
  root_path: string;
  root_local_paths?: Record<string, string>;
}

/** A note space as the server lists it (TCK-2190). A locked space is never listed. */
export interface NoteSpace {
  id: number;
  name: string;
  /** What the space is for. */
  description: string | null;
  is_default: boolean;
  /** New notes under this vault folder go to the space without a choice. */
  folder_rule: string | null;
  note_count: number;
}

export interface NoteSpaceNotesPage {
  space: { id: number; name: string };
  notes: Array<{
    id: number;
    title: string | null;
    description: string | null;
    keywords: string[];
    relative_path: string;
    source: string | null;
  }>;
  next_after: number | null;
}

/** The answer of PUT /api/mcp/notes/:id/title (TCK-1987). */
export interface NoteTitleChange {
  id: number;
  old_title: string | null;
  title: string;
  h1_changed: boolean;
  frontmatter_changed: boolean;
  unchanged: boolean;
}

/** A marker of a heading (TCK-1913). size, shape and checked are there for a check marker (kind checkbox) only. */
export interface SectionMarker {
  id: number;
  kind: string;
  color: string;
  size?: string;
  shape?: string;
  checked?: boolean;
}

/** A heading of a note's table of contents, with its id and its markers. */
export interface MarkedSection {
  id: string;
  level: number;
  text: string;
  markers: SectionMarker[];
}

/** The answer of GET /api/mcp/notes/:id/section-markers. */
export interface SectionMarkersResult {
  note: { id: number; title: string | null };
  sections: MarkedSection[];
  orphans: Array<{ id: string; markers: SectionMarker[] }>;
}

/** A mark on the text of a note, as GET /api/mcp/notes/:id/marks lists it (TCK-2185). */
export interface ListedTextMark {
  id: number;
  type: string;
  anchor_text: string;
  comment?: string;
  block_index: number | null;
  source: string;
  /** Only on the marks that add_note_marks made: the user changed it since. */
  edited?: boolean;
}

export interface NoteMarksResult {
  note: { id: number; title: string | null; hash: string; content: string };
  marks: ListedTextMark[];
  headings: Array<{ id: string; level: number; text: string; markers: Array<{ id: number; kind: string; source: string; edited?: boolean }> }>;
}

/** One ready mark of POST /api/mcp/notes/:id/marks: the anchor that noteAnchor.ts built. */
export interface ToolTextMark {
  type: string;
  anchor_text: string;
  anchor_prefix: string;
  anchor_suffix: string;
  block_index: number;
  block_hash: string;
  place: string;
  comment?: string;
  color?: string;
}

export interface NoteMarksChange {
  note_hash: string;
  dry_run?: boolean;
  marks?: ToolTextMark[];
  paragraphs?: string[];
  headings?: Array<{ id: string; type: string; color?: string }>;
}

export interface AddNoteMarksResult {
  note_id: number;
  dry_run: boolean;
  added: Array<{ index: number; type: string; id?: number }>;
  skipped: Array<{ index: number; reason: string }>;
  headings_added: Array<{ id: string; type: string; marker_id?: number }>;
  headings_skipped: Array<{ id: string; type: string; reason: string }>;
}

export interface RemoveNoteMarksResult {
  note_id: number;
  removed: { marks: number; headings: number };
  kept_edited: { marks: number[]; headings: number[] };
}

export type CheckMarkerAction = 'add' | 'tick' | 'untick' | 'remove';

/** The body of POST /api/mcp/notes/:id/check-markers. */
export interface CheckMarkersChange {
  action: CheckMarkerAction;
  sections: string[];
  color?: string;
  size?: string;
  shape?: string;
}

/** The answer of POST /api/mcp/notes/:id/check-markers. */
export interface CheckMarkersResult {
  note_id: number;
  action: CheckMarkerAction;
  changed: Array<{ id: string; text: string | null }>;
  unchanged: Array<{ id: string; text: string | null; reason: string }>;
}

/** What updateNoteMetadata reports: the server's error, or whether a suggested title was skipped. */
export type MetadataUpdateResult =
  | { ok: true; titleSkipped: 'frontmatter' | null }
  | { ok: false; error: string };

export interface SearchResult {
  id: number;
  title: string;
  file_path: string;
  content?: string;
  description?: string;
  relevance_score?: number;
  relevance?: number;  // Computed as percentage
  excerpt?: string;
  modified_at?: string;
}

export interface SearchOptions {
  limit?: number;
  root?: string;
  catalog?: string;
}

export interface Catalog {
  id: number;
  name: string;
  color: string;
  icon?: string;
  description?: string;
  sort_order: number;
  is_builtin: boolean;
  note_count: number;
}

export interface Root {
  id: number;
  name: string;
  // Phase32: cross-platform path map. `path` is now derived for convenience
  // (CLIENT_OS-active value) — callers needing the per-OS map should read
  // `local_paths` directly.
  local_paths: Record<string, string>;
  path?: string;
  is_visible?: boolean;
  last_scanned_at?: string;
}

export interface LocalFile {
  path: string;
  relativePath: string;
  content: string;
  rootId: number;
  rootName?: string;
  project?: string;
  title?: string;
  hash?: string;
  mtime?: Date;
  size?: number;
}

export interface Navi {
  id: number;
  user_id: number | null;
  name: string;
  description: string | null;
  system_prompt: string;
  icon: string;
  icon_type: 'lucide' | 'custom';
  icon_url: string | null;
  color: string;
  is_template: boolean;
  is_active: boolean;
  use_knowledge_base: boolean;
  use_web_search?: boolean;
  use_conversation_history: boolean;
  animation_presets: string[];
  animation_triggers: string[];
  tts_provider: 'speechify' | 'webspeech' | 'minimax' | 'edgetts' | null;
  tts_voice_id: string | null;
  tts_rate: number | null;
  tts_pitch: number | null;
  tts_autoplay?: boolean;
  ai_provider: 'claude' | 'gemini' | null;
  ai_model: string | null;
  inspired_by_living_person?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ChatSession {
  id: number;
  title: string | null;
  is_pinned: number;
  navi_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  navi_id: number | null;
  created_at: string;
}

export interface ChatSessionResult {
  session: ChatSession;
  navi: { id: number; name: string; description: string | null } | null;
  messages: ChatMessage[];
  hasMore: boolean;
}

/** A skill from the user's skill library (/api/user-skills, TCK-1894). The list leaves out body_md. */
export interface UserSkill {
  id: number;
  name: string;
  description: string;
  argument_hint: string;
  body_md?: string;
  output: 'note';
  source: 'web' | 'mcp';
  created_at: string;
  updated_at: string;
}

export interface UpsertUserSkillInput {
  description: string;
  argument_hint: string;
  body_md: string;
}

export interface CreateNaviInput {
  name: string;
  system_prompt: string;
  description?: string | null;
  icon?: string;
  icon_type?: 'lucide' | 'custom';
  icon_url?: string | null;
  color?: string;
  use_knowledge_base?: boolean;
  use_web_search?: boolean;
  use_conversation_history?: boolean;
  animation_presets?: string[];
  animation_triggers?: string[];
  tts_provider?: 'speechify' | 'webspeech' | 'minimax' | 'edgetts' | null;
  tts_voice_id?: string | null;
  tts_rate?: number | null;
  tts_pitch?: number | null;
  tts_autoplay?: boolean;
  ai_provider?: 'claude' | 'gemini' | null;
  ai_model?: string | null;
  /** Create-only; the backend ignores this field on PUT (immutable post-insert). */
  inspired_by_living_person?: boolean;
}

export type UpdateNaviInput = Partial<CreateNaviInput> & { is_active?: boolean };

export interface SyncLogOptions {
  rootId: number;
  filesScanned: number;
  filesAdded: number;
  filesUpdated: number;
  filesDeleted: number;
  source: string;
  machineName?: string;
  notes?: string;
}

export interface SkimReadKeyPart {
  granularity: string;
  quote: string;
  reason: string;
  importance: number;
}

export interface SkimReadResult {
  noteId: number;
  title: string;
  contentHash: string;
  model: string | null;
  cached: boolean;
  noteKind: string;
  keyPartCount: number;
  declined: boolean;
  keyParts: SkimReadKeyPart[];
}

export interface SkimReadParams {
  id?: number;
  path?: string;
  style?: string;
  intensity?: string;
  granularities?: string[];
  focusQuestion?: string;
  language?: string;
  fresh?: boolean;
}

/** A key part generated externally (by Claude) to apply to a note. */
export interface ApplySkimKeyPart {
  granularity: 'section' | 'paragraph' | 'sentence' | 'keyword';
  /** Verbatim, character-for-character slice of the note content. */
  quote: string;
  /** Ancestor heading texts (top-most first) locating the quote; [] if unknown. */
  headingPath?: string[];
  /** 0..1; reserve > 0.8 for genuinely load-bearing parts. */
  importance?: number;
  /** <= 12 words, plainly what the span says. */
  reason?: string;
}

export interface ApplySkimReadParams {
  id?: number;
  path?: string;
  keyParts: ApplySkimKeyPart[];
  style?: string;
  intensity?: string;
  granularities?: string[];
  language?: string;
  /** Provenance label stored on the run (defaults to 'claude-code' server-side). */
  model?: string;
}

export interface ApplySkimReadResult {
  noteId: number;
  title: string;
  /** null when nothing anchored (zero-anchor attempt — no run was logged). */
  runId: string | null;
  contentHash: string;
  model: string | null;
  noteKind: string;
  maxParts: number;
  providedCount: number;
  anchoredCount: number;
  keyPartCount: number;
  truncated: boolean;
  declined: boolean;
  /** Provided quotes that did NOT occur verbatim — fix these and re-apply. */
  unmatchedQuotes: string[];
  suggestions: unknown[];
}

/**
 * An expired API token is the one refusal the user can fix in a click (Extend keeps the
 * same token value), so say where. Older servers send no error_code; match their text.
 */
export function explainTokenError(status: number, body: { error?: string; error_code?: string }, message: string): string {
  if (status === 401 && (body.error_code === 'API_TOKEN_EXPIRED' || /has expired/i.test(body.error ?? ''))) {
    return `${message} — extend it in Noesis Settings → API Tokens`;
  }
  return message;
}

/** The reason text for a picture over the backlog_get size limit. */
function tooBig(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)} MB is over the ${(MAX_PICTURE_BYTES / 1048576).toFixed(2)} MB limit`;
}

/** A refusal of the server: its message for a reader, and the code and details for a tool that acts on them (TCK-2069). */
export class NoesisApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'NoesisApiError';
  }
}

/** GET /api/mcp/setup-status (TCK-2154): names, dates and yes or no, never a secret or a text of a note. */
export interface SetupStatus {
  token: { name: string; createdAt: string; expiresAt: string; daysLeft: number };
  aiKeys: { claude: string; gemini: string };
  firstLoop: { note: boolean; mark: boolean; update: boolean };
}

/**
 * HTTP client for Noesis API
 */
export class NoesisClient {
  private baseUrl: string;
  private readonly readToken: () => string | null;

  // H8: short-lived cache for the resolver context. It's fetched fresh on
  // every path-form get_note and every sync_notes; the archived translation
  // table is effectively immutable within a session, so a brief TTL collapses
  // N calls into one round-trip. Kept short (45s) so a web-UI root change
  // (create/archive) is picked up quickly.
  private resolverCtxCache: { ctx: ResolverContext; at: number } | null = null;
  private static readonly RESOLVER_CTX_TTL_MS = 45_000;

  /** The token is a text, or a function that gives the one to send now (a saved sign-in can change). */
  constructor(baseUrl: string, apiToken: string | (() => string | null)) {
    // Remove trailing slash
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.readToken = typeof apiToken === 'function' ? apiToken : () => apiToken;
  }

  private get apiToken(): string {
    const token = this.readToken();
    if (!token) throw new Error('This computer has no Noesis API token any more. Type /noesis-init to sign in again.');
    return token;
  }

  /** Drop the cached resolver context (call after any local root mutation). */
  invalidateResolverContext(): void {
    this.resolverCtxCache = null;
  }

  /**
   * Make an authenticated HTTP request
   */
  private async request<T>(
    method: string,
    path: string,
    body?: any
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;

    const response = await fetch(url, {
      method,
      headers: {
        'Authorization': `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
        'X-Client-OS': CLIENT_OS,
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({ error: 'Request failed' })) as { error?: string; error_code?: string };
      throw new Error(explainTokenError(response.status, errorBody, errorBody.error || `HTTP ${response.status}: ${response.statusText}`));
    }

    return response.json() as Promise<T>;
  }

  // ============================================
  // ROOTS
  // ============================================

  async getRoots(): Promise<Root[]> {
    const result = await this.request<{ roots: Root[] }>('GET', '/api/mcp/roots');
    // Backfill `path` convenience field from local_paths[CLIENT_OS] for any
    // call site still reading r.path directly.
    return result.roots.map(r => ({ ...r, path: getActivePathFromMap(r.local_paths) }));
  }

  /**
   * Everything the unified reference resolver needs, in one round-trip
   * (single-vault V3/M2): active + ARCHIVED roots (the legacy-path
   * translation table) plus the {vault_root_id, device_home_dirs} meta the
   * server attaches to the roots response.
   */
  async getResolverContext(): Promise<ResolverContext> {
    const cached = this.resolverCtxCache;
    if (cached && Date.now() - cached.at < NoesisClient.RESOLVER_CTX_TTL_MS) {
      return cached.ctx;
    }
    const result = await this.request<{
      roots: Array<Root & { archived_at?: string | null; vault_subfolder?: string | null }>;
      vault_root_id?: number | null;
      device_home_dirs?: Record<string, string> | null;
    }>('GET', '/api/mcp/roots?includeArchived=1');
    const ctx: ResolverContext = {
      clientOs: CLIENT_OS,
      homeDir: os.homedir(),
      vaultRootId: result.vault_root_id ?? null,
      deviceHomeDirs: result.device_home_dirs ?? null,
      roots: (result.roots ?? []).map(r => ({
        id: r.id,
        name: r.name,
        local_paths: r.local_paths || {},
        archived_at: r.archived_at ?? null,
        vault_subfolder: r.vault_subfolder ?? null,
      })),
    };
    this.resolverCtxCache = { ctx, at: Date.now() };
    return ctx;
  }

  /**
   * Phase 50: Report this device's home directory so the web UI can resolve
   * stored `~/Noesis/...` paths to the user's actual absolute path
   * (e.g. `C:\Users\mjones\Noesis\...`) for display + clipboard. The version of this package goes with
   * it, so the web app can say that an update is available (TCK-2161).
   *
   * Idempotent: re-sending the same value is a no-op on the server. Callers
   * should fire-and-forget at startup — failures don't block any tool call,
   * the next process will retry.
   */
  async reportDeviceHomeDir(): Promise<void> {
    await this.request<{ deviceHomeDirs: Record<string, string> }>(
      'PATCH',
      '/api/mcp/device-home',
      { osKey: CLIENT_OS, homeDir: os.homedir(), mcpVersion: packageVersion() ?? undefined }
    );
    // device_home_dirs is part of the resolver context — bust the cache (H8).
    this.invalidateResolverContext();
  }

  async getRootsForSync(): Promise<Array<{
    id: number;
    name: string;
    path: string;
    local_paths: Record<string, string>;
    lastScannedAt: string | null;
  }>> {
    let { roots } = await this.request<{ roots: any[] }>('GET', '/api/mcp/roots?forSync=true');
    if (roots.length === 0) {
      // A new account has no folder yet. The server makes `~/Noesis` when the normal list is read, and
      // never for a sync. So a first call of sync_notes found no folder at all (TCK-2154).
      const all = await this.request<{ roots: any[] }>('GET', '/api/mcp/roots');
      roots = all.roots.filter(r => r.is_visible !== false);
    }
    return roots.map(r => ({
      id: r.id,
      name: r.name,
      local_paths: r.local_paths || {},
      path: getActivePathFromMap(r.local_paths),
      lastScannedAt: r.last_scanned_at || null
    }));
  }

  /**
   * Create a new root.
   *
   * Accepts either:
   *  - `{ name, local_paths: { win32?, darwin?, linux? } }` (preferred; phase32+),
   *  - `{ name, path }` (legacy single-path — auto-routed into local_paths[CLIENT_OS]).
   */
  async createRoot(options: {
    name: string;
    type?: string;
    local_paths?: Record<string, string>;
    path?: string;
  }): Promise<Root> {
    let local_paths = options.local_paths;
    if (!local_paths && options.path) {
      local_paths = { [CLIENT_OS]: options.path };
    }
    const body: Record<string, unknown> = { name: options.name, local_paths };
    if (options.type) body.type = options.type;
    const result = await this.request<{ root: Root }>('POST', '/api/mcp/roots', body);
    // A new root changes the resolver context — bust the cache (H8). (Under
    // single-vault the backend 409s this, so request() throws before here; the
    // invalidate is correct defense-in-depth if root creation is ever allowed.)
    this.invalidateResolverContext();
    return { ...result.root, path: getActivePathFromMap(result.root.local_paths) };
  }

  async getRootByPath(path: string): Promise<Root | undefined> {
    try {
      const result = await this.request<{ root: Root }>(
        'GET',
        `/api/mcp/roots/by-path?path=${encodeURIComponent(path)}`
      );
      return { ...result.root, path: getActivePathFromMap(result.root.local_paths) };
    } catch {
      return undefined;
    }
  }

  /**
   * Look up a note by (root_id, relative_path). Used by the MCP server's
   * cross-platform `get_note` resolver after it has prefix-matched the input
   * path against a root.
   */
  async getNoteByRelativePath(rootId: number, relativePath: string): Promise<Note | undefined> {
    try {
      const params = new URLSearchParams({ root_id: String(rootId), relative_path: relativePath });
      const result = await this.request<{ note: Note }>('GET', `/api/mcp/notes/by-relative?${params}`);
      return result.note;
    } catch {
      return undefined;
    }
  }

  async getNoteHashesByRoot(rootId: number): Promise<Map<string, string>> {
    const result = await this.request<{ hashes: Record<string, string> }>(
      'GET',
      `/api/mcp/roots/${rootId}/hashes`
    );
    return new Map(Object.entries(result.hashes));
  }

  /**
   * Get notes with hash, modified_at, content, and metadata for bidirectional sync comparison
   */
  async getNotesForSync(rootId: number): Promise<Array<{
    id: number;
    relative_path: string;
    hash: string;
    modified_at: string;
    content: string;
    title: string | null;
    description: string | null;
    keywords: string | null;
    edited_online_at: string | null;
  }>> {
    const result = await this.request<{ notes: Array<{
      id: number;
      relative_path: string;
      hash: string;
      modified_at: string;
      content: string;
      title: string | null;
      description: string | null;
      keywords: string | null;
      edited_online_at: string | null;
    }> }>(
      'GET',
      `/api/mcp/roots/${rootId}/notes-for-sync`
    );
    return result.notes;
  }

  /**
   * Mark a cloud note as having an unresolved sync conflict.
   * The structured BASE/LOCAL/CLOUD payload is stored in notes.conflict_marker (JSONB).
   * Web UI surfaces a yellow banner when this is set.
   */
  async markConflict(noteId: number, payload: object): Promise<void> {
    await this.request('POST', `/api/mcp/notes/${noteId}/mark-conflict`, payload);
  }

  /** Clear the conflict marker after a successful merge + push. */
  async clearConflict(noteId: number): Promise<void> {
    await this.request('POST', `/api/mcp/notes/${noteId}/clear-conflict`, {});
  }

  /**
   * List notes with edited_online_at set — pending local sync from web UI edits.
   * Optionally filter to a specific root by ID.
   */
  async getEditedOnlineNotes(rootId?: number): Promise<EditedOnlineNote[]> {
    const params = rootId !== undefined ? `?root_id=${rootId}` : '';
    const result = await this.request<{ notes: any[] }>(
      'GET',
      `/api/mcp/edited-online-notes${params}`
    );
    // Phase32: backend returns root_local_paths (JSONB map). Compute the
    // OS-active root_path convenience field for back-compat with the existing
    // tool surface.
    return result.notes.map((n): EditedOnlineNote => ({
      id: n.id,
      title: n.title,
      relative_path: n.relative_path,
      hash: n.hash,
      edited_online_at: n.edited_online_at,
      root_id: n.root_id,
      root_local_paths: n.root_local_paths || {},
      root_path: getActivePathFromMap(n.root_local_paths),
    }));
  }

  // ============================================
  // CATALOGS
  // ============================================

  async listCatalogs(): Promise<Catalog[]> {
    const result = await this.request<{ catalogs: Catalog[] }>('GET', '/api/mcp/catalogs');
    return result.catalogs;
  }

  async setNoteCatalogs(noteId: number, catalogs: string[]): Promise<void> {
    await this.request('PUT', `/api/mcp/notes/${noteId}/catalogs`, { catalogs });
  }

  async setNoteRelatedCodes(noteId: number, codes: number[] | string[]): Promise<void> {
    // Numeric ids hit the primary `codebase_ids` channel; raw path strings fall through
    // the backend's find-or-create shim. Mixed input rides the same `related_codes` key
    // and the server resolves per-element.
    const allNumeric = codes.every(c => typeof c === 'number');
    const body = allNumeric ? { codebase_ids: codes } : { related_codes: codes };
    await this.request('PUT', `/api/mcp/notes/${noteId}/related-codes`, body);
  }

  // ============================================
  // CODEBASES (managed registry)
  // ============================================

  async listCodebases(includeArchived: boolean = false): Promise<Codebase[]> {
    const params = new URLSearchParams();
    if (includeArchived) params.set('archived', 'true');
    const qs = params.toString();
    const result = await this.request<{ codebases: Codebase[] }>(
      'GET',
      `/api/mcp/codebases${qs ? `?${qs}` : ''}`,
    );
    return result.codebases;
  }

  async getCodebase(id: number): Promise<Codebase> {
    return this.request<Codebase>('GET', `/api/mcp/codebases/${id}`);
  }

  async getCodebaseUsage(id: number): Promise<{ note_count: number; notes: Array<{ id: number; title: string }> }> {
    return this.request('GET', `/api/mcp/codebases/${id}/usage`);
  }

  async createCodebase(input: {
    path: string;
    label?: string;
    branch?: string;
    description?: string;
    repo_url?: string;
  }): Promise<Codebase> {
    return this.request<Codebase>('POST', `/api/mcp/codebases`, input);
  }

  async findOrCreateCodebase(input: { path: string; label?: string }): Promise<Codebase> {
    return this.request<Codebase>('POST', `/api/mcp/codebases/find-or-create`, input);
  }

  async updateCodebase(id: number, patch: {
    path?: string;
    label?: string | null;
    branch?: string | null;
    description?: string | null;
    repo_url?: string | null;
    is_archived?: boolean;
  }): Promise<Codebase> {
    return this.request<Codebase>('PATCH', `/api/mcp/codebases/${id}`, patch);
  }

  async deleteCodebase(id: number): Promise<{ success: boolean; unlinked_from_note_count: number }> {
    return this.request('DELETE', `/api/mcp/codebases/${id}`);
  }

  async updateRootScanTime(rootId: number): Promise<void> {
    await this.request('PUT', `/api/mcp/roots/${rootId}/scan-time`, {});
  }

  // ============================================
  // NOTES - SEARCH & READ
  // ============================================

  async searchNotes(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
    const { limit = 10, root, catalog } = options;
    const params = new URLSearchParams({ q: query, limit: String(limit) });
    if (root) params.append('root', root);
    if (catalog) params.append('catalog', catalog);

    const result = await this.request<{ notes: any[] }>(
      'GET',
      `/api/mcp/notes/search?${params}`
    );

    // Transform results to include relevance percentage and excerpt
    return result.notes.map(note => {
      // Convert relevance_score to percentage (BM25 scores vary, normalize to 0-100)
      const relevanceScore = note.relevance_score || 0;
      const relevance = Math.min(Math.round(relevanceScore * 100), 100);

      // Generate excerpt from content
      let excerpt = note.description || '';
      if (!excerpt && note.content) {
        excerpt = note.content.substring(0, 200).replace(/\n/g, ' ').trim();
        if (note.content.length > 200) excerpt += '...';
      }

      return {
        ...note,
        relevance,
        excerpt
      };
    });
  }

  async getNote(id: number): Promise<Note | undefined> {
    try {
      const result = await this.request<{ note: Note }>('GET', `/api/mcp/notes/${id}`);
      return result.note;
    } catch {
      return undefined;
    }
  }

  async getBookmarkContext(
    noteId: number,
    bookmarkId: string,
    contextParagraphs = 2
  ): Promise<{
    bookmark: any;
    note_title: string;
    context_before: string;
    context_anchor: string;
    context_after: string;
  } | undefined> {
    try {
      const params = new URLSearchParams({ paragraphs: String(contextParagraphs) });
      return await this.request(
        'GET',
        `/api/mcp/notes/${noteId}/bookmarks/${bookmarkId}/context?${params}`
      );
    } catch {
      return undefined;
    }
  }

  async getChatSession(
    id: number,
    opts: { limit?: number } = {}
  ): Promise<ChatSessionResult | undefined> {
    try {
      const params = new URLSearchParams();
      if (opts.limit != null) params.set('limit', String(opts.limit));
      const qs = params.toString();
      return await this.request<ChatSessionResult>(
        'GET',
        `/api/mcp/chat/sessions/${id}${qs ? `?${qs}` : ''}`
      );
    } catch {
      return undefined;
    }
  }

  async getNoteByPath(filePath: string): Promise<Note | undefined> {
    try {
      const result = await this.request<{ note: Note }>(
        'GET',
        `/api/mcp/notes/by-path?path=${encodeURIComponent(filePath)}`
      );
      return result.note;
    } catch {
      return undefined;
    }
  }

  /**
   * Compute a note's Skim-Read KEY PARTS on demand (read-only; the server writes
   * no marks). Errors propagate so the tool can surface AI-not-configured / quota
   * / too-large messages rather than swallowing them.
   */
  async getNoteSkimRead(params: SkimReadParams): Promise<SkimReadResult> {
    return this.request<SkimReadResult>('POST', '/api/mcp/notes/skim-read', params);
  }

  /**
   * Apply externally-generated Skim-Read key parts to a note (no in-app LLM call):
   * the server anchors each verbatim quote and persists matches as `suggested`
   * marks. The Gemini-free fallback. `unmatchedQuotes` in the result lists quotes
   * that didn't anchor so the caller can fix them and re-apply.
   */
  async applyNoteSkimRead(params: ApplySkimReadParams): Promise<ApplySkimReadResult> {
    return this.request<ApplySkimReadResult>('POST', '/api/mcp/notes/skim-read/apply', params);
  }

  async searchByRelatedCode(path: string, limit: number = 20): Promise<any[]> {
    const params = new URLSearchParams({
      path,
      limit: String(limit)
    });
    const result = await this.request<{ notes: any[] }>(
      'GET',
      `/api/mcp/notes/by-related-code?${params}`
    );
    return result.notes;
  }

  async getRelationGraph(noteId: number, depth: number = 2): Promise<any[]> {
    const params = new URLSearchParams({
      id: String(noteId),
      depth: String(depth)
    });
    const result = await this.request<{ notes: any[] }>(
      'GET',
      `/api/mcp/notes/relation-graph?${params}`
    );
    return result.notes;
  }

  async listNotes(options: { limit?: number; offset?: number; root?: string; catalog?: string; to_read?: boolean } = {}): Promise<Note[]> {
    const params = new URLSearchParams();
    if (options.limit) params.append('limit', String(options.limit));
    if (options.offset) params.append('offset', String(options.offset));
    if (options.root) params.append('root', options.root);
    if (options.catalog) params.append('catalog', options.catalog);
    if (options.to_read) params.append('to_read', 'true');

    const result = await this.request<{ notes: Note[] }>('GET', `/api/mcp/notes?${params}`);
    return result.notes;
  }

  async getRecentNotes(days: number = 7, limit: number = 20, toRead?: boolean): Promise<Note[]> {
    const params = new URLSearchParams({
      recent: String(days),
      limit: String(limit)
    });
    if (toRead) params.append('to_read', 'true');

    const result = await this.request<{ notes: Note[] }>('GET', `/api/mcp/notes?${params}`);
    return result.notes;
  }

  /**
   * Get notes for pulling to local files
   */
  async getNotesForPull(options: { root?: string } = {}): Promise<Array<{
    id: number;
    title: string;
    content: string;
    relative_path: string;
    root_name: string;
  }>> {
    // H3b (F3): the for_pull response carries full content, so the server now
    // paginates it. Page through until a short page so the caller still gets
    // every note without a single whole-corpus (~50MB) response.
    const pageSize = 500;
    const all: Array<{ id: number; title: string; content: string; relative_path: string; root_name: string }> = [];
    for (let offset = 0; ; offset += pageSize) {
      const params = new URLSearchParams();
      if (options.root) params.append('root', options.root);
      params.append('for_pull', 'true');
      params.append('limit', String(pageSize));
      params.append('offset', String(offset));

      const result = await this.request<{ notes: any[] }>(
        'GET',
        `/api/mcp/notes?${params}`
      );
      all.push(...result.notes);
      if (result.notes.length < pageSize) break;
    }
    return all;
  }

  /**
   * Get note count by root for sync status
   */
  async getNoteCountByRoot(): Promise<Map<number, number>> {
    const result = await this.request<{ counts: Record<string, number> }>(
      'GET',
      '/api/mcp/notes/count-by-root'
    );
    return new Map(Object.entries(result.counts).map(([k, v]) => [parseInt(k), v]));
  }

  // ============================================
  // NOTES - WRITE (SYNC)
  // ============================================

  async upsertNote(
    file: LocalFile,
    metadata: { title?: string; description?: string; keywords?: string[] } = {},
    options: { force?: boolean; regenerateMetadata?: boolean; preserveMetadata?: boolean; lastSyncedHash?: string } = {}
  ): Promise<{ action: 'created' | 'updated' | 'skipped'; aiMetadataGenerated?: boolean; note_id?: number; space_unsorted?: boolean }> {
    const { force = false, regenerateMetadata = false, preserveMetadata = false, lastSyncedHash } = options;
    const body: Record<string, unknown> = { file, metadata, force, regenerateMetadata, preserveMetadata };
    if (lastSyncedHash !== undefined) body.lastSyncedHash = lastSyncedHash;
    // note_id and space_unsorted: a new note that no folder rule placed (TCK-2190).
    const result = await this.request<{ action: 'created' | 'updated' | 'skipped'; aiMetadataGenerated?: boolean; note_id?: number; space_unsorted?: boolean }>(
      'POST',
      '/api/mcp/notes/upsert',
      body
    );
    return result;
  }

  async logSyncOperation(options: SyncLogOptions): Promise<void> {
    await this.request('POST', '/api/mcp/sync/log', options);
  }

  // ============================================
  // EXAMS
  // ============================================

  /**
   * Create a real, DB-backed exam note (fillable answer markers + hidden
   * answer key in exam_notes, gradeable via POST /:id/exam/grade) from a
   * hand-authored ExamData object. Renders markdown+anchors locally via the
   * ported buildExamMarkdown so they can never drift from what the backend
   * expects.
   *
   * Deliberately does NOT go through the generic `request<T>()` helper: on a
   * 422 (malformed examData, per the backend's validateExamData gate) that
   * helper only forwards `error`, silently dropping `retryHint`/`rawSample` —
   * exactly the actionable feedback a caller needs to fix and retry. Folds
   * both into the thrown Error's message instead.
   */
  async createExamFromData(examData: ExamData): Promise<{
    noteId: number;
    questionMarks: Record<string, number | number[]>;
    nameMarkId: number;
  }> {
    const { markdown, anchors } = buildExamMarkdown(examData);
    const url = `${this.baseUrl}/api/notes/from-exam`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
        'X-Client-OS': CLIENT_OS,
      },
      body: JSON.stringify({ examData, markdown, anchors }),
    });

    const responseBody = await response.json().catch(() => ({})) as {
      error?: string;
      error_code?: string;
      retryHint?: string;
      rawSample?: string;
      noteId?: number;
      questionMarks?: Record<string, number | number[]>;
      nameMarkId?: number;
    };

    if (!response.ok) {
      const parts = [explainTokenError(response.status, responseBody, responseBody.error || `HTTP ${response.status}: ${response.statusText}`)];
      if (responseBody.retryHint) parts.push(`Retry hint: ${responseBody.retryHint}`);
      if (responseBody.rawSample) parts.push(`Raw sample: ${responseBody.rawSample}`);
      throw new Error(parts.join(' — '));
    }

    return {
      noteId: responseBody.noteId as number,
      questionMarks: responseBody.questionMarks ?? {},
      nameMarkId: responseBody.nameMarkId as number,
    };
  }

  // ============================================
  // METADATA ENHANCEMENT
  // ============================================

  async getNoteForEnhancement(id: number): Promise<{
    id: number;
    title: string;
    description: string | null;
    keywords: string[];
    aliases: string[];
    content: string;
    file_path: string;
    root_name: string;
    ai_enhanced_at: string | null;
    related_codes?: number[];
    related_codebases?: Codebase[];
  } | undefined> {
    try {
      const result = await this.request<{ note: any }>('GET', `/api/mcp/notes/${id}/for-enhancement`);
      return result.note;
    } catch {
      return undefined;
    }
  }

  /**
   * Apply metadata suggestions. The server's own message and error_code come back on a failure
   * (TCK-1987: they used to be swallowed into "Note may not exist"), and titleSkipped says that a
   * suggested title was not applied because the note's title comes from its frontmatter.
   */
  async updateNoteMetadata(
    id: number,
    metadata: {
      title?: string;
      description?: string;
      keywords?: string[];
      aliases?: string[];
    }
  ): Promise<MetadataUpdateResult> {
    try {
      const result = await this.requestWithCode<{ success?: boolean; title_skipped?: string }>('PUT', `/api/mcp/notes/${id}/metadata`, metadata);
      return { ok: true, titleSkipped: result.title_skipped === 'frontmatter' ? 'frontmatter' : null };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Rename a note: the server writes the title column, the frontmatter title and the first H1
   * (PUT /api/mcp/notes/:id/title, TCK-1987). Throws with the server's message and error_code.
   */
  async setNoteTitle(id: number, title: string): Promise<{ note: NoteTitleChange }> {
    return this.requestWithCode<{ note: NoteTitleChange }>('PUT', `/api/mcp/notes/${id}/title`, { title });
  }

  /** The note's text and hash, the marks on the text and the headings with their markers (TCK-2185). */
  async getNoteMarks(id: number): Promise<NoteMarksResult> {
    return this.requestWithCode<NoteMarksResult>('GET', `/api/mcp/notes/${id}/marks`);
  }

  /** Add ready marks on the text and marks on headings (TCK-2185). NOTE_CHANGED: read the note again. */
  async addNoteMarks(id: number, change: NoteMarksChange): Promise<AddNoteMarksResult> {
    return this.requestWithCode<AddNoteMarksResult>('POST', `/api/mcp/notes/${id}/marks`, change);
  }

  /** Remove marks that add_note_marks made and that the user did not change (TCK-2185). */
  async removeNoteMarks(id: number, named: { mark_ids?: number[]; heading_mark_ids?: number[] }): Promise<RemoveNoteMarksResult> {
    return this.requestWithCode<RemoveNoteMarksResult>('POST', `/api/mcp/notes/${id}/marks/remove`, named);
  }

  /** The headings of a note with their ids and markers (TCK-1913). */
  async getSectionMarkers(id: number): Promise<SectionMarkersResult> {
    return this.requestWithCode<SectionMarkersResult>('GET', `/api/mcp/notes/${id}/section-markers`);
  }

  /** Add, tick, untick or remove the check markers of the named headings (TCK-1913). */
  async setCheckMarkers(id: number, change: CheckMarkersChange): Promise<CheckMarkersResult> {
    return this.requestWithCode<CheckMarkersResult>('POST', `/api/mcp/notes/${id}/check-markers`, change);
  }

  /**
   * Update file metadata (file_size, hash) after pulling from cloud.
   * Phase32: prefer (root_id, relative_path); falls back to legacy file_path
   * if the caller hasn't been updated.
   */
  async updateFileMetadata(
    filePathOrIds: string | { rootId: number; relativePath: string },
    fileSize: number,
    hash: string
  ): Promise<boolean> {
    try {
      const body: Record<string, unknown> = { file_size: fileSize, hash };
      if (typeof filePathOrIds === 'string') {
        body.file_path = filePathOrIds;
      } else {
        body.root_id = filePathOrIds.rootId;
        body.relative_path = filePathOrIds.relativePath;
      }
      await this.request('PUT', '/api/mcp/notes/file-metadata', body);
      return true;
    } catch {
      return false;
    }
  }

  async getNotesNeedingEnhancement(options: {
    limit?: number;
    importantOnly?: boolean;
    root?: string;
    catalog?: string;
  } = {}): Promise<any[]> {
    const params = new URLSearchParams();
    if (options.limit) params.append('limit', String(options.limit));
    if (options.importantOnly) params.append('important_only', 'true');
    if (options.root) params.append('root', options.root);
    if (options.catalog) params.append('catalog', options.catalog);

    const result = await this.request<{ notes: any[] }>(
      'GET',
      `/api/mcp/notes/needing-enhancement?${params}`
    );
    return result.notes;
  }

  // ============================================
  // SCORES & RELATIONS
  // ============================================

  async updateImportanceScore(id: number, score: number): Promise<boolean> {
    try {
      await this.request('PUT', `/api/mcp/notes/${id}/importance`, { score });
      return true;
    } catch {
      return false;
    }
  }

  async updateQualityScore(id: number, score: number): Promise<boolean> {
    try {
      await this.request('PUT', `/api/mcp/notes/${id}/quality`, { score });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * REPLACES the note's whole relation set (the route clears the column, then writes).
   * No inverse relation is created on the target — backlinks are derived from the
   * one-way arrays, so there is nothing to write on the other side.
   */
  async updateRelations(
    id: number,
    relations: Array<{ type: string; target_id: number; context?: string }>
  ): Promise<{ updated: number }> {
    const result = await this.request<{ success: boolean; updated: number }>(
      'PUT',
      `/api/mcp/notes/${id}/relations`,
      { relations }
    );
    return { updated: result.updated ?? relations.length };
  }

  async moveNote(
    id: number,
    newPath: string,
    options: { newRelativePath?: string; newRootName?: string } = {}
  ): Promise<{ id: number; file_path: string; root_name: string; relative_path: string } | null> {
    try {
      const result = await this.request<{ note: { id: number; file_path: string; root_name: string; relative_path: string } }>(
        'PUT',
        `/api/mcp/notes/${id}/move`,
        {
          new_path: newPath,
          new_relative_path: options.newRelativePath,
          new_root_name: options.newRootName,
        }
      );
      return result.note;
    } catch {
      return null;
    }
  }

  async updateNoteSignals(
    id: number,
    signals: { is_favorite?: boolean; points?: number; is_flagged?: boolean }
  ): Promise<boolean> {
    try {
      await this.request('PUT', `/api/mcp/notes/${id}/signals`, signals);
      return true;
    } catch {
      return false;
    }
  }

  async trashNote(id: number): Promise<boolean> {
    try {
      await this.request('PUT', `/api/mcp/notes/${id}/trash`, {});
      return true;
    } catch {
      return false;
    }
  }

  async getNoteForScoring(id: number): Promise<any | undefined> {
    // Same as getNoteForEnhancement for now
    return this.getNoteForEnhancement(id);
  }

  // ============================================
  // READING SIGNALS AND RELATION CANDIDATES (TCK-1884)
  // ============================================

  /** The caller's reading signals of each note (focus time, read days, marks, tier, score). */
  async getReadingSignals(noteIds: number[]): Promise<ReadingSignals[]> {
    const result = await this.request<{ signals: ReadingSignals[] }>(
      'POST', '/api/mcp/notes/reading-signals', { note_ids: noteIds }
    );
    return result.signals;
  }

  /** The caller's notes with reading activity, best read first. */
  async listMostReadNotes(options: { codebaseId?: number; query?: string; root?: string; limit?: number } = {}): Promise<ReadingSignals[]> {
    const params = new URLSearchParams();
    if (options.codebaseId !== undefined) params.append('codebase_id', String(options.codebaseId));
    if (options.query) params.append('q', options.query);
    if (options.root) params.append('root', options.root);
    if (options.limit) params.append('limit', String(options.limit));
    const result = await this.request<{ notes: ReadingSignals[] }>('GET', `/api/mcp/notes/most-read?${params}`);
    return result.notes;
  }

  /** Ranked relation candidates for a note, with sources, reasons and the accept rule. */
  async getRelationCandidates(noteId: number, options: { limit?: number } = {}): Promise<RelationCandidate[]> {
    const params = new URLSearchParams();
    if (options.limit) params.append('limit', String(options.limit));
    const result = await this.request<{ candidates: RelationCandidate[] }>(
      'GET', `/api/mcp/notes/${noteId}/relation-candidates?${params}`
    );
    return result.candidates;
  }

  // ============================================
  // EMBEDDINGS
  // ============================================

  async getNotesWithoutEmbeddings(options: { limit?: number; root?: string; stale?: boolean } = {}): Promise<any[]> {
    const params = new URLSearchParams();
    if (options.limit) params.append('limit', String(options.limit));
    if (options.root) params.append('root', options.root);
    // stale: also notes embedded from an older text version; each note then carries the
    // server-built embedding_text and embedding_text_version to embed and send back (TCK-1884).
    if (options.stale) params.append('stale', 'true');

    const result = await this.request<{ notes: any[] }>(
      'GET',
      `/api/mcp/notes/without-embeddings?${params}`
    );
    return result.notes;
  }

  async updateNoteEmbedding(id: number, embedding: number[], textVersion?: number): Promise<boolean> {
    try {
      await this.request('PUT', `/api/mcp/notes/${id}/embedding`, { embedding, text_version: textVersion });
      return true;
    } catch {
      return false;
    }
  }

  async searchByEmbedding(
    embedding: number[],
    options: { limit?: number; root?: string; minSimilarity?: number } = {}
  ): Promise<any[]> {
    const result = await this.request<{ notes: any[] }>(
      'POST',
      '/api/mcp/notes/search-semantic',
      { embedding, ...options }
    );
    return result.notes;
  }

  async findSimilarNotes(
    noteId: number,
    options: { limit?: number; includeCaptures?: boolean } = {}
  ): Promise<any[]> {
    const params = new URLSearchParams();
    if (options.limit) params.append('limit', String(options.limit));
    if (options.includeCaptures) params.append('include_captures', 'true');

    const result = await this.request<{ notes: any[] }>(
      'GET',
      `/api/mcp/notes/${noteId}/similar?${params}`
    );
    return result.notes;
  }

  async getNoteEmbedding(id: number): Promise<{ id: number; embedding: number[] } | undefined> {
    // Get note and extract embedding if present
    const note = await this.getNote(id);
    if (!note) return undefined;
    // Embedding is not returned in standard note response for size reasons
    return undefined;
  }

  async getEmbeddingStats(): Promise<{
    total: number;
    withEmbeddings: number;
    withoutEmbeddings: number;
    staleEmbeddings?: number;
  }> {
    const result = await this.request<{
      total: number;
      withEmbeddings: number;
      withoutEmbeddings: number;
      staleEmbeddings?: number;
    }>('GET', '/api/mcp/stats/embeddings');
    return result;
  }

  // ============================================
  // STATUS & SETTINGS
  // ============================================

  async getLastSyncTime(): Promise<string | null> {
    const result = await this.request<{ lastSyncTime: string | null }>('GET', '/api/mcp/status');
    return result.lastSyncTime;
  }

  async setLastSyncTime(timestamp: string): Promise<void> {
    // This is typically handled by logSyncOperation
    // Not directly exposed via API for now
  }

  async getKnowledgeBaseStats(options: { limit?: number; root?: string } = {}): Promise<any> {
    const params = new URLSearchParams();
    if (options.limit) params.append('limit', String(options.limit));
    if (options.root) params.append('root', options.root);

    return this.request('GET', `/api/mcp/analyze?${params}`);
  }

  async getSyncLogs(rootId?: number, limit: number = 10): Promise<any[]> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (rootId) params.append('root_id', String(rootId));

    // Note: This endpoint is on the main API, not /api/mcp
    const result = await this.request<{ logs: any[] }>(
      'GET',
      `/api/sync-logs?${params}`
    );
    return result.logs;
  }

  // ============================================
  // UTILITIES
  // ============================================

  /**
   * Normalize line endings to LF for cross-platform consistency
   * Matches backend behavior in src/backend/routes/mcp.ts
   */
  static normalizeLineEndings(content: string): string {
    return content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  // ─── Daily News Methods ───

  async getNewsPreferences(): Promise<any> {
    const [settings, sources, seeds] = await Promise.all([
      this.request<any>('GET', '/api/news/settings'),
      this.request<any>('GET', '/api/news/sources'),
      this.request<any>('GET', '/api/news/seeds'),
    ]);
    return {
      settings: settings.settings,
      sources: sources.sources,
      seeds: seeds.seeds,
    };
  }

  async updateNewsPreferences(data: {
    settings?: { preferred_language?: string; daily_article_limit?: number };
    preferences?: any;
  }): Promise<void> {
    if (data.settings) {
      await this.request('PATCH', '/api/news/settings', data.settings);
    }
    if (data.preferences) {
      await this.request('POST', '/api/news/preferences/import', { preferences: data.preferences });
    }
  }

  async addNewsSource(data: {
    name: string;
    url: string;
    domain?: string;
    topic?: string;
    language?: string;
    source_type?: string;
  }): Promise<any> {
    return this.request('POST', '/api/news/sources', data);
  }

  /**
   * Compute SHA-256 hash of content (for sync comparison)
   * Static method - can be used without API call
   * Note: Normalizes line endings to match backend hash computation
   */
  static computeHash(content: string): string {
    return crypto.createHash('sha256').update(NoesisClient.normalizeLineEndings(content), 'utf8').digest('hex');
  }

  // ============================================
  // LIVE CHAT REVIEW (TCK-1908)
  // ============================================
  // The user's recorded Live conversations, for the live_chat_* tools (/api/mcp/live-voice).
  // requestWithCode keeps the server's error_code (NOT_FOUND, VALIDATION) in the thrown message.

  async listLiveChats(opts: { limit?: number; offset?: number; unreadOnly?: boolean } = {}): Promise<LiveChatList> {
    const q = new URLSearchParams();
    if (opts.limit !== undefined) q.set('limit', String(opts.limit));
    if (opts.offset !== undefined) q.set('offset', String(opts.offset));
    q.set('unread', opts.unreadOnly ? 'only' : 'all');
    return this.requestWithCode<LiveChatList>('GET', `/api/mcp/live-voice/conversations?${q}`);
  }

  async getLiveChat(id: number, opts: { afterSeq?: number; limit?: number } = {}): Promise<LiveChatPage> {
    const q = new URLSearchParams();
    if (opts.afterSeq !== undefined) q.set('after_seq', String(opts.afterSeq));
    if (opts.limit !== undefined) q.set('limit', String(opts.limit));
    const qs = q.toString();
    return this.requestWithCode<LiveChatPage>('GET', `/api/mcp/live-voice/conversations/${id}${qs ? `?${qs}` : ''}`);
  }

  /** Mark conversations read (with each one's `seen` mark, when known) or unread. All or nothing. */
  async markLiveChats(read: boolean, conversations: Array<{ id: number; seen?: string }>): Promise<{ updated: number }> {
    return this.requestWithCode('POST', '/api/mcp/live-voice/conversations/read', { read, conversations });
  }

  /** Delete a conversation's turns; its row stays, so usage metering keeps working. */
  async deleteLiveChat(id: number): Promise<{ deleted_turns: number }> {
    return this.requestWithCode('DELETE', `/api/mcp/live-voice/conversations/${id}`);
  }

  async getLiveChatRecording(): Promise<{ on: boolean }> {
    return this.requestWithCode('GET', '/api/mcp/live-voice/recording');
  }

  async setLiveChatRecording(on: boolean): Promise<{ on: boolean }> {
    return this.requestWithCode('PUT', '/api/mcp/live-voice/recording', { on });
  }

  /** The user's own words, oldest conversation first, in pages (TCK-1949, GET /api/mcp/live-voice/speech). */
  async getLiveSpeech(
    opts: { after?: number; id?: number; afterSeq?: number; since?: string; until?: string; limit?: number } = {},
  ): Promise<LiveSpeechPage> {
    const q = new URLSearchParams();
    if (opts.after !== undefined) q.set('after', String(opts.after));
    if (opts.id !== undefined) q.set('id', String(opts.id));
    if (opts.afterSeq !== undefined) q.set('after_seq', String(opts.afterSeq));
    if (opts.since !== undefined) q.set('since', opts.since);
    if (opts.until !== undefined) q.set('until', opts.until);
    if (opts.limit !== undefined) q.set('limit', String(opts.limit));
    const qs = q.toString();
    return this.requestWithCode<LiveSpeechPage>('GET', `/api/mcp/live-voice/speech${qs ? `?${qs}` : ''}`);
  }

  // ============================================
  // SMART LINKS (TCK-1883)
  // ============================================

  async getSmartLinkSettings(): Promise<SmartLinkSettingsInput> {
    return (await this.request<{ settings: SmartLinkSettingsInput }>('GET', '/api/smart-links/settings')).settings;
  }

  /** Save the whole object; the answer carries the previous settings for a rollback. */
  async saveSmartLinkSettings(settings: SmartLinkSettingsInput): Promise<{ settings: SmartLinkSettingsInput; previous: SmartLinkSettingsInput }> {
    return this.request('PUT', '/api/smart-links/settings', { settings });
  }

  async scanSmartLinkTypes(): Promise<SmartLinkScanResult> {
    return this.request<SmartLinkScanResult>('GET', '/api/smart-links/scan');
  }

  /** Try samples against the saved settings, or candidate ones (a dry run: nothing is saved). */
  async testSmartLinks(samples: string[], settings?: SmartLinkSettingsInput): Promise<SmartLinkTestResult[]> {
    const body = await this.request<{ results: SmartLinkTestResult[] }>('POST', '/api/smart-links/test', {
      samples,
      ...(settings ? { settings } : {}),
    });
    return body.results;
  }

  /** What "Make smart links in this note" would change — read-only. */
  async previewSmartLinksInNote(noteId: number, settings?: SmartLinkSettingsInput): Promise<SmartLinkPreviewItem[]> {
    const body = await this.request<{ items: SmartLinkPreviewItem[] }>(
      'POST',
      `/api/smart-links/notes/${noteId}/preview`,
      settings ? { settings } : {},
    );
    return body.items;
  }

  // ============================================
  // NAVIS
  // ============================================

  async listNavis(): Promise<{ navis: Navi[]; templates: Navi[]; default_navi_id: number | null }> {
    return this.request<{ navis: Navi[]; templates: Navi[]; default_navi_id: number | null }>(
      'GET',
      '/api/navis'
    );
  }

  async getNavi(id: number): Promise<Navi> {
    const result = await this.request<{ navi: Navi }>('GET', `/api/navis/${id}`);
    return result.navi;
  }

  async createNavi(body: CreateNaviInput): Promise<Navi> {
    const result = await this.request<{ navi: Navi }>('POST', '/api/navis', body);
    return result.navi;
  }

  async updateNavi(id: number, body: UpdateNaviInput): Promise<Navi> {
    const result = await this.request<{ navi: Navi }>('PUT', `/api/navis/${id}`, body);
    return result.navi;
  }

  async deleteNavi(id: number): Promise<void> {
    await this.request<{ success: boolean }>('DELETE', `/api/navis/${id}`);
  }

  // ============================================
  // USER SKILLS (TCK-1894)
  // ============================================

  async listUserSkills(): Promise<UserSkill[]> {
    const result = await this.request<{ skills: UserSkill[] }>('GET', '/api/user-skills');
    return result.skills;
  }

  /** Create or fully replace the caller's skill with this name (fields left empty are cleared). */
  async upsertUserSkill(name: string, body: UpsertUserSkillInput): Promise<{ skill: UserSkill; created: boolean }> {
    return this.request<{ skill: UserSkill; created: boolean }>(
      'PUT',
      `/api/user-skills/by-name/${encodeURIComponent(name)}`,
      body
    );
  }

  async deleteUserSkill(name: string): Promise<void> {
    await this.request<{ success: boolean }>('DELETE', `/api/user-skills/by-name/${encodeURIComponent(name)}`);
  }

  async duplicateNavi(id: number, name?: string): Promise<Navi> {
    const result = await this.request<{ navi: Navi }>(
      'POST',
      `/api/navis/${id}/duplicate`,
      name ? { name } : {}
    );
    return result.navi;
  }

  /**
   * Close the client (no-op for HTTP client)
   */
  async close(): Promise<void> {
    // No-op - HTTP client doesn't need cleanup
  }

  // ── Backlog v2 (loop surface /api/mcp/backlog) — thin passthroughs; semantics live server-side ──

  async backlogList(params: { stage?: string; status?: string; q?: string; space?: string; tag?: string } = {}): Promise<any> {
    const qs = new URLSearchParams();
    if (params.stage) qs.set('stage', params.stage);
    if (params.status) qs.set('status', params.status);
    if (params.q) qs.set('q', params.q);
    if (params.space) qs.set('space', params.space);
    if (params.tag !== undefined) qs.set('tag', params.tag);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request('GET', `/api/mcp/backlog/issues${suffix}`);
  }

  // ── Note spaces (TCK-2190). A space is named by its id, its name or "default". A locked space does not exist
  // here. The error code (SPACE_NOT_FOUND, NOT_FOUND, SPACE_LOCKED) stays in the message. ──

  async noteSpaces(): Promise<{ spaces: NoteSpace[] }> {
    return this.requestWithCode<{ spaces: NoteSpace[] }>('GET', '/api/mcp/note-spaces');
  }

  async describeNoteSpace(space: string, description: string | null): Promise<{ space: NoteSpace }> {
    return this.requestWithCode<{ space: NoteSpace }>('PATCH', `/api/mcp/note-spaces/${encodeURIComponent(space)}`, { description });
  }

  async moveNotesToSpace(space: string | number, noteIds: number[]): Promise<{ moved: number; space: { id: number; name: string } }> {
    return this.requestWithCode('POST', '/api/mcp/note-spaces/move', { space, note_ids: noteIds });
  }

  async listSpaceNotes(space: string, page: { after?: number; limit?: number } = {}): Promise<NoteSpaceNotesPage> {
    const qs = new URLSearchParams();
    if (page.after !== undefined) qs.set('after', String(page.after));
    if (page.limit !== undefined) qs.set('limit', String(page.limit));
    const query = qs.toString();
    return this.requestWithCode<NoteSpaceNotesPage>('GET', `/api/mcp/note-spaces/${encodeURIComponent(space)}/notes${query ? `?${query}` : ''}`);
  }

  // ── Jot spaces (2.22.0, TCK-1950). A space is named by its id, its name or "default". The error
  // code (SPACE_NAME_TAKEN, DEFAULT_SPACE_DELETE, SPACE_NOT_FOUND) stays in the message. ──

  async backlogSpaces(): Promise<any> {
    return this.requestWithCode('GET', '/api/mcp/backlog/spaces');
  }

  async backlogCreateSpace(body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', '/api/mcp/backlog/spaces', body);
  }

  async backlogUpdateSpace(space: string, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('PATCH', `/api/mcp/backlog/spaces/${encodeURIComponent(space)}`, body);
  }

  async backlogDeleteSpace(space: string): Promise<any> {
    return this.requestWithCode('DELETE', `/api/mcp/backlog/spaces/${encodeURIComponent(space)}`);
  }

  async backlogMoveTickets(body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', '/api/mcp/backlog/move', body);
  }

  async backlogGet(key: string): Promise<any> {
    return this.request('GET', `/api/mcp/backlog/issues/${encodeURIComponent(key)}`);
  }

  /**
   * Download one picture linked from a Jot ticket (TCK-1845), for backlog_get's image
   * blocks. Only a /api/note-images/ link on THIS Noesis server is fetched: the route is
   * public (the token in the path is the secret), so no API token is sent, and a link to
   * any other host is never followed from here. The server may redirect to blob storage.
   */
  async fetchTicketPicture(url: string): Promise<PictureFetch> {
    let target: URL;
    try {
      target = new URL(url, `${this.baseUrl}/`);
    } catch {
      return { ok: false, reason: 'not a valid URL' };
    }
    if (target.origin !== new URL(this.baseUrl).origin || !target.pathname.startsWith('/api/note-images/')) {
      return { ok: false, reason: 'not a picture on this Noesis server' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(target, { redirect: 'follow', signal: controller.signal });
      if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
      const mimeType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!READABLE_PICTURE_TYPES.includes(mimeType)) {
        return { ok: false, reason: `a ${mimeType || 'file of unknown type'} cannot be shown as an image` };
      }
      const declared = Number(response.headers.get('content-length') || 0);
      if (declared > MAX_PICTURE_BYTES) return { ok: false, reason: tooBig(declared) };
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > MAX_PICTURE_BYTES) return { ok: false, reason: tooBig(bytes.length) };
      return { ok: true, data: bytes.toString('base64'), mimeType, bytes: bytes.length };
    } catch (e) {
      return { ok: false, reason: controller.signal.aborted ? 'timed out after 10 s' : (e as Error).message };
    } finally {
      clearTimeout(timer);
    }
  }

  async backlogCreate(body: Record<string, unknown>): Promise<any> {
    return this.request('POST', '/api/mcp/backlog/issues', body);
  }

  async backlogPatch(key: string, body: Record<string, unknown>): Promise<any> {
    return this.request('PATCH', `/api/mcp/backlog/issues/${encodeURIComponent(key)}`, body);
  }

  async backlogSetStage(key: string, to: string, reason?: string): Promise<any> {
    return this.request('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/stage`, { to, reason });
  }

  async backlogPlanIncrements(key: string, increments: Array<Record<string, unknown>>): Promise<any> {
    return this.request('PUT', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/increments`, { increments });
  }

  async backlogReportIncrement(key: string, sequence: number, body: Record<string, unknown>): Promise<any> {
    return this.request('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/increments/${sequence}/report`, body);
  }

  async backlogControl(key: string, afterMessageId?: number): Promise<any> {
    const suffix = afterMessageId ? `?after_message_id=${afterMessageId}` : '';
    return this.request('GET', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/control${suffix}`);
  }

  async backlogPostMessage(key: string, body: Record<string, unknown>): Promise<any> {
    return this.request('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/messages`, body);
  }

  async backlogAppendEvent(key: string, body: Record<string, unknown>): Promise<any> {
    return this.request('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/events`, body);
  }

  // ── Jot work status + Claude Code binding + refinement (2.5.0) ──
  // These keep the server's error_code and details in the thrown message: the caller
  // (a Claude Code session) must tell BOUND_ELSEWHERE from SESSION_BUSY from
  // REFINE_LENGTH, and see the other computer's name or the word bounds.

  private async requestWithCode<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        'Authorization': `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
        'X-Client-OS': CLIENT_OS,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw await this.errorWithCode(response);
    return response.json() as Promise<T>;
  }

  /** What the user has set up, and what is missing (TCK-2154). */
  async getSetupStatus(): Promise<SetupStatus> {
    return this.requestWithCode('GET', '/api/mcp/setup-status');
  }

  /** The error of a refused request: the server's message, its error_code and its details. */
  private async errorWithCode(response: Response): Promise<NoesisApiError> {
    const errorBody = await response.json().catch(() => ({})) as {
      error?: string; error_code?: string; details?: Record<string, unknown>;
    };
    const base = explainTokenError(response.status, errorBody, errorBody.error || `HTTP ${response.status}: ${response.statusText}`);
    const code = errorBody.error_code ? ` [${errorBody.error_code}]` : '';
    const details = errorBody.details ? ` ${JSON.stringify(errorBody.details)}` : '';
    return new NoesisApiError(`${base}${code}${details}`, response.status, errorBody.error_code ?? null, errorBody.details);
  }

  /**
   * Upload one picture for a note (POST /api/mcp/note-images, TCK-1936), as multipart bytes. The
   * name travels as a text field too: a multipart file name is not reliably UTF-8. Throws with the
   * server's message.
   */
  async uploadNoteImage(bytes: Buffer, filename: string, mimeType: string): Promise<{ url: string; reused: boolean }> {
    const form = new FormData();
    form.append('filename', filename);
    form.append('file', new Blob([new Uint8Array(bytes)], { type: mimeType }), 'image');
    const response = await fetch(`${this.baseUrl}/api/mcp/note-images`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${this.apiToken}`, 'X-Client-OS': CLIENT_OS },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw await this.errorWithCode(response);
    return response.json() as Promise<{ url: string; reused: boolean }>;
  }

  async backlogBind(key: string, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/binding`, body);
  }

  async backlogUnbind(key: string, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('DELETE', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/binding`, body);
  }

  async backlogSetStatus(key: string, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/status`, body);
  }

  async backlogShip(key: string, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/shipped`, body);
  }

  /** The note-refining session is done: its result, and the ticket is Shipped (TCK-2125). */
  async backlogFinishRefinement(key: string, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/refinement`, body);
  }

  /** Mark a ticket Merged into another ticket (2.10.0). */
  async backlogMerge(key: string, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/merge`, body);
  }

  async backlogRefine(key: string, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('PUT', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/refined`, body);
  }

  /** The team lead gut of a bound ticket (2.8.0). */
  async backlogSetGut(key: string, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('PUT', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/gut`, body);
  }

  /** TCK-1866: a ticket's components, the full list (any stage; no session needed). */
  async backlogSetComponents(key: string, components: string[]): Promise<any> {
    return this.requestWithCode('PUT', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/components`, { components });
  }

  /** TCK-2095: every tag in use with its number of tickets; with `space`, only that Jot space. */
  async backlogTags(space?: string): Promise<any> {
    return this.requestWithCode('GET', `/api/mcp/backlog/tags${space === undefined ? '' : `?space=${encodeURIComponent(space)}`}`);
  }

  /** TCK-2095: adds tags to, and removes tags from, one or many tickets, all of them or none. */
  async backlogChangeTags(body: { keys: string[]; add?: string[]; remove?: string[] }): Promise<any> {
    return this.requestWithCode('POST', '/api/mcp/backlog/tags', body);
  }

  /** TCK-1866: links two of the user's tickets, both ways. TCK-1890: `first` names the ticket of the two that
   *  goes first; null removes the order; leaving it out keeps the order as it is. */
  async backlogLink(key: string, other: string, first?: string | null): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/links`, {
      key: other,
      ...(first !== undefined ? { first } : {}),
    });
  }

  /** TCK-1866: removes the link between two tickets. */
  async backlogUnlink(key: string, other: string): Promise<any> {
    return this.requestWithCode('DELETE', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/links/${encodeURIComponent(other)}`);
  }

  /** TCK-1907: adds or refreshes a ticket's Jira and note links; removes none. Answers the ticket's refs. */
  async backlogAddRefs(key: string, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/refs`, body);
  }

  /** TCK-1907: removes the given Jira keys and note ids from a ticket's links. Answers the ticket's refs. */
  async backlogRemoveRefs(key: string, body: { jira: string[]; notes: number[] }): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/backlog/issues/${encodeURIComponent(key)}/refs/remove`, body);
  }

  // ── Chief of Staff (TCK-1890): /api/mcp/coordination. Owner gates have no method here. ──

  /** Record a judgment call or an owner-gate decision; the server computes the level and the outcome. */
  async coordDecide(body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', '/api/mcp/coordination/decisions', body);
  }

  async coordDecisionGet(id: number): Promise<any> {
    return this.requestWithCode('GET', `/api/mcp/coordination/decisions/${encodeURIComponent(String(id))}`);
  }

  async coordDecisions(filter: { status?: string; category?: string; ticket?: string; limit?: number } & CoordScope = {}): Promise<any> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v !== undefined && v !== null) q.set(k, String(v));
    const qs = q.toString();
    return this.requestWithCode('GET', `/api/mcp/coordination/decisions${qs ? `?${qs}` : ''}`);
  }

  async coordPolicy(): Promise<any> {
    return this.requestWithCode('GET', '/api/mcp/coordination/policy');
  }

  /** acquire, heartbeat or release one lease. */
  async coordLease(resource: string, action: 'acquire' | 'heartbeat' | 'release', body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/coordination/leases/${encodeURIComponent(resource)}/${action}`, body);
  }

  async coordLeases(scope: CoordScope = {}): Promise<any> {
    return this.requestWithCode('GET', `/api/mcp/coordination/leases${scopeQuery(scope)}`);
  }

  async coordAllocateMcpVersion(body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', '/api/mcp/coordination/allocations/mcp-version', body);
  }

  /** This session reports in: its state, ticket, folder and machine. Never a token. */
  async coordSessionHeartbeat(body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', '/api/mcp/coordination/sessions/heartbeat', body);
  }

  async coordSessions(scope: CoordScope = {}): Promise<any> {
    return this.requestWithCode('GET', `/api/mcp/coordination/sessions${scopeQuery(scope)}`);
  }

  /** TCK-1926: the questions and plan approvals that ticket sessions hold, the oldest first; TCK-1907: of one space. */
  async coordRequests(scope: CoordScope = {}): Promise<any> {
    return this.requestWithCode('GET', `/api/mcp/coordination/requests${scopeQuery(scope)}`);
  }

  /** TCK-1926: the Chief answers one (the server checks the role, the route and the ticket). */
  async coordAnswerRequest(id: number, body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/coordination/requests/${encodeURIComponent(String(id))}/answer`, body);
  }

  /** A plain message to one session, or to every session; or a pause or continue from the Chief of Staff (TCK-2000). Any other session's pause or continue is 409 OWNER_GATE. */
  async coordMessage(body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', '/api/mcp/coordination/messages', body);
  }

  /** TCK-1907, TCK-2065: the Chiefs chat. With `since`, a page of the whole thread after it; without, this Chief's unread posts (its read cursor moves). */
  async coordChannel(session: string, opts: { since?: number; limit?: number } = {}): Promise<any> {
    const q = new URLSearchParams({ session });
    if (opts.since !== undefined) q.set('since', String(opts.since));
    if (opts.limit !== undefined) q.set('limit', String(opts.limit));
    return this.requestWithCode('GET', `/api/mcp/coordination/channel?${q.toString()}`);
  }

  /** TCK-1907: a Chief posts to the Chiefs channel, to one space or to "all"; TCK-2065: or to one Chief by name, optionally as a reply. */
  async coordChannelPost(body: { session_id: string; to?: string; to_name?: string; reply_to?: number; body: string }): Promise<any> {
    return this.requestWithCode('POST', '/api/mcp/coordination/channel', body);
  }

  // ── The Chiefs messenger (TCK-2069): a Chief sees only the chats it is in. ──

  async chatList(session: string): Promise<any> {
    return this.requestWithCode('GET', `/api/mcp/coordination/chats?${new URLSearchParams({ session })}`);
  }

  /** Everything new for this Chief in one answer: its name, the pause, and each chat with unread messages or changes. */
  async chatNews(session: string): Promise<any> {
    return this.requestWithCode('GET', `/api/mcp/coordination/chats/news?${new URLSearchParams({ session })}`);
  }

  /** Takes back an upload that was not sent. */
  async chatDropFile(session: string, chat: number, file: number): Promise<any> {
    return this.requestWithCode('DELETE', `/api/mcp/coordination/chats/${chat}/files/${file}?${new URLSearchParams({ session })}`);
  }

  /** The unread messages of a chat, which are read then; with `before`, the older ones, which changes nothing. */
  async chatRead(session: string, chat: number, opts: { before?: number; limit?: number } = {}): Promise<any> {
    const q = new URLSearchParams({ session });
    if (opts.before !== undefined) q.set('before', String(opts.before));
    if (opts.limit !== undefined) q.set('limit', String(opts.limit));
    return this.requestWithCode('GET', `/api/mcp/coordination/chats/${chat}/messages?${q}`);
  }

  async chatSend(chat: number, body: { session_id: string; body: string; reply_to?: number; files?: number[] }): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/coordination/chats/${chat}/messages`, body);
  }

  async chatReact(chat: number, message: number, body: { session_id: string; emoji: string; on?: boolean }): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/coordination/chats/${chat}/messages/${message}/reactions`, body);
  }

  async chatUpload(chat: number, body: { session_id: string; filename: string; mime_type: string; data: string }): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/coordination/chats/${chat}/files`, body);
  }

  /** The bytes of a file, and its name from the answer's header. */
  async chatFile(session: string, chat: number, file: number, signal?: AbortSignal): Promise<{ bytes: Buffer; filename: string }> {
    const response = await fetch(`${this.baseUrl}/api/mcp/coordination/chats/${chat}/files/${file}?${new URLSearchParams({ session })}`, {
      headers: { 'Authorization': `Bearer ${this.apiToken}`, 'X-Client-OS': CLIENT_OS },
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { error?: string; error_code?: string };
      throw new NoesisApiError(`${body.error ?? `HTTP ${response.status}`}${body.error_code ? ` [${body.error_code}]` : ''}`, response.status, body.error_code ?? null);
    }
    const name = /filename\*=UTF-8''([^;]+)/.exec(response.headers.get('content-disposition') ?? '')?.[1];
    let filename = 'file';
    try {
      if (name) filename = decodeURIComponent(name);
    } catch { /* a name that cannot be decoded: the plain one stays */ }
    return { bytes: Buffer.from(await response.arrayBuffer()), filename };
  }

  /** One session's messages after the cursor, the next cursor, and the pause flag. */
  async coordInbox(session: string, opts: { since?: number; limit?: number } = {}): Promise<any> {
    // chats=1: this package reads the Chiefs messenger with coord_chat, so the inbox leaves the posts of All Chiefs out
    // and nothing comes twice (TCK-2069). An older server ignores the mark.
    const q = new URLSearchParams({ session, chats: '1' });
    if (opts.since !== undefined) q.set('since', String(opts.since));
    if (opts.limit !== undefined) q.set('limit', String(opts.limit));
    return this.requestWithCode('GET', `/api/mcp/coordination/inbox?${q.toString()}`);
  }

  /** One scanner report: the whole picture of the conflicts now; TCK-1907: of the reporting session's space. */
  async coordReport(conflicts: unknown[], extra: { session_id?: string } = {}): Promise<any> {
    return this.requestWithCode('POST', '/api/mcp/coordination/report', { conflicts, ...extra });
  }

  async coordConflicts(all = false, scope: CoordScope = {}): Promise<any> {
    const q = new URLSearchParams();
    if (all) q.set('all', 'true');
    for (const [k, v] of Object.entries(scope)) if (v !== undefined) q.set(k, v);
    const qs = q.toString();
    return this.requestWithCode('GET', `/api/mcp/coordination/conflicts${qs ? `?${qs}` : ''}`);
  }

  /** This loop's dev-port slot (a backend port, a frontend port and a .localhost host), or give it back. */
  async coordPort(action: 'get' | 'release', body: Record<string, unknown>): Promise<any> {
    return this.requestWithCode('POST', `/api/mcp/coordination/allocations/port${action === 'release' ? '/release' : ''}`, body);
  }

}

/** TCK-1907: a coordination list's scope: one space (a name, an id, "default" or "all"), or the calling session's space. */
export interface CoordScope {
  space?: string;
  session?: string;
}

/** `?space=…` or `?session=…` (or nothing) for a coordination list. */
function scopeQuery(scope: CoordScope): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(scope)) if (v !== undefined) q.set(k, v);
  const qs = q.toString();
  return qs ? `?${qs}` : '';
}

// ── Smart links (TCK-1883) — the server's shapes, as these tools use them ──────────────────

/** A recorded Live conversation as the review list shows it (TCK-1908, GET /api/mcp/live-voice/conversations). */
export interface LiveChatEntry {
  id: number;
  started_at: string;
  ended_at: string | null;
  end_reason: string | null;
  duration_seconds: number;
  turn_count: number;
  unread: boolean;
  in_progress: boolean;
  reviewed_at: string | null;
  /** The last save time, exact to the µs: pass it back to mark-read so later turns stay unread. */
  seen: string | null;
  places: Array<{ page: string; note_id?: number; title?: string | null }>;
  signals: {
    tool_errors: number;
    empty_searches: number;
    cut_off_replies: number;
    no_answer: number;
    reconnects: number;
    slow_first_words: number;
    error_end: boolean;
    tickets_added: number;
  };
}

export interface LiveChatList {
  conversations: LiveChatEntry[];
  total: number;
  unread_total: number;
}

export interface LiveChatTurn {
  seq: number;
  at: string;
  kind: 'user' | 'live' | 'tool' | 'page' | 'event' | string;
  text: string;
  data: Record<string, unknown> | null;
  note_title?: string | null;
}

export interface LiveChatPage {
  conversation: LiveChatEntry;
  turns: LiveChatTurn[];
  next_after_seq: number | null;
}

/** One thing the user said (TCK-1949): their turns that belong together, joined. */
export interface LiveUtterance {
  seq_from: number;
  seq_to: number;
  at: string;
  source: 'spoken' | 'typed' | 'wake' | string;
  text: string;
  /** The end of Live's last words before the user spoke; null when Live had not spoken yet. */
  live_before: string | null;
}

export interface LiveSpeechPage {
  conversations: Array<LiveChatEntry & { utterances: LiveUtterance[]; cut: boolean }>;
  next_after: number | null;
  next_in_conversation: { id: number; after_seq: number } | null;
  in_progress_left_out: number;
  held_back_from: number | null;
}

export interface SmartLinkTypeInput {
  id: string;
  preset: 'jira' | 'github' | 'noesis' | 'web' | 'custom';
  host?: string;
  projects?: string[];
  owner?: string;
  repo?: string;
  [field: string]: unknown;
}

export interface SmartLinkSettingsInput {
  enabled: boolean;
  types: SmartLinkTypeInput[];
}

export interface SmartLinkScanResult {
  jira: { host: string; total: number; projects: { key: string; count: number }[] }[];
  github: { host: string; owner: string; repo: string; count: number }[];
  noesisLinks: number;
  otherSites: { host: string; count: number }[];
  proposals: { type: SmartLinkTypeInput; selected: boolean; count: number }[];
}

export interface SmartLinkTestResult {
  input: string;
  match: { typeId: string; preset: string; id: string | null; href: string | null; form: string } | null;
  title: string | null;
  titleStatus: string;
  lineStart: { style: string; linkText: string; after: string } | null;
  inSentence: { style: string; linkText: string; after: string } | null;
}

export interface SmartLinkPreviewItem {
  line: number;
  original: string;
  replacement: string | null;
  href: string | null;
  title: string | null;
  titleStatus: string;
  typeId: string | null;
  style: string | null;
}
