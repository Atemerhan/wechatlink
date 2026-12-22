/**
 * WeChatLink — Minimal WeChat iLink / ClawBot echo-bot example (Module A).
 *
 * Safety scope:
 *   - QR scan authorization only (never asks for a WeChat password).
 *   - Replies only inside your dedicated WeChat bot contact conversation.
 *
 * Prerequisite:
 *   node src/cli.js init
 *
 * Run:
 *   node examples/echo-bot.mjs
 */

import { createBridge } from '../src/index.js';

const POLL_INTERVAL_MS = 2000;
const MIN_SEND_INTERVAL_MS = 1100;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const bridge = createBridge({
    minSendIntervalMs: MIN_SEND_INTERVAL_MS,
  });

  const st = await bridge.status();
  if (!st.logged_in) {
    console.error('Not logged in. Run `node src/cli.js init` to scan the bot QR code first.');
    process.exit(1);
  }

  console.log(`Echo bot listening (bot_id=${st.ilink_bot_id ?? 'connected'}). Press Ctrl+C to stop.`);

  while (true) {
    try {
      const messages = await bridge.pollMessages();
      for (const msg of messages) {
        if (!msg.context_token) {
          continue;
        }
        const incoming = msg.text ?? '[非文本消息]';
        await bridge.sendTextReply({
          to_user_id: msg.from_user_id,
          context_token: msg.context_token,
          text: `收到：${incoming}`,
        });
        await sleep(MIN_SEND_INTERVAL_MS);
      }
    } catch (err) {
      if (err?.code === 'SESSION_EXPIRED') {
        console.error('Session expired (errcode -14). Re-run `node src/cli.js init`.');
        process.exit(1);
      }
      console.error(`Echo loop warning [${err?.code || 'ERROR'}]: ${err?.message || err}`);
    }

    await sleep(POLL_INTERVAL_MS);
  }
}

main();
