/**
 * SyncStateManager - Hash-based three-way sync comparison + baseline content store
 *
 * State JSON at {rootPath}/.noesis/.sync-state.json:
 *   v1 (legacy): { version: 1, hashes: { relPath: hash } }
 *   v2 (current): { version: 2, entries: { relPath: { hash, lastSyncedAt } } }
 * Both are accepted on load; v1 is rewritten as v2 on next save.
 *
 * Baseline content: {rootPath}/.noesis/baseline/{relPath} mirrors the exact markdown
 * last successfully synced. Required by the MCP three-tier conflict cascade
 * (anchor reapply → node-diff3 → structured BASE/LOCAL/CLOUD report).
 *
 * Conflict record (TCK-1996): when the cascade reports a conflict, the cloud text it was
 * reported on is kept at {rootPath}/.noesis/conflict/{relPath}, with its hash in the state's
 * `conflicts` map. `sync_notes(files, resolved: true)` merges the resolved file against it. Any
 * successful sync of the file (a new baseline) and the removal of its baseline drop the record.
 */

import * as fs from 'fs';
import * as path from 'path';
import { safeNotePath } from './safeNotePath.js';

interface SyncEntryV2 {
  hash: string;
  /** Server-returned `modified_at` from the last successful sync. Never client wall-clock. */
  lastSyncedAt: string | undefined;
}

interface SyncStateV2 {
  version: 2;
  entries: Record<string, SyncEntryV2>;
  /** Cloud hash of each file's recorded conflict (optional: older state files have none). */
  conflicts?: Record<string, string>;
}

/** The cloud text and hash a conflict was reported on. */
export interface ConflictCloud {
  hash: string;
  content: string;
}

interface SyncStateV1 {
  version: 1;
  hashes: Record<string, string>;
}

export type SyncDirection = 'skip' | 'push' | 'pull' | 'conflict';

/**
 * Determine sync direction using three-way hash comparison.
 *
 * Extra defense: when `cloudEditedOnlineAt` is newer than `baselineLastSyncedAt`,
 * cloud counts as changed-since-baseline even if the cloud hash happens to match
 * baseline (defense against hash collisions and metadata-only re-hash drift).
 */
export function determineSyncDirection(
  localHash: string,
  cloudHash: string,
  baselineHash: string | undefined,
  localMtime: number,
  cloudMtime: number,
  cloudEditedOnlineAt?: string | null,
  baselineLastSyncedAt?: string | undefined
): SyncDirection {
  // Same content on both sides — nothing to do
  if (localHash === cloudHash) return 'skip';

  // Baseline exists — three-way comparison
  if (baselineHash !== undefined) {
    const localChanged = localHash !== baselineHash;
    let cloudChanged = cloudHash !== baselineHash;

    // Defense: trust the explicit edited_online_at signal when it postdates baseline.
    if (
      !cloudChanged &&
      cloudEditedOnlineAt &&
      (!baselineLastSyncedAt || new Date(cloudEditedOnlineAt) > new Date(baselineLastSyncedAt))
    ) {
      cloudChanged = true;
    }

    if (localChanged && !cloudChanged) return 'push';
    if (!localChanged && cloudChanged) return 'pull';
    if (localChanged && cloudChanged) return 'conflict';
    return 'skip';
  }

  // No baseline — fall back to timestamp comparison (existing behavior)
  const TOLERANCE_MS = 1000;
  const timeDiff = localMtime - cloudMtime;
  if (Math.abs(timeDiff) < TOLERANCE_MS) return 'conflict';
  return timeDiff > 0 ? 'push' : 'pull';
}

export interface BaselineMeta {
  hash: string;
  lastSyncedAt: string | undefined;
}

export class SyncStateManager {
  private statePath: string;
  private baselineDir: string;
  private conflictDir: string;
  private state: SyncStateV2 | null = null;
  private dirty = false;

  private normalizeKey(relativePath: string): string {
    let normalized = relativePath.replace(/\\/g, '/');
    if (normalized.length >= 2 && normalized[1] === ':') {
      normalized = normalized[0].toLowerCase() + normalized.slice(1);
    }
    return normalized;
  }

  /**
   * The file of a baseline or conflict copy, or undefined for a key that the path rule refuses
   * (TCK-2073). A key comes from a note path of the server or from the state file on disk, so a
   * refused key is never written, read or removed.
   */
  private copyPath(dir: string, key: string): string | undefined {
    try {
      return safeNotePath(dir, key);
    } catch {
      return undefined;
    }
  }

  constructor(rootPath: string) {
    this.statePath = path.join(rootPath, '.noesis', '.sync-state.json');
    this.baselineDir = path.join(rootPath, '.noesis', 'baseline');
    this.conflictDir = path.join(rootPath, '.noesis', 'conflict');
  }

  /**
   * Load state from disk. Accepts both v1 and v2; upgrades v1 to v2 in memory
   * (re-written to disk on next save).
   */
  load(): void {
    try {
      if (fs.existsSync(this.statePath)) {
        const raw = fs.readFileSync(this.statePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.version === 2 && typeof parsed.entries === 'object') {
          this.state = parsed as SyncStateV2;
          this.dirty = false;
        } else if (parsed && parsed.version === 1 && typeof parsed.hashes === 'object') {
          // v1 → v2 upgrade: lastSyncedAt unknown; baseline files absent until next successful sync.
          const v1 = parsed as SyncStateV1;
          const entries: Record<string, SyncEntryV2> = {};
          for (const [k, hash] of Object.entries(v1.hashes)) {
            entries[k] = { hash, lastSyncedAt: undefined };
          }
          this.state = { version: 2, entries };
          this.dirty = true; // re-save as v2 next chance
        } else {
          this.state = null;
          this.dirty = false;
        }
      } else {
        this.state = null;
        this.dirty = false;
      }
    } catch {
      // Corrupted file — start fresh
      this.state = null;
      this.dirty = false;
    }
  }

  /** Get the baseline hash for a file from the last successful sync. */
  getBaseline(relativePath: string): string | undefined {
    return this.state?.entries[this.normalizeKey(relativePath)]?.hash;
  }

  /** Get the full baseline metadata (hash + lastSyncedAt). */
  getBaselineMeta(relativePath: string): BaselineMeta | undefined {
    return this.state?.entries[this.normalizeKey(relativePath)];
  }

  /**
   * Set the baseline hash + lastSyncedAt after a successful sync operation.
   * Optionally provide content to mirror under .noesis/baseline/<relPath>.
   *
   * Backward-compat: callers may pass just `(relativePath, hash)` (string) — old shape.
   */
  setBaseline(
    relativePath: string,
    hashOrMeta: string | BaselineMeta,
    content?: string
  ): void {
    const meta: BaselineMeta = typeof hashOrMeta === 'string'
      ? { hash: hashOrMeta, lastSyncedAt: undefined }
      : hashOrMeta;

    if (!this.state) {
      this.state = { version: 2, entries: {} };
    }
    const key = this.normalizeKey(relativePath);
    const existing = this.state.entries[key];
    if (!existing || existing.hash !== meta.hash || existing.lastSyncedAt !== meta.lastSyncedAt) {
      this.state.entries[key] = { hash: meta.hash, lastSyncedAt: meta.lastSyncedAt };
      this.dirty = true;
    }
    if (content !== undefined) {
      this.writeBaselineContent(relativePath, content);
    }
    // A new baseline means the file is in sync, so a recorded conflict is over.
    this.clearConflictCloud(relativePath);
  }

  /** Remove baseline (state entry + on-disk content file) for a deleted/renamed file. */
  removeBaseline(relativePath: string): void {
    const key = this.normalizeKey(relativePath);
    if (this.state && key in this.state.entries) {
      delete this.state.entries[key];
      this.dirty = true;
    }
    this.removeBaselineContent(relativePath);
    this.clearConflictCloud(relativePath);
  }

  /**
   * Remove baselines for paths not in the active set (cleanup deleted/renamed files).
   * Also deletes corresponding baseline content files.
   */
  pruneStale(activePaths: Set<string>): void {
    if (!this.state) return;
    const normalizedActive = new Set<string>();
    for (const p of activePaths) normalizedActive.add(this.normalizeKey(p));
    for (const key of Object.keys(this.state.entries)) {
      if (!normalizedActive.has(key)) {
        delete this.state.entries[key];
        this.dirty = true;
        this.removeBaselineContent(key);
      }
    }
    for (const key of Object.keys(this.state.conflicts ?? {})) {
      if (!normalizedActive.has(key)) this.clearConflictCloud(key);
    }
  }

  /** Record the cloud text a conflict was reported on; a newer conflict replaces it. */
  setConflictCloud(relativePath: string, hash: string, content: string): void {
    if (!this.state) this.state = { version: 2, entries: {} };
    const key = this.normalizeKey(relativePath);
    const filePath = this.copyPath(this.conflictDir, key);
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content, 'utf-8');
    } catch (err) {
      // Without the text there is no record: `resolved: true` then reports that none exists.
      console.warn(`Failed to record the conflict for ${relativePath}:`, err);
      return;
    }
    this.state.conflicts = { ...(this.state.conflicts ?? {}), [key]: hash };
    this.dirty = true;
  }

  /** The recorded conflict's cloud text and hash, or undefined when there is none. */
  getConflictCloud(relativePath: string): ConflictCloud | undefined {
    const key = this.normalizeKey(relativePath);
    const hash = this.state?.conflicts?.[key];
    if (hash === undefined) return undefined;
    try {
      const filePath = this.copyPath(this.conflictDir, key);
      if (!filePath) return undefined;
      return { hash, content: fs.readFileSync(filePath, 'utf-8') };
    } catch {
      return undefined;
    }
  }

  /** Drop the recorded conflict (state entry and text file). */
  clearConflictCloud(relativePath: string): void {
    const key = this.normalizeKey(relativePath);
    if (this.state?.conflicts && key in this.state.conflicts) {
      const { [key]: _dropped, ...rest } = this.state.conflicts;
      this.state.conflicts = rest;
      this.dirty = true;
    }
    try {
      const filePath = this.copyPath(this.conflictDir, key);
      if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Best-effort cleanup
    }
  }

  /** Read baseline content from disk. Returns undefined for v1-upgraded entries (no file). */
  getBaselineContent(relativePath: string): string | undefined {
    const key = this.normalizeKey(relativePath);
    const filePath = this.copyPath(this.baselineDir, key);
    try {
      if (filePath && fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf-8');
    } catch {
      // Baseline content is best-effort; tier C will fall back to two-way merge.
    }
    return undefined;
  }

  /** Write baseline content to disk under .noesis/baseline/<relPath>. */
  setBaselineContent(relativePath: string, content: string): void {
    this.writeBaselineContent(relativePath, content);
  }

  private writeBaselineContent(relativePath: string, content: string): void {
    const key = this.normalizeKey(relativePath);
    const filePath = this.copyPath(this.baselineDir, key);
    if (!filePath) return;
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, content, 'utf-8');
    } catch (err) {
      // Don't fail the sync if baseline write fails; tier A/B simply won't have a baseline next time.
      console.warn(`Failed to write baseline content for ${relativePath}:`, err);
    }
  }

  private removeBaselineContent(relativePath: string): void {
    const key = this.normalizeKey(relativePath);
    const filePath = this.copyPath(this.baselineDir, key);
    try {
      if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Best-effort cleanup
    }
  }

  /** Write state to disk only if dirty. Creates .noesis dir if needed. */
  save(): void {
    if (!this.dirty || !this.state) return;
    const dir = path.dirname(this.statePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), 'utf-8');
    this.dirty = false;
  }
}
