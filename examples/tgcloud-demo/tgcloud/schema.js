import { integer, table, text } from 'sdk/db';

export const subscribers = table('subscribers', {
  chatId: text('chat_id').primaryKey(),
  firstName: text('first_name'),
  joinedAt: integer('joined_at').notNull(),
});
