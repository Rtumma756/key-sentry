// Leak prevention — pure helpers, no network, nothing leaves the browser.
//
// Three tools that stop a leak before it happens:
//
//   1. .gitignore checker — does the file actually cover secret files?
//   2. Pre-commit hook — blocks commits containing known key formats.
//   3. Repo hygiene — from a public repo's file tree: is a .env file
//      committed, is there a .gitignore, is there a safe .env.example?
//
// Plus a .env.example generator whose output is placeholder-only —
// the test suite scans it with the real detectors and requires zero
// findings, so a generated example can never itself leak a key.
//
// This module imports no other project file (Node's type stripping,
// used by the test suite, cannot resolve extensionless imports), so
// the hook's prefix table mirrors lib/detectors.ts by hand — and
// tests/prevention.test.mjs derives the expected prefixes from the
// live DETECTORS list and fails if this table drifts. The hook can
// never claim coverage the scanner does not have.

// ---------------------------------------------------------------------------
// .gitignore checker
// ---------------------------------------------------------------------------

export interface GitignoreRule {
  id: string;
  /** Patterns that satisfy this rule (first one is the suggested line). */
  patterns: string[];
  label: string;
  why: string;
}

export const GITIGNORE_RULES: GitignoreRule[] = [
  {
    id: "env",
    patterns: [".env"],
    label: ".env files",
    why: "The most common leak: a .env file committed with live keys in it.",
  },
  {
    id: "env-variant",
    patterns: [".env.*"],
    label: ".env.local, .env.production, …",
    why: "Per-environment files hold the same live keys under another name.",
  },
  {
    id: "pem",
    patterns: ["*.pem"],
    label: "Private keys (*.pem)",
    why: "PEM files are private keys — committing one is the same as committing a password.",
  },
  {
    id: "key",
    patterns: ["*.key"],
    label: "Key files (*.key)",
    why: "Generic key files are credentials too, even when no provider name is in the filename.",
  },
  {
    id: "cert",
    patterns: ["*.p12", "*.pfx"],
    label: "Certificates (*.p12, *.pfx)",
    why: "PKCS#12 bundles hold a private key and certificate together.",
  },
  {
    id: "credentials",
    patterns: ["*credentials*"],
    label: "Credential files (*credentials*)",
    why: "Downloaded service-account files (credentials.json, …) are live keys.",
  },
];

export interface GitignoreCheck {
  rule: GitignoreRule;
  covered: boolean;
  matchedLine?: string;
}

export interface GitignoreResult {
  checks: GitignoreCheck[];
  covered: number;
  total: number;
  /** Rules with no covering line. */
  missing: GitignoreRule[];
  /** Lines to append to cover every missing rule. */
  suggestedAdditions: string[];
  /** Negated (!) lines mentioning secrets — they un-ignore a file. */
  negated: string[];
}

/** Does a gitignore glob (one line) match a bare pattern string?
 * `*` matches any run of characters; the match is anchored. */
function globMatches(glob: string, value: string): boolean {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escaped.replace(/\*/g, ".*")}$`);
  return re.test(value);
}

/** Normalize one .gitignore line for matching: trim, drop comments
 * and blank lines. Returns null for lines that carry no rule. */
function cleanLine(raw: string): string | null {
  const line = raw.trim();
  if (line === "" || line.startsWith("#")) return null;
  return line;
}

/** A line covers a rule when the line's glob matches any of the
 * rule's patterns (either direction: `.env*` covers `.env`, and
 * `.env.*` covers a line of `.env.local`). A `dir/.env` line counts
 * for the bare `.env` rule via its last segment. */
function lineCoversRule(line: string, rule: GitignoreRule): boolean {
  const segments = line.replace(/^\/+/, "").split("/");
  const candidates = [line.replace(/^\/+/, "")];
  if (segments.length > 1) candidates.push(segments[segments.length - 1]);
  for (const candidate of candidates) {
    for (const pattern of rule.patterns) {
      if (globMatches(candidate, pattern) || globMatches(pattern, candidate)) {
        return true;
      }
    }
  }
  return false;
}

export function checkGitignore(text: string): GitignoreResult {
  const lines: string[] = [];
  const negated: string[] = [];
  for (const raw of text.split("\n")) {
    const line = cleanLine(raw);
    if (line === null) continue;
    // A negated line un-ignores a file — it never counts as coverage.
    if (line.startsWith("!")) {
      negated.push(line);
      continue;
    }
    lines.push(line);
  }
  const checks: GitignoreCheck[] = GITIGNORE_RULES.map((rule) => {
    const matchedLine = lines.find((l) => lineCoversRule(l, rule));
    return { rule, covered: matchedLine !== undefined, matchedLine };
  });
  const missing = checks
    .filter((c) => !c.covered)
    .map((c) => c.rule);
  return {
    checks,
    covered: checks.filter((c) => c.covered).length,
    total: checks.length,
    missing,
    suggestedAdditions: missing.map((r) => r.patterns[0]),
    negated,
  };
}

// ---------------------------------------------------------------------------
// Pre-commit hook
// ---------------------------------------------------------------------------

const REGEX_META = new Set([
  "[", "(", ".", "*", "+", "?", "{", "|", "^", "$", "\\",
]);

/** Leading literal characters of a detector regex — the fixed prefix
 * a hook can grep for. Empty when the pattern starts with a regex
 * construct (character class, group, lookbehind), i.e. the key has
 * no fixed prefix the hook could match. */
export function literalPrefix(source: string): string {
  let out = "";
  for (const ch of source) {
    if (REGEX_META.has(ch)) break;
    out += ch;
  }
  return out;
}

/** Fixed prefixes the hook greps for. Mirrors the regex detectors
 * in lib/detectors.ts — one entry per distinct literal prefix (min
 * 3 chars). The test suite derives this list from DETECTORS and
 * fails if it drifts. */
export const HOOK_PREFIXES: string[] = [
  "sk-proj-",
  "sk-svcacct-",
  "sk-",
  "sk-ant-api03-",
  "AIza",
  "gsk_",
  "sk-or-v1-",
  "xai-",
  "pplx-",
  "hf_",
  "r8_",
];

/** Providers the hook cannot catch: entropy-only detectors (no fixed
 * format at all) and regex detectors with no literal prefix. The
 * scanner's entropy check catches these — the hook honestly says so.
 * Mirrors lib/detectors.ts; the test suite derives this list too. */
export const HOOK_UNCATCHABLE_PROVIDERS: string[] = [
  "Together AI",
  "Mistral",
  "Cohere",
];

/** Fixed prefixes the hook greps for. */
export function hookPrefixes(): string[] {
  return [...HOOK_PREFIXES];
}

/** Providers the hook cannot catch (see HOOK_UNCATCHABLE_PROVIDERS). */
export function hookUncatchableProviders(): string[] {
  return [...HOOK_UNCATCHABLE_PROVIDERS];
}

export const HOOK_INSTALL_STEPS: string[] = [
  "Save the hook as .git/hooks/pre-commit in your repo.",
  "Make it executable: chmod +x .git/hooks/pre-commit",
  "Try it: stage a file with a test key and commit — the commit is refused.",
];

/** A POSIX-sh pre-commit hook that refuses any staged addition
 * containing a known AI API key prefix. Built from the live detector
 * list, so it never claims a prefix the scanner does not know. */
export function buildPrecommitHook(): string {
  const prefixes = hookPrefixes();
  const pattern = prefixes.join("|");
  const uncatchable = hookUncatchableProviders();
  return [
    "#!/bin/sh",
    "# KeySentry pre-commit hook — blocks commits containing known AI API key formats.",
    "# Generated from the same detector list as the KeySentry scanner.",
    "#",
    `# It catches these fixed prefixes: ${prefixes.join(", ")}.`,
    `# It cannot catch ${uncatchable.join(", ")} keys — those have no fixed`,
    "# format, so only the scanner's entropy check finds them. Run a full",
    "# scan (https://key-sentry-inky.vercel.app/app) before pushing.",
    "#",
    "# Install: save as .git/hooks/pre-commit, then chmod +x .git/hooks/pre-commit",
    "",
    `PATTERN='${pattern}'`,
    "",
    "# Only added lines in the staged diff are checked.",
    'if git diff --cached -U0 | grep -E "^\\+[^+]" | grep -qE "$PATTERN"; then',
    '  echo "KeySentry: this commit adds a line matching a known AI API key format." >&2',
    '  echo "Remove the key, move it to an environment variable, and commit again." >&2',
    '  echo "Scan the file first: https://key-sentry-inky.vercel.app/app" >&2',
    "  exit 1",
    "fi",
    "exit 0",
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Repo hygiene (from a public repo's file tree)
// ---------------------------------------------------------------------------

export interface RepoHygiene {
  /** A .gitignore exists anywhere in the tree. */
  hasGitignore: boolean;
  /** .env files committed in the tree (never .env.example). */
  envFiles: string[];
  /** A safe .env.example exists. */
  hasEnvExample: boolean;
  /** .gitignore coverage, when its content was fetched. */
  gitignore: GitignoreResult | null;
  /** Was the .gitignore content available to check? */
  gitignoreChecked: boolean;
  /** Plain-language warnings, worst first. */
  warnings: string[];
}

function baseName(path: string): string {
  return path.split("/").pop() ?? "";
}

export function checkRepoHygiene(
  treePaths: string[],
  gitignoreText: string | null,
): RepoHygiene {
  const hasGitignore = treePaths.some((p) => baseName(p) === ".gitignore");
  const envFiles = treePaths.filter((p) => {
    const base = baseName(p);
    return (
      (base === ".env" || base.startsWith(".env.")) &&
      base !== ".env.example"
    );
  });
  const hasEnvExample = treePaths.some(
    (p) => baseName(p) === ".env.example",
  );
  const gitignore =
    gitignoreText === null ? null : checkGitignore(gitignoreText);
  const warnings: string[] = [];
  if (envFiles.length > 0) {
    warnings.push(
      `${envFiles.length} .env file${envFiles.length === 1 ? "" : "s"} committed in this repo (${envFiles.slice(0, 3).join(", ")}${envFiles.length > 3 ? ", …" : ""}) — a .env file should never be committed. Rotate any key in it, then delete it from git history.`,
    );
  }
  if (!hasGitignore) {
    warnings.push(
      "No .gitignore in this repo — nothing stops a .env file from being committed next.",
    );
  } else if (gitignore !== null && gitignore.missing.length > 0) {
    warnings.push(
      `.gitignore covers ${gitignore.covered} of ${gitignore.total} secret-file rules — missing: ${gitignore.missing.map((r) => r.patterns[0]).join(", ")}.`,
    );
  }
  if (!hasEnvExample && envFiles.length > 0) {
    warnings.push(
      "No .env.example — add one with placeholder values so contributors know which variables the app needs without copying a real .env.",
    );
  }
  return {
    hasGitignore,
    envFiles,
    hasEnvExample,
    gitignore,
    gitignoreChecked: gitignore !== null,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// .env.example generator (placeholder values only)
// ---------------------------------------------------------------------------

const ENV_VAR_BY_PROVIDER: Record<string, string> = {
  OpenAI: "OPENAI_API_KEY",
  Anthropic: "ANTHROPIC_API_KEY",
  "Google Gemini": "GEMINI_API_KEY",
  Groq: "GROQ_API_KEY",
  OpenRouter: "OPENROUTER_API_KEY",
  DeepSeek: "DEEPSEEK_API_KEY",
  xAI: "XAI_API_KEY",
  Perplexity: "PERPLEXITY_API_KEY",
  "Hugging Face": "HF_TOKEN",
  Replicate: "REPLICATE_API_TOKEN",
  "Together AI": "TOGETHER_API_KEY",
  Mistral: "MISTRAL_API_KEY",
  Cohere: "COHERE_API_KEY",
};

export function envExampleProviders(): string[] {
  return Object.keys(ENV_VAR_BY_PROVIDER);
}

/** A safe .env.example for the given providers: variable names with
 * placeholder values only. Unknown providers are skipped, never
 * guessed. */
export function buildEnvExample(providers: string[]): string {
  const lines = [
    "# .env.example — copy to .env and fill in your own keys.",
    "# Placeholder values only: this file is safe to commit.",
    "",
  ];
  for (const provider of providers) {
    const varName = ENV_VAR_BY_PROVIDER[provider];
    if (!varName) continue;
    const slug = provider.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    lines.push(`${varName}=your-${slug}-api-key-here`);
  }
  return lines.join("\n") + "\n";
}
