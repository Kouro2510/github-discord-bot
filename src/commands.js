import { SlashCommandBuilder } from 'discord.js';
import { listRuns, listPulls, listIssues } from './github.js';
import { CI_STYLE } from './poller.js';

const rel = (iso) => `<t:${Math.floor(Date.parse(iso) / 1000)}:R>`;
const clip = (s, n = 70) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const VIEWS = {
  ci: {
    description: 'Xem các lần chạy CI/CD gần nhất',
    title: 'CI/CD gần nhất',
    empty: 'Chưa có lần chạy workflow nào.',
    fetch: (repo) => listRuns(repo, 10),
    line: (r) => {
      const icon = r.status === 'completed' ? (CI_STYLE[r.conclusion]?.icon ?? '❔') : '🔄';
      return `${icon} [${clip(r.name, 40)} #${r.run_number}](${r.html_url}) · \`${r.head_branch ?? '—'}\` · ${r.actor?.login ?? '—'} · ${rel(r.updated_at)}`;
    },
  },
  prs: {
    description: 'Xem các Pull Request đang mở',
    title: 'Pull Request đang mở',
    empty: 'Không có PR nào đang mở.',
    fetch: (repo) => listPulls(repo, 'open', 10),
    line: (p) =>
      `${p.draft ? '📝' : '🟢'} [#${p.number} ${clip(p.title)}](${p.html_url}) · ${p.user?.login ?? '—'} · ${rel(p.updated_at)}`,
  },
  issues: {
    description: 'Xem các Issue đang mở',
    title: 'Issue đang mở',
    empty: 'Không có issue nào đang mở.',
    // Lấy dư vì endpoint issues lẫn cả PR (đã được lọc bỏ trong listIssues).
    fetch: (repo) => listIssues(repo, 'open', 30).then((a) => a.slice(0, 10)),
    line: (i) =>
      `🟢 [#${i.number} ${clip(i.title)}](${i.html_url}) · ${i.user?.login ?? '—'} · ${rel(i.updated_at)}`,
  },
};

export function buildCommands(repos) {
  return Object.entries(VIEWS).map(([name, view]) =>
    new SlashCommandBuilder()
      .setName(name)
      .setDescription(view.description)
      .addStringOption((opt) =>
        opt
          .setName('repo')
          .setDescription('Repo cần xem (mặc định: repo đầu tiên)')
          .addChoices(...repos.slice(0, 25).map((r) => ({ name: r, value: r }))),
      )
      .toJSON(),
  );
}

export async function handleCommand(interaction, repos) {
  const view = VIEWS[interaction.commandName];
  if (!view) return;
  const repo = interaction.options.getString('repo') ?? repos[0];

  await interaction.deferReply();
  try {
    const items = await view.fetch(repo);
    await interaction.editReply({
      embeds: [
        {
          color: 0x0969da,
          title: `${view.title} — ${repo}`,
          url: `https://github.com/${repo}`,
          description: (items.map(view.line).join('\n') || view.empty).slice(0, 4096),
        },
      ],
    });
  } catch (err) {
    console.error(`[/${interaction.commandName}]`, err);
    await interaction.editReply(`⚠️ Không lấy được dữ liệu từ GitHub: ${err.message.slice(0, 300)}`);
  }
}
