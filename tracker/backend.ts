// Read-only access to the bug tracker. Two backends with the same interface:
//   file    a JSON file (default tracker/bugs.json): the eval and local runs, so results do not depend on a live tracker.
//   github  the issues of a GitHub repository with the "bug" label.
// Nothing here can create or change a bug: reporting stays a human step.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Bug = { id: string; status: "open" | "fixed"; title: string; description: string; updatedAt: string };
export type StatusFilter = "open" | "fixed" | "all";

export interface Tracker {
  list(status: StatusFilter): Promise<Bug[]>;
  search(query: string, status: StatusFilter): Promise<Bug[]>;
  get(id: string): Promise<Bug | null>;
}

const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const matchesStatus = (bug: Bug, status: StatusFilter) => status === "all" || bug.status === status;

export class FileTracker implements Tracker {
  private readonly path: string;
  constructor(path: string) {
    this.path = path;
  }

  private bugs(): Bug[] {
    return JSON.parse(readFileSync(this.path, "utf8")) as Bug[];
  }

  async list(status: StatusFilter) {
    return this.bugs().filter((b) => matchesStatus(b, status));
  }

  // Ranks bugs by how many query words appear in the id, title and description.
  async search(query: string, status: StatusFilter) {
    const terms = new Set(words(query));
    return this.bugs()
      .filter((b) => matchesStatus(b, status))
      .map((b) => ({ bug: b, hits: words(`${b.id} ${b.title} ${b.description}`).filter((w) => terms.has(w)).length }))
      .filter((r) => r.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .map((r) => r.bug);
  }

  async get(id: string) {
    return this.bugs().find((b) => b.id.toLowerCase() === id.trim().toLowerCase()) ?? null;
  }
}

type GhIssue = { number: number; state: string; title: string; body: string | null; updated_at: string; pull_request?: unknown };

export class GitHubTracker implements Tracker {
  private readonly repo: string;
  private readonly token?: string;
  constructor(repo: string, token?: string) {
    this.repo = repo;
    this.token = token;
  }

  private async call<T>(path: string): Promise<T> {
    const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const res = await fetch(`https://api.github.com${path}`, { headers });
    if (!res.ok) throw new Error(`GitHub API ${path} responded ${res.status}`);
    return (await res.json()) as T;
  }

  private toBug(i: GhIssue): Bug {
    return { id: `#${i.number}`, status: i.state === "open" ? "open" : "fixed", title: i.title, description: i.body ?? "", updatedAt: i.updated_at.slice(0, 10) };
  }

  private stateParam(status: StatusFilter) {
    return status === "fixed" ? "closed" : status;
  }

  async list(status: StatusFilter) {
    const issues = await this.call<GhIssue[]>(`/repos/${this.repo}/issues?labels=bug&per_page=100&state=${this.stateParam(status)}`);
    return issues.filter((i) => !i.pull_request).map((i) => this.toBug(i));
  }

  async search(query: string, status: StatusFilter) {
    const state = status === "all" ? "" : ` is:${this.stateParam(status)}`;
    const q = encodeURIComponent(`repo:${this.repo} is:issue label:bug${state} ${query}`);
    const { items } = await this.call<{ items: GhIssue[] }>(`/search/issues?q=${q}&per_page=20`);
    return items.map((i) => this.toBug(i));
  }

  async get(id: string) {
    const number = id.replace(/^#/, "");
    if (!/^\d+$/.test(number)) return null;
    try {
      const issue = await this.call<GhIssue>(`/repos/${this.repo}/issues/${number}`);
      return issue.pull_request ? null : this.toBug(issue);
    } catch {
      return null;
    }
  }
}

// TRACKER=github uses TRACKER_REPO (or GITHUB_REPOSITORY) and GITHUB_TOKEN. Anything else reads TRACKER_FILE.
export function trackerFromEnv(env: NodeJS.ProcessEnv = process.env): Tracker {
  if (env.TRACKER === "github") {
    const repo = env.TRACKER_REPO ?? env.GITHUB_REPOSITORY;
    if (!repo) throw new Error("TRACKER=github needs TRACKER_REPO or GITHUB_REPOSITORY (owner/name)");
    return new GitHubTracker(repo, env.GITHUB_TOKEN);
  }
  return new FileTracker(env.TRACKER_FILE ?? join(import.meta.dirname, "bugs.json"));
}
