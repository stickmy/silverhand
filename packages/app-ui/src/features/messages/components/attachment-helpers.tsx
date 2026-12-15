/** The `Image #N` / `File #N` reference caption under a received attachment
 *  tile (#task:1324). Rendered as light document-caption text centered under
 *  the tile, not an accent pill. */
export function AttachmentLabelBadge({ label }: { label: string }): JSX.Element {
  return (
    <span className="block w-full text-center font-mono text-(length:--text-badge) text-text-muted">
      {label}
    </span>
  );
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
