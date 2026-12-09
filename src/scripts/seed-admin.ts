/**
 * Seeds the platform admin account (idempotent).
 *
 * Usage (from `tohdah-backend/`):  npm run seed:admin
 *
 * Reads from `.env`:
 *   ADMIN_EMAIL     (default admin@tohdah.com)
 *   ADMIN_PASSWORD  (required, min 12 chars; never committed)
 *   ADMIN_NAME      (default "Tohdah Admin")
 *   ADMIN_ROLE      admin | superadmin (default superadmin; superadmin can change user roles)
 *
 * If the email already exists it is promoted to ADMIN_ROLE; the password is
 * only reset when ADMIN_RESET_PASSWORD=true.
 */

import '../env-loader';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import mongoose from 'mongoose';
import * as bcrypt from 'bcrypt';
import { randomInt } from 'crypto';
import { User, UserSchema } from '../users/schemas/user.schema';

const SALT_ROUNDS = 10;
const REF_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

async function uniqueReferralCode(
  UserModel: mongoose.Model<{ referralCode?: string }>,
): Promise<string> {
  for (let i = 0; i < 8; i++) {
    let code = '';
    for (let j = 0; j < 8; j++) {
      code += REF_CHARS[randomInt(REF_CHARS.length)];
    }
    const exists = await UserModel.exists({ referralCode: code });
    if (!exists) return code;
  }
  throw new Error('Could not generate referral code');
}

const logger = new Logger('SeedAdmin');

async function main() {
  const uri =
    process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/tohdah';

  await mongoose.connect(uri);

  const UserModel = mongoose.model(User.name, UserSchema);

  const email = (process.env.ADMIN_EMAIL ?? 'admin@tohdah.com').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD ?? '';
  const fullName = process.env.ADMIN_NAME?.trim() || 'Tohdah Admin';
  const role = process.env.ADMIN_ROLE === 'admin' ? 'admin' : 'superadmin';
  if (password.length < 12) {
    throw new Error('Set ADMIN_PASSWORD (min 12 characters) in .env before seeding.');
  }

  const existing = await UserModel.findOne({ email }).exec();
  if (existing) {
    const update: Record<string, unknown> = { role, accountStatus: 'active' };
    if (process.env.ADMIN_RESET_PASSWORD === 'true') {
      update.passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    }
    await UserModel.updateOne({ _id: existing._id }, { $set: update }).exec();
    logger.log(`Admin ${email} already existed: ensured role=${role}.`);
  } else {
    await UserModel.create({
      fullName,
      email,
      phoneNumber: '+10000000000',
      passwordHash: await bcrypt.hash(password, SALT_ROUNDS),
      authProvider: 'local',
      role,
      isEmailVerified: true,
      referralCode: await uniqueReferralCode(UserModel),
    });
    logger.log(`Created ${role} ${email}.`);
  }
  await mongoose.disconnect();
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  logger.error(msg);
  process.exit(1);
});
