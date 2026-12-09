import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { User, type UserDocument } from './schemas/user.schema';

/** Default starting value for the public "members signed up" counter. */
export const DEFAULT_SIGNUP_COUNTER_BASE = 10303;
const CACHE_MS = 15_000;

/**
 * Unauthenticated stats for the marketing landing page.
 * `signupCount` = configured base (SIGNUP_COUNTER_BASE, default 10303) + real non-admin users.
 */
@Controller('public')
export class PublicStatsController {
  private cached: { value: number; at: number } | null = null;

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly config: ConfigService,
  ) {}

  @Get('signup-count')
  async getSignupCount(): Promise<{ signupCount: number }> {
    const now = Date.now();
    if (!this.cached || now - this.cached.at > CACHE_MS) {
      const registered = await this.userModel.countDocuments({ role: 'user' }).exec();
      this.cached = { value: this.base() + registered, at: now };
    }
    return { signupCount: this.cached.value };
  }

  private base(): number {
    const raw = Number(this.config.get<string>('SIGNUP_COUNTER_BASE'));
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : DEFAULT_SIGNUP_COUNTER_BASE;
  }
}
