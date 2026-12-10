import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ensureAdmin } from './admin-seed';
import { User, type UserDocument } from './schemas/user.schema';

/**
 * On startup, creates (or promotes) the admin account from ADMIN_EMAIL / ADMIN_PASSWORD
 * so hosted deployments need no shell access. Does nothing when they are not set, and
 * never blocks startup.
 */
@Injectable()
export class AdminBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger('AdminBootstrap');

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) return;
    try {
      const res = await ensureAdmin(this.userModel, process.env);
      if (res.action === 'skipped') {
        this.logger.warn(`Admin account not created: ${res.reason}`);
      } else {
        this.logger.log(
          `Admin account ${res.action}: ${res.email} (${res.role})${res.passwordReset ? ', password reset' : ''}`,
        );
      }
    } catch (err) {
      this.logger.error(`Admin bootstrap failed: ${String(err)}`);
    }
  }
}
