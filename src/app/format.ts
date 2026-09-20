export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** File name without its extension, reduced to characters that every file system accepts. */
export function fileStem(name: string): string {
  const stem = name
    .replace(/\.[^.]+$/u, '')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return stem || 'document';
}

export function shortCommit(commit: string): string {
  return /^[0-9a-f]{12,}$/iu.test(commit) ? commit.slice(0, 12) : commit;
}
