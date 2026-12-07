import { and, eq, sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/index.js';
import { monthlyUsage, users } from '../db/schema.js';

export type AuthMode = 'single' | 'multi';

export function getYearMonthUtc(date: Date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export interface QuotaReservationResult {
  allowed: boolean;
  usedCount: number;
  monthlyLimit: number;
}

export interface MonthlyQuotaStatus {
  yearMonth: string;
  usedCount: number;
  monthlyLimit: number;
  remaining: number;
}

export class QuotaService {
  constructor(
    private readonly db: AppDatabase,
    private readonly authMode: AuthMode,
  ) {}

  async reserve(
    userId: string,
    amount: number,
    now: Date = new Date(),
  ): Promise<QuotaReservationResult> {
    if (this.authMode === 'single' || amount <= 0) {
      return { allowed: true, usedCount: 0, monthlyLimit: Number.MAX_SAFE_INTEGER };
    }

    const yearMonth = getYearMonthUtc(now);

    return this.db.transaction(async (tx) => {
      const [user] = await tx
        .select({ monthlyLimit: users.monthlyLimit })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      if (!user) {
        return { allowed: false, usedCount: 0, monthlyLimit: 0 };
      }

      await tx
        .insert(monthlyUsage)
        .values({ userId, yearMonth, usedCount: 0, updatedAt: now })
        .onConflictDoNothing();

      const updated = await tx
        .update(monthlyUsage)
        .set({
          usedCount: sql`${monthlyUsage.usedCount} + ${amount}`,
          updatedAt: now,
        })
        .where(
          and(
            eq(monthlyUsage.userId, userId),
            eq(monthlyUsage.yearMonth, yearMonth),
            sql`${monthlyUsage.usedCount} + ${amount} <= ${user.monthlyLimit}`,
          ),
        )
        .returning({ usedCount: monthlyUsage.usedCount });

      if (updated.length === 0) {
        const [current] = await tx
          .select({ usedCount: monthlyUsage.usedCount })
          .from(monthlyUsage)
          .where(and(eq(monthlyUsage.userId, userId), eq(monthlyUsage.yearMonth, yearMonth)))
          .limit(1);
        return {
          allowed: false,
          usedCount: current?.usedCount ?? 0,
          monthlyLimit: user.monthlyLimit,
        };
      }

      return {
        allowed: true,
        usedCount: updated[0]!.usedCount,
        monthlyLimit: user.monthlyLimit,
      };
    });
  }

  async refund(userId: string, amount: number, now: Date = new Date()): Promise<void> {
    if (this.authMode === 'single' || amount <= 0) {
      return;
    }
    const yearMonth = getYearMonthUtc(now);

    await this.db
      .update(monthlyUsage)
      .set({
        usedCount: sql`GREATEST(0, ${monthlyUsage.usedCount} - ${amount})`,
        updatedAt: now,
      })
      .where(and(eq(monthlyUsage.userId, userId), eq(monthlyUsage.yearMonth, yearMonth)));
  }

  async getStatus(userId: string, now: Date = new Date()): Promise<MonthlyQuotaStatus> {
    const yearMonth = getYearMonthUtc(now);
    const [user] = await this.db
      .select({ monthlyLimit: users.monthlyLimit })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    const [usage] = await this.db
      .select({ usedCount: monthlyUsage.usedCount })
      .from(monthlyUsage)
      .where(and(eq(monthlyUsage.userId, userId), eq(monthlyUsage.yearMonth, yearMonth)))
      .limit(1);

    const monthlyLimit = user?.monthlyLimit ?? 0;
    const usedCount = usage?.usedCount ?? 0;

    return {
      yearMonth,
      usedCount,
      monthlyLimit,
      remaining: Math.max(0, monthlyLimit - usedCount),
    };
  }
}
