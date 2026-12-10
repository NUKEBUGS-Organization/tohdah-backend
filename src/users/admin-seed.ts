import * as bcrypt from 'bcrypt';
import { randomInt } from 'crypto';
import type { Model } from 'mongoose';
import type { UserDocument } from './schemas/user.schema';

const SALT_ROUNDS = 10;
const REF_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export type AdminSeedEnv = {
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_NAME?: string;
  ADMIN_ROLE?: string;
  ADMIN_RESET_PASSWORD?: string;
};

export type AdminSeedResult =
  | { action: 'skipped'; reason: string }
  | {
      action: 'created' | 'promoted';
      email: string;
      role: string;
      passwordReset: boolean;
    };

async function uniqueReferralCode(
  userModel: Model<UserDocument>,
): Promise<string> {
  for (let i = 0; i < 8; i++) {
    let code = '';
    for (let j = 0; j < 8; j++) code += REF_CHARS[randomInt(REF_CHARS.length)];
    if (!(await userModel.exists({ referralCode: code }))) return code;
  }
  throw new Error('Could not generate referral code');
}

/**
 * Creates the platform admin from ADMIN_* settings, or promotes an existing account with
 * that email. Idempotent. The password is only changed for an existing account when
 * ADMIN_RESET_PASSWORD=true.
 */
export async function ensureAdmin(
  userModel: Model<UserDocument>,
  env: AdminSeedEnv,
): Promise<AdminSeedResult> {
  const email = (env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const password = env.ADMIN_PASSWORD ?? '';
  if (!email) return { action: 'skipped', reason: 'ADMIN_EMAIL is not set' };
  if (password.length < 12) {
    return {
      action: 'skipped',
      reason: 'ADMIN_PASSWORD must be at least 12 characters',
    };
  }
  const fullName = env.ADMIN_NAME?.trim() || 'Tohdah Admin';
  const role = env.ADMIN_ROLE === 'admin' ? 'admin' : 'superadmin';

  const existing = await userModel.findOne({ email }).exec();
  if (existing) {
    const reset = env.ADMIN_RESET_PASSWORD === 'true';
    const update: Record<string, unknown> = { role, accountStatus: 'active' };
    if (reset) update.passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    await userModel.updateOne({ _id: existing._id }, { $set: update }).exec();
    return { action: 'promoted', email, role, passwordReset: reset };
  }

  await userModel.create({
    fullName,
    email,
    phoneNumber: '+10000000000',
    passwordHash: await bcrypt.hash(password, SALT_ROUNDS),
    authProvider: 'local',
    role,
    isEmailVerified: true,
    referralCode: await uniqueReferralCode(userModel),
  });
  return { action: 'created', email, role, passwordReset: false };
}
