import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BookingsService } from './bookings.service';

const DEFAULT_INTERVAL_MS = 5 * 60_000;

/**
 * Periodically completes delivered bookings whose review window has passed, which
 * releases their escrow to the traveler. Set ESCROW_SWEEP_INTERVAL_MS=0 to disable
 * (e.g. when a separate worker runs it). Overlapping runs are skipped.
 */
@Injectable()
export class EscrowReleaseScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EscrowReleaseScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly bookings: BookingsService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    const raw = this.config.get<string>('ESCROW_SWEEP_INTERVAL_MS');
    const interval =
      raw === undefined || raw === '' ? DEFAULT_INTERVAL_MS : Number(raw);
    if (!Number.isFinite(interval) || interval <= 0) {
      this.logger.log('Escrow auto-release sweep disabled');
      return;
    }
    this.timer = setInterval(() => void this.sweep(), interval);
    this.timer.unref();
    this.logger.log(
      `Escrow auto-release sweep every ${Math.round(interval / 1000)}s`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const n = await this.bookings.autoCompleteDue();
      if (n > 0) this.logger.log(`Auto-released escrow for ${n} booking(s)`);
      return n;
    } catch (err) {
      this.logger.error(`Escrow sweep failed: ${String(err)}`);
      return 0;
    } finally {
      this.running = false;
    }
  }
}
