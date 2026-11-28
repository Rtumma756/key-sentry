// Sortable table header cell: a button that toggles ascending /
// descending on click and shows an arrow for the active column.
"use client";

export type SortDir = "asc" | "desc";

export default function SortableTh({
  label,
  sortKey,
  currentSort,
  currentDir,
  onSort,
}: {
  label: string;
  sortKey: string;
  currentSort: string;
  currentDir: SortDir;
  onSort: (key: string) => void;
}) {
  const active = currentSort === sortKey;
  return (
    <th aria-sort={active ? (currentDir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        className={`th-sort${active ? " th-sort-active" : ""}`}
        onClick={() => onSort(sortKey)}
        aria-label={`Sort by ${label}${active ? ` (currently ${currentDir === "asc" ? "ascending" : "descending"})` : ""}`}
      >
        {label}{" "}
        <span aria-hidden="true">{active ? (currentDir === "asc" ? "↑" : "↓") : "↕"}</span>
      </button>
    </th>
  );
}
