// Public GitHub repo scan, client-side and bounded.
// Uses only the unauthenticated public GitHub API (60 requests/hour) and
// raw.githubusercontent.com. No token, no account, no server involved.

import { checkRepoHygiene, type RepoHygiene } from "./prevention";

export interface RepoFile {
  path: string;
  size: number;
}

export interface RepoScanBundle {
  files: Array<{ name: string; text: string }>;
  /** Every path in the repo tree (blobs), for hygiene checks. */
  treePaths: string[];
  /** Repo hygiene: committed .env files, .gitignore coverage, .env.example. */
  hygiene: RepoHygiene;
  /** The GitHub tree was truncated (large repo) — hygiene is partial. */
  truncated: boolean;
}

export interface RepoScanProgress {
  stage: string;
  filesFetched: number;
  filesTotal: number;
}

const MAX_FILES = 25;
const MAX_FILE_BYTES = 200 * 1024;

const TEXT_EXTENSIONS = new Set([
  ".py", ".js", ".jsx", ".ts", ".tsx", ".json", ".env", ".txt", ".md",
  ".yaml", ".yml", ".toml", ".cfg", ".ini", ".sh", ".java", ".go", ".rb",
  ".php", ".cs", ".cpp", ".h", ".c", ".rs", ".swift", ".kt", ".xml",
  ".html", ".css", ".sql", ".tf", ".conf", ".properties", ".lock",
]);

const SKIP_BASENAMES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "composer.lock",
  "Gemfile.lock",
  "poetry.lock",
]);

// Known extensionless text files (a repo whose only file is an
// extensionless README — e.g. octocat/Hello-World — scans 0 files
// and would report a clean verdict over nothing checked).
const TEXT_BASENAMES = new Set([
  "readme",
  "changelog",
  "changes",
  "license",
  "licence",
  "notice",
  "authors",
  "contributors",
  "contributing",
  "copying",
  "makefile",
  "gemfile",
  "rakefile",
  "procfile",
  "dockerfile",
  "vagrantfile",
]);

export function parseRepoUrl(input: string): { owner: string; repo: string } | null {
  const trimmed = input.trim().replace(/\/$/, "");
  const m = trimmed.match(
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/,
  );
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}

async function githubJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (res.status === 403) {
    const remaining = res.headers.get("x-ratelimit-remaining");
    const reset = res.headers.get("x-ratelimit-reset");
    const when = reset
      ? new Date(Number(reset) * 1000).toLocaleTimeString()
      : "soon";
    throw new Error(
      remaining === "0"
        ? `GitHub API rate limit reached (60 requests/hour without a token). It resets around ${when} — try again then.`
        : `GitHub refused the request (HTTP 403).`,
    );
  }
  if (res.status === 404) {
    throw new Error("Repository not found, or it is private.");
  }
  if (!res.ok) {
    throw new Error(`GitHub API error: HTTP ${res.status}.`);
  }
  return (await res.json()) as T;
}

function isTextFile(path: string, size: number): boolean {
  const base = path.split("/").pop() ?? "";
  if (SKIP_BASENAMES.has(base)) return false;
  // .gitignore is fetched on purpose: the repo-hygiene check reads it.
  if (base === ".gitignore") return true;
  if (base === ".env" || base.startsWith(".env.")) return true;
  const dot = base.lastIndexOf(".");
  if (dot === -1) {
    // Extensionless file: scan it only if it is a known text file
    // (README, Makefile, Dockerfile, …) — anything else (a binary
    // with no extension) is skipped.
    const lower = base.toLowerCase();
    return (
      TEXT_BASENAMES.has(lower) ||
      lower.startsWith("dockerfile") ||
      lower.startsWith("makefile")
    );
  }
  return TEXT_EXTENSIONS.has(base.slice(dot).toLowerCase());
}

/** Fetch a capped set of small text files from a public repo, plus a
 * hygiene report for the whole tree (committed .env files, .gitignore
 * coverage, .env.example). `signal` (optional) lets the caller stop
 * the scan mid-flight — the loop checks it between files and each
 * fetch passes it through. */
export async function fetchRepoFiles(
  owner: string,
  repo: string,
  onProgress: (p: RepoScanProgress) => void,
  signal?: AbortSignal,
): Promise<RepoScanBundle> {
  const meta = await githubJson<{ default_branch: string }>(
    `https://api.github.com/repos/${owner}/${repo}`,
  );
  const branch = meta.default_branch;
  const tree = await githubJson<{
    tree: Array<{ path: string; type: string; size?: number }>;
    truncated?: boolean;
  }>(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
  );

  const treePaths = tree.tree
    .filter((e) => e.type === "blob")
    .map((e) => e.path);

  const candidates = tree.tree
    .filter((e) => e.type === "blob" && e.size !== undefined)
    .filter((e) => isTextFile(e.path, e.size as number))
    .filter((e) => (e.size as number) <= MAX_FILE_BYTES)
    .slice(0, MAX_FILES);

  if (tree.truncated) {
    // Large repos return a truncated tree; we still scan what we got.
  }

  const files: Array<{ name: string; text: string }> = [];
  for (let i = 0; i < candidates.length; i++) {
    signal?.throwIfAborted();
    const entry = candidates[i];
    onProgress({
      stage: `Fetching ${entry.path}`,
      filesFetched: i,
      filesTotal: candidates.length,
    });
    try {
      const res = await fetch(
        `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${entry.path}`,
        { signal },
      );
      if (!res.ok) continue;
      const text = await res.text();
      files.push({ name: entry.path, text });
    } catch (err) {
      // A stop request must end the scan, not be swallowed as a skip.
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      // Skip unreadable files and keep going.
      continue;
    }
  }
  onProgress({
    stage: "Done",
    filesFetched: files.length,
    filesTotal: candidates.length,
  });
  // Hygiene reads the fetched .gitignore (root first) — when it was
  // not among the fetched files, coverage is reported as unchecked.
  const gitignoreFile =
    files.find((f) => f.name === ".gitignore") ??
    files.find((f) => f.name.endsWith("/.gitignore"));
  return {
    files,
    treePaths,
    hygiene: checkRepoHygiene(
      treePaths,
      gitignoreFile ? gitignoreFile.text : null,
    ),
    truncated: tree.truncated === true,
  };
}
