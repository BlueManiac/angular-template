import { asc } from 'drizzle-orm';
import { serverFn } from '@analogjs/router/server';
import { z } from 'zod';
import { db } from '../../infrastructure/db/client';
import { users } from './users.schema';

const newUserSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name.'),
  email: z.string().trim().pipe(z.email('Enter a valid email address.')),
});

export const listUsers = serverFn(async () => db.select().from(users).orderBy(asc(users.id)));

export const createUser = serverFn({ input: newUserSchema }, async (input) => {
  const createdUsers = await db.insert(users).values(input).returning();
  const createdUser = createdUsers[0];

  if (!createdUser) {
    throw new Error('User creation did not return a user.');
  }

  return createdUser;
});
