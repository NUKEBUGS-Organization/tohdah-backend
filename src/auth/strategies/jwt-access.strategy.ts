import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { PassportStrategy } from '@nestjs/passport';
import type { Model } from 'mongoose';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { User, type UserDocument } from '../../users/schemas/user.schema';

export type AccessJwtPayload = {
  sub: string;
  email: string;
};

export type RequestUser = {
  userId: string;
  email: string;
};

/** How long an account-status lookup is reused before hitting MongoDB again. */
const STATUS_CACHE_MS = 10_000;

@Injectable()
export class JwtAccessStrategy extends PassportStrategy(Strategy, 'jwt') {
  private readonly statusCache = new Map<string, { active: boolean; at: number }>();

  constructor(
    config: ConfigService,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
    });
  }

  /**
   * Rejects tokens of deleted, suspended or banned accounts so a suspension takes effect
   * within seconds instead of when the access token expires.
   */
  async validate(payload: AccessJwtPayload): Promise<RequestUser> {
    if (!(await this.isActive(payload.sub))) {
      throw new UnauthorizedException('Account is not active');
    }
    return { userId: payload.sub, email: payload.email };
  }

  private async isActive(userId: string): Promise<boolean> {
    const now = Date.now();
    const hit = this.statusCache.get(userId);
    if (hit && now - hit.at < STATUS_CACHE_MS) return hit.active;

    const user = await this.userModel
      .findById(userId)
      .select('accountStatus')
      .lean()
      .exec()
      .catch(() => null);
    const active = !!user && (user.accountStatus ?? 'active') === 'active';
    if (this.statusCache.size > 10_000) this.statusCache.clear();
    this.statusCache.set(userId, { active, at: now });
    return active;
  }
}
