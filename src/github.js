// Client tối giản cho GitHub REST API, có cache ETag:
// phản hồi 304 không bị tính vào rate limit khi đã có token.
const cache = new Map();

export async function gh(path, { noCache = false } = {}) {
  const url = `https://api.github.com${path}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'github-discord-bot',
  };
  const token = process.env.GITHUB_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;

  const cached = cache.get(url);
  if (cached) headers['If-None-Match'] = cached.etag;

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  if (res.status === 304) return cached.data;
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    throw new Error(`GitHub ${res.status} ${path}: ${body}`);
  }

  const data = await res.json();
  const etag = res.headers.get('etag');
  if (etag && !noCache) cache.set(url, { etag, data });
  return data;
}

export const listRuns = (repo, n = 30) =>
  gh(`/repos/${repo}/actions/runs?per_page=${n}`).then((d) => d.workflow_runs);

export const listPulls = (repo, state = 'all', n = 30) =>
  gh(`/repos/${repo}/pulls?state=${state}&sort=updated&direction=desc&per_page=${n}`);

// Endpoint issues của GitHub trả về cả PR, nên phải lọc bỏ.
export const listIssues = (repo, state = 'all', n = 30) =>
  gh(`/repos/${repo}/issues?state=${state}&sort=updated&direction=desc&per_page=${n}`).then(
    (items) => items.filter((i) => !i.pull_request),
  );

// Lịch sử push của repo (push, force push, tạo nhánh, merge PR), cập nhật gần như tức thời.
// Cần quyền Contents (Read-only) với repo private.
export const listActivity = (repo, n = 30) => gh(`/repos/${repo}/activity?per_page=${n}`);

// Danh sách commit của một lần push; lỗi thì trả về null và thông báo sẽ không kèm chi tiết commit.
export async function listPushCommits(repo, before, head) {
  try {
    if (/^0+$/.test(before ?? '0')) {
      const c = await gh(`/repos/${repo}/commits/${head}`, { noCache: true });
      return { total: 1, commits: [c] };
    }
    const d = await gh(`/repos/${repo}/compare/${before}...${head}`, { noCache: true });
    return { total: d.total_commits, commits: d.commits };
  } catch {
    return null;
  }
}
