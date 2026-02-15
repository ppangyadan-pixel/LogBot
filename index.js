const { Client, GatewayIntentBits, Partials, Events, ChannelType } = require("discord.js");

/** =========================
 * 설정
 * ========================= */
const TEMP_CATEGORY_IDS = new Set([
  "1467814570855895221",
  "1467817173794820284",
  "1467816841950003342",
  "1467816404068597904",
  "1467815716194353266",
]);

const LOG_CHANNEL_ID = "1472263756313530403";
const TOKEN = process.env.BOT_TOKEN;

if (!TOKEN) {
  console.log("❌ BOT_TOKEN 없음. Railway Variables에 BOT_TOKEN 추가해야 함");
  process.exit(1);
}

/** =========================
 * 멘션 무력화
 * ========================= */
function neutralizeMentions(text) {
  if (!text) return text;

  // @everyone / @here 무력화
  let t = text
    .replaceAll("@everyone", "@\u200beveryone")
    .replaceAll("@here", "@\u200bhere");

  // <@123>, <@!123>, <@&123> 형태 멘션도 핑 안 나게 깨뜨림
  t = t.replaceAll("<@", "<@\u200b");
  return t;
}

/** =========================
 * 클라이언트
 * ========================= */
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Message, Partials.Channel],

  // ✅ 디스코드 전송 시 멘션 파싱 자체를 막음
  allowedMentions: { parse: [] },
});

// sourceChannelId -> threadId (메모리 캐시)
const threadCache = new Map();

// 과도한 폭주 방지용 간단 큐
let sendQueue = Promise.resolve();
function enqueueSend(fn) {
  sendQueue = sendQueue.then(fn).catch(() => null);
  return sendQueue;
}

function makeThreadName(ch) {
  const safe = (ch?.name || "room").replace(/\s+/g, "-").slice(0, 35);
  return `room-${ch.id}-${safe}`;
}

async function getOrCreateThread(logChannel, sourceChannel) {
  const cached = threadCache.get(sourceChannel.id);
  if (cached) {
    const t = await logChannel.threads.fetch(cached).catch(() => null);
    if (t) return t;
    threadCache.delete(sourceChannel.id);
  }

  const thread = await logChannel.threads.create({
    name: makeThreadName(sourceChannel),
    autoArchiveDuration: 10080, // 7일
    reason: "Auto room logger",
  });

  threadCache.set(sourceChannel.id, thread.id);

  await enqueueSend(() =>
    thread.send({
      content:
        `🗂️ **로그 시작**\n` +
        `원본 채널: <#${sourceChannel.id}>\n` +
        `채널명: **${neutralizeMentions(sourceChannel.name)}**\n` +
        `채널ID: \`${sourceChannel.id}\``,
      allowedMentions: { parse: [] },
    })
  );

  return thread;
}

client.once(Events.ClientReady, () => {
  console.log(`✅ Logged in as ${client.user.tag}`);
});

client.on(Events.MessageCreate, async (msg) => {
  try {
    if (!msg.guild) return;
    if (msg.author?.bot) return;
    if (!msg.channel?.isTextBased?.()) return;

    // 임시 카테고리만
    if (!TEMP_CATEGORY_IDS.has(msg.channel.parentId)) return;

    const logChannel = await client.channels.fetch(LOG_CHANNEL_ID).catch(() => null);
    if (!logChannel || logChannel.type !== ChannelType.GuildText) return;

    const thread = await getOrCreateThread(logChannel, msg.channel);

    const contentRaw = (msg.content || "").trim();
    const content = neutralizeMentions(contentRaw);
    const attachments = [...msg.attachments.values()].map((a) => a.url);

    let out =
      `**${neutralizeMentions(msg.author.tag)}** ` +
      `_(${msg.channel.type === 2 ? "🔊" : "#"}${neutralizeMentions(msg.channel.name)})_\n` +
      `${content || "(텍스트 없음)"}`;

    if (attachments.length) out += `\n📎 첨부:\n${attachments.join("\n")}`;

    if (out.length > 1900) out = out.slice(0, 1900) + "\n...(잘림)";

    await enqueueSend(() =>
      thread.send({
        content: out,
        allowedMentions: { parse: [] },
      })
    );
  } catch (e) {
    console.error("ERROR:", e?.message || e);
  }
});

// (선택) 원본 채널 삭제되면 스레드에 흔적 남기기
client.on(Events.ChannelDelete, async (ch) => {
  try {
    if (!ch || ch.type !== ChannelType.GuildText) return;
    if (!TEMP_CATEGORY_IDS.has(ch.parentId)) return;

    const logChannel = await client.channels.fetch(LOG_CHANNEL_ID).catch(() => null);
    if (!logChannel || logChannel.type !== ChannelType.GuildText) return;

    const threadId = threadCache.get(ch.id);
    if (!threadId) return;

    const thread = await logChannel.threads.fetch(threadId).catch(() => null);
    if (!thread) return;

    await enqueueSend(() =>
      thread.send({
        content: `🧨 원본 채널 삭제됨: **${neutralizeMentions(ch.name)}** (\`${ch.id}\`)`,
        allowedMentions: { parse: [] },
      })
    );

    threadCache.delete(ch.id);
  } catch (e) {
    console.error("ERROR(ChannelDelete):", e?.message || e);
  }
});

client.login(TOKEN);

/** =========================
 * Railway keep-alive (필수)
 * - Web Service로 뜨면 PORT 바인딩 안 하면 Railway가 SIGTERM로 죽임
 * ========================= */
const http = require("http");
const PORT = process.env.PORT || 3000;

http
  .createServer((req, res) => {
    res.writeHead(200);
    res.end("LogBot Running");
  })
  .listen(PORT, "0.0.0.0", () => {
    console.log("🌐 HTTP server running on port", PORT);
  });
