import { listRuns, listPulls, listIssues } from './github.js';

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

/**
 * Lấy các sự kiện mới của một repo kể từ lần kiểm tra trước.
 * `state` = { lastCheck: { [repo]: ISO }, seen: string[] } và được cập nhật tại chỗ.
 * Trả về mảng embed Discord theo thứ tự thời gian.
 */
export async function collectEvents(repo, state, { notifyCiStart = false } = {}) {
  const now = new Date().toISOString();
  const last = state.lastCheck[repo];
  if (!last) {
    // Lần đầu theo dõi repo: chỉ đặt mốc, không dội lại lịch sử cũ.
    state.lastCheck[repo] = now;
    return [];
  }

  const cutoff = Date.parse(last) - OVERLAP_MS;
  const fresh = (ts) => ts && Date.parse(ts) > cutoff;
  const events = [];
  const emit = (key, ts, embed) => {
    const fullKey = `${repo}:${key}`;
    if (state.seen.includes(fullKey)) return;
    state.seen.push(fullKey);
    events.push({ ts: Date.parse(ts), embed });
  };

  const [runs, pulls, issues] = await Promise.all([
    listRuns(repo),
    listPulls(repo),
    listIssues(repo),
  ]);

  for (const run of runs) {
    const id = `run:${run.id}:${run.run_attempt}`;
    if (run.status === 'completed') {
      if (run.conclusion !== 'skipped' && fresh(run.updated_at)) {
        emit(`${id}:done`, run.updated_at, runEmbed(repo, run, false));
      }
    } else if (notifyCiStart && fresh(run.run_started_at ?? run.created_at)) {
      emit(`${id}:start`, run.run_started_at ?? run.created_at, runEmbed(repo, run, true));
    }
  }

  for (const pr of pulls) {
    if (fresh(pr.created_at)) emit(`pr:${pr.number}:opened`, pr.created_at, itemEmbed(repo, 'PR', 'opened', pr));
    if (fresh(pr.closed_at)) {
      const action = pr.merged_at ? 'merged' : 'closed';
      emit(`pr:${pr.number}:${action}:${pr.closed_at}`, pr.closed_at, itemEmbed(repo, 'PR', action, pr));
    }
  }

  for (const issue of issues) {
    if (fresh(issue.created_at)) emit(`issue:${issue.number}:opened`, issue.created_at, itemEmbed(repo, 'Issue', 'opened', issue));
    if (fresh(issue.closed_at)) {
      emit(`issue:${issue.number}:closed:${issue.closed_at}`, issue.closed_at, itemEmbed(repo, 'Issue', 'closed', issue));
    }
  }

  state.lastCheck[repo] = now;
  if (state.seen.length > MAX_SEEN) state.seen.splice(0, state.seen.length - MAX_SEEN);
  return events.sort((a, b) => a.ts - b.ts).map((e) => e.embed);
}
