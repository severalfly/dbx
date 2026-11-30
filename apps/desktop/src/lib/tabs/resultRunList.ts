export interface ResultRunListEntry {
  id: string;
  title: string;
  sourceLabel?: string;
  sequence: number;
  active: boolean;
  pinned: boolean;
  sql?: string;
}

/** Case-insensitive search across the display name, sequence number and SQL. */
export function filterResultRuns(entries: ResultRunListEntry[], query: string): ResultRunListEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return entries;
  return entries.filter((entry) =>
    [entry.title, entry.sourceLabel ?? "", String(entry.sequence), entry.sql ?? ""].some((value) =>
      value.toLowerCase().includes(needle),
    ),
  );
}
