/**
 * WeChatLink — Unified poll -> reply / forward-to-draft agent loop example (Module A + Module B).
 *
 * - Normal messages sent to your iLink / ClawBot contact receive an immediate bot reply.
 * - Messages prefixed with "转发：" or "[转发]" are saved to the Module B approval queue
 *   with an AI-generated pending draft so you can review, approve, and manually copy-send.
 *
 * Prerequisite:
 *   Run `node src/cli.js init` once to complete QR scan authorization.
 *
 * Run:
 *   node examples/agent-loop.mjs
 */

import { createBridge } from '../src/index.js';

const POLL_INTERVAL_MS = 2500;
const MIN_SEND_INTERVAL_MS = 1100;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Replace this stub with your own LLM / AI agent call.
 *
 * @param {string} userText
 * @returns {Promise<string>}
 */
async function askYourAgent(userText) {
  return `建议回复：已收到「${userText}」，我稍后跟进确认。`;
}

async function main() {
  const bridge = createBridge({
    minSendIntervalMs: MIN_SEND_INTERVAL_MS,
  });

  const current = await bridge.status();
  if (!current.logged_in) {
    console.error('Not logged in yet. Run `node src/cli.js init` first to scan the bot QR code.');
    process.exit(1);
  }

  console.log(
    `Bot loop running (bot_id=${current.ilink_bot_id ?? 'connected'}). Press Ctrl+C to stop.`
  );

  while (true) {
    try {
      const messages = await bridge.pollMessages();

      for (const msg of messages) {
        if (!msg.context_token) {
          continue;
        }

        const prompt = msg.text ?? '[non-text message]';
        const forwardMatch = prompt.match(/^(?:转发[:：]|\[转发\])\s*(.+)$/s);

        if (forwardMatch) {
          const forwardedContent = forwardMatch[1].trim();
          const inboxItem = await bridge.createForwardInbox({
            text: forwardedContent,
            from: msg.from_user_id,
          });
          const proposedReply = await askYourAgent(forwardedContent);
          const draft = await bridge.createDraft({
            inbox_id: inboxItem.id,
            text: proposedReply,
          });

          await bridge.sendTextReply({
            to_user_id: msg.from_user_id,
            context_token: msg.context_token,
            text: `已生成待审批草稿 (${draft.id})：\n${proposedReply}\n\n请运行 \`node src/cli.js draft approve ${draft.id}\` 并使用 \`draft copy ${draft.id}\` 手动复制发送。`,
          });
        } else {
          const answer = await askYourAgent(prompt);
          await bridge.sendTextReply({
            to_user_id: msg.from_user_id,
            context_token: msg.context_token,
            text: answer,
          });
        }

        // Respect rate limiting when multiple messages arrive in a single batch.
        await sleep(MIN_SEND_INTERVAL_MS);
      }
    } catch (err) {
      if (err?.code === 'SESSION_EXPIRED') {
        console.error(
          'Session expired (errcode -14). Re-run `node src/cli.js init` to refresh QR login.'
        );
        process.exit(1);
      }
      console.error(`Loop warning [${err?.code || 'ERROR'}]: ${err?.message || err}`);
    }

    await sleep(POLL_INTERVAL_MS);
  }
}

main();
