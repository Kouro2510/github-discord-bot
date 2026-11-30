import { readFile, writeFile } from 'node:fs/promises';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { collectEvents } from './poller.js';
import { buildCommands, handleCommand } from './commands.js';

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`Thiếu biến môi trường ${name}. Xem file .env.example.`);
    process.exit(1);
  }
  return value;
}

const config = {
  discordToken: required('DISCORD_TOKEN'),
  channelId: required('DISCORD_CHANNEL_ID'),
  guildId: process.env.DISCORD_GUILD_ID?.trim() || undefined,
  repos: required('GITHUB_REPOS').split(',').map((s) => s.trim()).filter(Boolean),
  pollMs: Math.max(15, Number(process.env.POLL_INTERVAL_SECONDS) || 60) * 1000,
  notifyCiStart: process.env.CI_NOTIFY_START === 'true',
};

const bad = config.repos.find((r) => !/^[\w.-]+\/[\w.-]+$/.test(r));
if (bad) {
  console.error(`GITHUB_REPOS sai định dạng: "${bad}" (phải là owner/repo)`);
  process.exit(1);
}
if (!process.env.GITHUB_TOKEN) {
  console.warn('Chưa có GITHUB_TOKEN: chỉ đọc được repo public và giới hạn 60 request/giờ.');
}

// Lưu mốc đã kiểm tra ra file để khi khởi động lại bot vẫn báo bù sự kiện xảy ra lúc tắt.
const STATE_FILE = process.env.STATE_FILE || 'state.json';

async function loadState() {
  try {
    const s = JSON.parse(await readFile(STATE_FILE, 'utf8'));
    return { lastCheck: s.lastCheck ?? {}, seen: s.seen ?? [], pushInit: s.pushInit ?? {} };
  } catch {
    return { lastCheck: {}, seen: [], pushInit: {} };
  }
}

const state = await loadState();
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

async function pollOnce(channel) {
  for (const repo of config.repos) {
    try {
      const messages = await collectEvents(repo, state, { notifyCiStart: config.notifyCiStart });
      // Mỗi sự kiện một tin nhắn để nút bấm nằm ngay dưới embed tương ứng.
      for (const message of messages) await channel.send(message);
      if (messages.length) console.log(`[${repo}] đã gửi ${messages.length} thông báo`);
    } catch (err) {
      console.error(`[${repo}] lỗi khi kiểm tra:`, err.message);
    }
  }
  await writeFile(STATE_FILE, JSON.stringify(state)).catch((err) =>
    console.error('Không ghi được state:', err.message),
  );
}

client.once(Events.ClientReady, async (c) => {
  console.log(`Đã đăng nhập: ${c.user.tag}`);

  const channel = await c.channels.fetch(config.channelId).catch(() => null);
  if (!channel?.isSendable()) {
    console.error(`Không gửi được vào kênh ${config.channelId}. Kiểm tra ID kênh và quyền của bot.`);
    process.exit(1);
  }

  try {
    await c.application.commands.set(buildCommands(config.repos), config.guildId);
    console.log(`Đã đăng ký slash command (${config.guildId ? 'server' : 'toàn cục, có thể mất tới 1 giờ'})`);
  } catch (err) {
    console.error('Không đăng ký được slash command:', err.message);
  }

  console.log(`Theo dõi ${config.repos.join(', ')} mỗi ${config.pollMs / 1000}s`);
  const loop = async () => {
    await pollOnce(channel);
    setTimeout(loop, config.pollMs);
  };
  loop();
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  try {
    await handleCommand(interaction, config.repos);
  } catch (err) {
    console.error('Lỗi xử lý lệnh:', err);
  }
});

client.login(config.discordToken);
