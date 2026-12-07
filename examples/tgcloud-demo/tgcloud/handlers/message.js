import { api, db } from 'sdk';
import { KIT_CONFIG } from 'lib/config';
import { TgCloudKitError, createKit } from 'lib/tgcloud-kit';
import { subscribers } from '../schema.js';

const kit = createKit(KIT_CONFIG);

export default async function (message) {
  const text = (message.text ?? '').trim();
  const chatId = String(message.chat.id);

  if (text === '/start') {
    await db
      .insert(subscribers)
      .values({
        chatId,
        firstName: message.from?.first_name ?? null,
        joinedAt: Math.floor(Date.now() / 1000),
      })
      .onConflictDoNothing();

    // Clear previous 403 block mark if user restarted the bot
    try {
      await kit.unblockChat(chatId);
    } catch {
      // Ignore if tgcloud-kit is not configured yet
    }

    await api.sendMessage({
      chat_id: chatId,
      text: [
        'tgcloud-kit demo bot is ready!',
        '',
        'Commands:',
        '/remind 60 Check the oven — schedule a delayed reminder',
        '/cancel <job_id> — cancel a pending reminder',
        '/daily Good morning! — set a 09:00 UTC daily cron message',
        '/broadcast Hello everyone! — send to all saved subscribers',
      ].join('\n'),
    });
    return;
  }

  if (text.startsWith('/remind ')) {
    const rest = text.slice('/remind '.length).trim();
    const spaceIdx = rest.indexOf(' ');
    const delaySeconds = Number.parseInt(spaceIdx === -1 ? rest : rest.slice(0, spaceIdx), 10);
    const reminderText = spaceIdx === -1 ? 'Reminder!' : rest.slice(spaceIdx + 1).trim();

    if (!Number.isInteger(delaySeconds) || delaySeconds < 1 || delaySeconds > 86_400) {
      await api.sendMessage({
        chat_id: chatId,
        text: 'Usage: /remind <seconds 1..86400> <message>',
      });
      return;
    }

    try {
      const job = await kit.schedule({
        chatId,
        delaySeconds,
        method: 'sendMessage',
        payload: { text: `Reminder: ${reminderText}` },
        idempotencyKey: `remind_${chatId}_${message.message_id}`,
      });

      await api.sendMessage({
        chat_id: chatId,
        text: `Scheduled for ${job.runAt}\nJob ID: ${job.id}\nCancel with: /cancel ${job.id}`,
      });
    } catch (err) {
      const msg = err instanceof TgCloudKitError ? `${err.code}: ${err.message}` : String(err);
      await api.sendMessage({ chat_id: chatId, text: `Failed to schedule: ${msg}` });
    }
    return;
  }

  if (text.startsWith('/cancel ')) {
    const jobId = text.slice('/cancel '.length).trim();
    try {
      await kit.cancelJob(jobId);
      await api.sendMessage({ chat_id: chatId, text: `Cancelled job ${jobId}` });
    } catch (err) {
      const msg = err instanceof TgCloudKitError ? `${err.code}: ${err.message}` : String(err);
      await api.sendMessage({ chat_id: chatId, text: `Could not cancel: ${msg}` });
    }
    return;
  }

  if (text.startsWith('/daily ')) {
    const dailyText = text.slice('/daily '.length).trim();
    if (!dailyText) {
      await api.sendMessage({ chat_id: chatId, text: 'Usage: /daily <message>' });
      return;
    }

    try {
      const cron = await kit.upsertCron(`daily_${chatId}`, {
        cron: '0 9 * * *',
        timezone: 'UTC',
        chatId,
        method: 'sendMessage',
        payload: { text: dailyText },
      });

      await api.sendMessage({
        chat_id: chatId,
        text: `Daily cron saved! Next run: ${cron.nextRunAt}`,
      });
    } catch (err) {
      const msg = err instanceof TgCloudKitError ? `${err.code}: ${err.message}` : String(err);
      await api.sendMessage({ chat_id: chatId, text: `Failed to save daily cron: ${msg}` });
    }
    return;
  }

  if (text.startsWith('/broadcast ')) {
    const broadcastText = text.slice('/broadcast '.length).trim();
    if (!broadcastText) {
      await api.sendMessage({ chat_id: chatId, text: 'Usage: /broadcast <message>' });
      return;
    }

    const rows = await db.select().from(subscribers);
    const chatIds = rows.map((r) => r.chatId);

    if (chatIds.length === 0) {
      await api.sendMessage({ chat_id: chatId, text: 'No subscribers saved yet.' });
      return;
    }

    try {
      const campaign = await kit.broadcast({
        name: `Manual broadcast ${message.message_id}`,
        chatIds,
        method: 'sendMessage',
        payload: { text: broadcastText },
        skipBlocked: true,
        idempotencyKey: `bc_${chatId}_${message.message_id}`,
      });

      await api.sendMessage({
        chat_id: chatId,
        text: `Broadcast started (${campaign.id})\nQueued: ${campaign.totalCount}\nSkipped blocked: ${campaign.skippedBlockedCount}`,
      });
    } catch (err) {
      const msg = err instanceof TgCloudKitError ? `${err.code}: ${err.message}` : String(err);
      await api.sendMessage({ chat_id: chatId, text: `Failed to start broadcast: ${msg}` });
    }
  }
}
