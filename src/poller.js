import { listRuns, listPulls, listIssues, listActivity, listPushCommits } from './github.js';

// Lùi mốc thời gian một chút để không sót sự kiện do lệch đồng hồ / API trễ.
// Trùng lặp được chặn bằng danh sách `seen`.
const OVERLAP_MS = 2 * 60 * 1000;
const MAX_SEEN = 2000;

const COLOR = {
  green: 0x2da44e,
  red: 0xcf222e,
  purple: 0x8250df,
  yellow: 0xbf8700,
  gray: 0x6e7781,
  blue: 0x0969da,
};

export const CI_STYLE = {
  success: { icon: '✅', label: 'thành công', color: COLOR.green },
  failure: { icon: '❌', label: 'thất bại', color: COLOR.red },
  timed_out: { icon: '⏱️', label: 'quá thời gian', color: COLOR.red },
  startup_failure: { icon: '❌', label: 'lỗi khởi động', color: COLOR.red },
  cancelled: { icon: '🚫', label: 'bị huỷ', color: COLOR.gray },
  action_required: { icon: '✋', label: 'cần phê duyệt', color: COLOR.yellow },
  neutral: { icon: '⚪', label: 'trung lập', color: COLOR.gray },
  stale: { icon: '⚪', label: 'stale', color: COLOR.gray },
  skipped: { icon: '⏭️', label: 'bỏ qua', color: COLOR.gray },
};

// Một hàng chứa nút dạng link (mở thẳng trang GitHub, bot không cần xử lý tương tác).
const linkButton = (label, url) =>
  url ? [{ type: 1, components: [{ type: 2, style: 5, label, url }] }] : [];

const firstLine = (s = '') => s.split('\n')[0].slice(0, 200);
const author = (user) =>
  user ? { name: user.login, icon_url: user.avatar_url, url: user.html_url } : undefined;

function duration(run) {
  const secs = Math.round((Date.parse(run.updated_at) - Date.parse(run.run_started_at)) / 1000);
  if (!Number.isFinite(secs) || secs < 0) return '—';
  return secs >= 60 ? `${Math.floor(secs / 60)}p ${secs % 60}s` : `${secs}s`;
}

function runEmbed(repo, run, started) {
  const style = started
    ? { icon: '🔄', label: 'bắt đầu chạy', color: COLOR.yellow }
    : (CI_STYLE[run.conclusion] ?? { icon: '❔', label: run.conclusion, color: COLOR.gray });
  const fields = [
    { name: 'Nhánh', value: `\`${run.head_branch ?? '—'}\``, inline: true },
    { name: 'Sự kiện', value: run.event, inline: true },
  ];
  if (!started) fields.push({ name: 'Thời gian chạy', value: duration(run), inline: true });
  return {
    color: style.color,
    author: author(run.triggering_actor ?? run.actor),
    title: `${style.icon} CI/CD ${style.label}: ${run.name} #${run.run_number}`.slice(0, 256),
    url: run.html_url,
    description: firstLine(run.head_commit?.message) || undefined,
    fields,
    footer: { text: repo },
    timestamp: run.updated_at,
  };
}

function itemEmbed(repo, kind, action, item) {
  const styles = {
    opened: { icon: '🟢', label: 'mới', color: COLOR.green },
    closed: { icon: kind === 'PR' ? '🔴' : '✔️', label: 'đã đóng', color: kind === 'PR' ? COLOR.red : COLOR.purple },
    merged: { icon: '🟣', label: 'đã merge', color: COLOR.purple },
  };
  const style = styles[action];
  const fields = [];
  if (kind === 'PR') {
    fields.push({ name: 'Nhánh', value: `\`${item.head.ref}\` → \`${item.base.ref}\``, inline: true });
  }
  if (item.labels?.length) {
    fields.push({ name: 'Nhãn', value: item.labels.map((l) => `\`${l.name}\``).join(' ').slice(0, 1024), inline: true });
  }
  return {
    color: style.color,
    author: author(item.user),
    title: `${style.icon} ${kind} ${style.label}: #${item.number} ${item.title}`.slice(0, 256),
    url: item.html_url,
    description: action === 'opened' && item.body ? item.body.slice(0, 300) : undefined,
    fields,
    footer: { text: repo },
    timestamp: action === 'opened' ? item.created_at : item.closed_at,
  };
}

const MAX_COMMIT_LINES = 5;

async function pushEmbed(repo, ev) {
  const { ref = '', before, after: head } = ev;
  const forced = ev.activity_type === 'force_push';
  const branch = ref.replace(/^refs\/(heads|tags)\//, '');
  const isNewRef = /^0+$/.test(before ?? '0');
  const info = await listPushCommits(repo, before, head);

  const verb = forced ? 'Force push' : 'Push';
  let title = `⬆️ ${verb} vào \`${branch}\``;
  let description;
  if (info?.commits.length) {
    title = `⬆️ ${verb} ${info.total} commit vào \`${branch}\``;
    // Commit mới nhất hiển thị trước.
    const lines = info.commits
      .slice(-MAX_COMMIT_LINES)
      .reverse()
      .map((c) => {
        const who = c.author?.login ?? c.commit.author?.name ?? '?';
        return `[\`${c.sha.slice(0, 7)}\`](${c.html_url}) ${firstLine(c.commit.message).slice(0, 100)} — ${who}`;
      });
    if (info.total > lines.length) lines.push(`… và ${info.total - lines.length} commit khác`);
    description = lines.join('\n');
  } else if (head) {
    description = isNewRef ? `Nhánh mới tại \`${head.slice(0, 7)}\`` : `\`${before.slice(0, 7)}\` → \`${head.slice(0, 7)}\``;
  }

  return {
    color: forced ? COLOR.yellow : COLOR.blue,
    author: author(ev.actor),
    title: title.slice(0, 256),
    url: isNewRef
      ? `https://github.com/${repo}/commits/${head}`
      : `https://github.com/${repo}/compare/${before}...${head}`,
    description,
    footer: { text: repo },
    timestamp: ev.timestamp,
  };
}

const PUSH_TYPES = new Set(['push', 'force_push', 'branch_creation', 'pr_merge', 'merge_queue_merge']);

/**
 * Lấy các lần push chưa báo, nhận diện theo ID. Lần đầu thấy repo thì chỉ đánh dấu
 * các push hiện có là đã biết để không dội lại lịch sử.
 */
async function collectPushes(repo, state) {
  state.pushInit ??= {};
  const pushes = (await listActivity(repo)).filter((e) => PUSH_TYPES.has(e.activity_type));
  if (!state.pushInit[repo]) {
    for (const ev of pushes) {
      const key = `${repo}:push:${ev.id}`;
      if (!state.seen.includes(key)) state.seen.push(key);
    }
    state.pushInit[repo] = true;
    return [];
  }
  const unseen = pushes.filter((ev) => !state.seen.includes(`${repo}:push:${ev.id}`));
  return Promise.all(
    unseen.map(async (ev) => ({ key: `push:${ev.id}`, ts: ev.timestamp, embed: await pushEmbed(repo, ev) })),
  );
}

/**
 * Lấy các sự kiện mới của một repo kể từ lần kiểm tra trước.
 * `state` = { lastCheck: { [repo]: ISO }, seen: string[] } và được cập nhật tại chỗ.
 * Trả về mảng tin nhắn Discord (embed + nút link) theo thứ tự thời gian.
 */
export async function collectEvents(repo, state, { notifyCiStart = false } = {}) {
  const now = new Date().toISOString();
  const pushes = await collectPushes(repo, state);
  const last = state.lastCheck[repo];
  if (!last) {
    // Lần đầu theo dõi repo: chỉ đặt mốc, không dội lại lịch sử cũ.
    state.lastCheck[repo] = now;
    return [];
  }

  const cutoff = Date.parse(last) - OVERLAP_MS;
  const fresh = (ts) => ts && Date.parse(ts) > cutoff;
  const events = [];
  const emit = (key, ts, embed, label) => {
    const fullKey = `${repo}:${key}`;
    if (state.seen.includes(fullKey)) return;
    state.seen.push(fullKey);
    events.push({ ts: Date.parse(ts), message: { embeds: [embed], components: linkButton(label, embed.url) } });
  };

  const [runs, pulls, issues] = await Promise.all([
    listRuns(repo),
    listPulls(repo),
    listIssues(repo),
  ]);

  for (const p of pushes) emit(p.key, p.ts, p.embed, 'Xem commit');

  for (const run of runs) {
    const id = `run:${run.id}:${run.run_attempt}`;
    if (run.status === 'completed') {
      if (run.conclusion !== 'skipped' && fresh(run.updated_at)) {
        emit(`${id}:done`, run.updated_at, runEmbed(repo, run, false), 'Xem workflow');
      }
    } else if (notifyCiStart && fresh(run.run_started_at ?? run.created_at)) {
      emit(`${id}:start`, run.run_started_at ?? run.created_at, runEmbed(repo, run, true), 'Xem workflow');
    }
  }

  for (const pr of pulls) {
    if (fresh(pr.created_at)) emit(`pr:${pr.number}:opened`, pr.created_at, itemEmbed(repo, 'PR', 'opened', pr), 'Xem PR');
    if (fresh(pr.closed_at)) {
      const action = pr.merged_at ? 'merged' : 'closed';
      emit(`pr:${pr.number}:${action}:${pr.closed_at}`, pr.closed_at, itemEmbed(repo, 'PR', action, pr), 'Xem PR');
    }
  }

  for (const issue of issues) {
    if (fresh(issue.created_at)) emit(`issue:${issue.number}:opened`, issue.created_at, itemEmbed(repo, 'Issue', 'opened', issue), 'Xem issue');
    if (fresh(issue.closed_at)) {
      emit(`issue:${issue.number}:closed:${issue.closed_at}`, issue.closed_at, itemEmbed(repo, 'Issue', 'closed', issue), 'Xem issue');
    }
  }

  state.lastCheck[repo] = now;
  if (state.seen.length > MAX_SEEN) state.seen.splice(0, state.seen.length - MAX_SEEN);
  return events.sort((a, b) => a.ts - b.ts).map((e) => e.message);
}
