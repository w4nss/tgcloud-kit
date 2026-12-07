import type { TelegramClient } from './client.js';
import type { DispatchRequest, TelegramOutcome } from './types.js';

export interface TelegramDispatcherOptions {
  client: TelegramClient;
  /** Per-private-chat cooldown in ms (default 1000ms = 1 msg/s per STATE_MACHINE.md) */
  privateChatCooldownMs?: number;
  /** Max messages per minute per group/channel chat (default 18 = safety margin below 20) */
  groupMaxPerMinute?: number;
  /** Safety padding added to Telegram's retry_after in ms (default 500ms) */
  retryAfterPaddingMs?: number;
  /** Injectable clock/sleep for deterministic unit tests */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface ChatLimiterState {
  timestamps: number[];
  chain: Promise<void>;
  pending: number;
}

interface BotLimiterState {
  /** Sliding 1-second window of dispatch timestamps */
  botWindow: number[];
  /** Independent per-chat chains so 1 slow group chat never head-of-line blocks other chats */
  chats: Map<string, ChatLimiterState>;
  /** Global freeze deadline after HTTP 429 */
  pausedUntilMs: number;
  /** Serializes global bot-level slot acquisition */
  botChain: Promise<void>;
  lastCleanupMs: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isGroupOrChannelChat(chatId: string): boolean {
  return chatId.startsWith('-') || chatId.startsWith('@');
}

export class TelegramDispatcher {
  private readonly client: TelegramClient;
  private readonly privateChatCooldownMs: number;
  private readonly groupMaxPerMinute: number;
  private readonly retryAfterPaddingMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly bots = new Map<string, BotLimiterState>();

  constructor(options: TelegramDispatcherOptions) {
    this.client = options.client;
    this.privateChatCooldownMs = options.privateChatCooldownMs ?? 1_000;
    this.groupMaxPerMinute = options.groupMaxPerMinute ?? 18;
    this.retryAfterPaddingMs = options.retryAfterPaddingMs ?? 500;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  getPausedUntilMs(projectId: string): number {
    return this.bots.get(projectId)?.pausedUntilMs ?? 0;
  }

  async dispatch(req: DispatchRequest): Promise<TelegramOutcome> {
    const rateLimit = Math.max(1, Math.min(28, Math.floor(req.rateLimitPerSec || 25)));
    const state = this.getOrCreateBotState(req.projectId);

    // Serialize per chatId so the next message to the SAME chat waits until the previous one
    // actually fires (even across 429 freezes), while per-chat sleeps happen OUTSIDE botChain
    // so slow/throttled chats never head-of-line block other chats.
    const { promise: callPromise } = await this.enqueueForChatAndStart(state, req, rateLimit);
    const outcome = await callPromise;

    if (outcome.kind === 'rate_limited') {
      const freezeUntil =
        this.now() + outcome.retryAfterSec * 1_000 + this.retryAfterPaddingMs;
      if (freezeUntil > state.pausedUntilMs) {
        state.pausedUntilMs = freezeUntil;
      }
    }

    return outcome;
  }

  private getOrCreateBotState(projectId: string): BotLimiterState {
    let state = this.bots.get(projectId);
    if (!state) {
      state = {
        botWindow: [],
        chats: new Map(),
        pausedUntilMs: 0,
        botChain: Promise.resolve(),
        lastCleanupMs: this.now(),
      };
      this.bots.set(projectId, state);
    }
    return state;
  }

  private async enqueueForChatAndStart(
    state: BotLimiterState,
    req: DispatchRequest,
    rateLimitPerSec: number,
  ): Promise<{ promise: Promise<TelegramOutcome> }> {
    const isGroup = isGroupOrChannelChat(req.chatId);
    const chatWindowMs = isGroup ? 60_000 : this.privateChatCooldownMs;
    const chatMaxCalls = isGroup ? this.groupMaxPerMinute : 1;

    let chatState = state.chats.get(req.chatId);
    if (!chatState) {
      chatState = { timestamps: [], chain: Promise.resolve(), pending: 0 };
      state.chats.set(req.chatId, chatState);
    }
    chatState.pending += 1;

    const next = chatState.chain.then(async () => {
      try {
        // 1. Wait for per-chat limit OUTSIDE global botChain (zero cross-chat head-of-line blocking)
        if (chatWindowMs > 0) {
          while (true) {
            const current = this.now();
            const cutoff = current - chatWindowMs;
            while (chatState.timestamps.length > 0 && chatState.timestamps[0]! <= cutoff) {
              chatState.timestamps.shift();
            }
            if (chatState.timestamps.length >= chatMaxCalls) {
              const oldest = chatState.timestamps[0]!;
              const waitMs = oldest + chatWindowMs - current + 1;
              if (waitMs > 0) {
                await this.sleep(waitMs);
                continue;
              }
            }
            break;
          }
        }

        // 2. Acquire global bot slot (429 freeze + rateLimitPerSec), record BOTH timestamps at
        // actual fire time, and launch HTTP call without awaiting network latency inside either lock.
        return await this.acquireBotSlotAndStart(state, chatState, req, rateLimitPerSec);
      } finally {
        chatState.pending -= 1;
      }
    });

    chatState.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async acquireBotSlotAndStart(
    state: BotLimiterState,
    chatState: ChatLimiterState,
    req: DispatchRequest,
    rateLimitPerSec: number,
  ): Promise<{ promise: Promise<TelegramOutcome> }> {
    const next = state.botChain.then(async () => {
      while (true) {
        const current = this.now();

        if (state.pausedUntilMs > current) {
          await this.sleep(state.pausedUntilMs - current);
          continue;
        }

        const botCutoff = current - 1_000;
        while (state.botWindow.length > 0 && state.botWindow[0]! <= botCutoff) {
          state.botWindow.shift();
        }

        if (state.botWindow.length >= rateLimitPerSec) {
          const oldest = state.botWindow[0]!;
          const waitMs = oldest + 1_000 - current + 1;
          if (waitMs > 0) {
            await this.sleep(waitMs);
            continue;
          }
        }

        const reservedAt = this.now();
        state.botWindow.push(reservedAt);
        chatState.timestamps.push(reservedAt);
        this.maybeCleanupStaleChats(state, reservedAt);

        // Wrap in a non-thenable box so async does not unwrap/await the HTTP response
        return {
          promise: this.client.callMethod(req.botToken, req.method, req.chatId, req.payload),
        };
      }
    });

    state.botChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private maybeCleanupStaleChats(state: BotLimiterState, current: number): void {
    if (current - state.lastCleanupMs < 120_000) {
      return;
    }
    state.lastCleanupMs = current;
    const cutoff = current - 65_000;
    for (const [key, chatState] of state.chats.entries()) {
      while (chatState.timestamps.length > 0 && chatState.timestamps[0]! <= cutoff) {
        chatState.timestamps.shift();
      }
      if (chatState.timestamps.length === 0 && chatState.pending === 0) {
        state.chats.delete(key);
      }
    }
  }
}
