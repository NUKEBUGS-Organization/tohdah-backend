/**
 * Seeds the platform admin account (idempotent). The API server also does this on
 * startup when ADMIN_EMAIL and ADMIN_PASSWORD are set (see AdminBootstrapService).
 *
 * Usage (from `tohdah-backend/`):  npm run seed:admin
 *
 * Reads from the environment / `.env`:
 *   ADMIN_EMAIL           required
 *   ADMIN_PASSWORD        required, min 12 chars; never committed
 *   ADMIN_NAME            default "Tohdah Admin"
 *   ADMIN_ROLE            admin | superadmin (default superadmin)
 *   ADMIN_RESET_PASSWORD  true to overwrite the password of an existing account
 */

import '../env-loader';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import mongoose, { type Model } from 'mongoose';
import { ensureAdmin } from '../users/admin-seed';
import {
  User,
  UserSchema,
  type UserDocument,
} from '../users/schemas/user.schema';

const logger = new Logger('SeedAdmin');

async function main() {
  await mongoose.connect(
    process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/tohdah',
  );
  const userModel = mongoose.model(
    User.name,
    UserSchema,
  ) as unknown as Model<UserDocument>;
  const res = await ensureAdmin(userModel, process.env);
  await mongoose.disconnect();
  if (res.action === 'skipped') throw new Error(res.reason);
  logger.log(`${res.action} ${res.role} ${res.email}`);
}

main().catch((err: unknown) => {
  logger.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
