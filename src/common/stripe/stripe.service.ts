import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

export type StripeClient = InstanceType<typeof Stripe>;

/** Single lazily-created Stripe client shared by payments, escrow and payouts. */
@Injectable()
export class StripeService {
  private client: StripeClient | null = null;

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return !!this.config.get<string>('STRIPE_SECRET_KEY')?.trim();
  }

  get stripe(): StripeClient {
    const secret = this.config.get<string>('STRIPE_SECRET_KEY')?.trim();
    if (!secret) {
      throw new BadRequestException('Stripe is not configured');
    }
    if (!this.client) {
      this.client = new Stripe(secret, { typescript: true });
    }
    return this.client;
  }

  /** Countries whose travelers are paid through Stripe Connect Express. */
  connectCountries(): string[] {
    return (this.config.get<string>('STRIPE_CONNECT_COUNTRIES') ?? 'CA,US,GB')
      .split(',')
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
  }
}

/** Major units (e.g. 12.5 CAD) → minor units (1250). */
export function toMinor(amount: number): number {
  return Math.round(amount * 100);
}

/** Minor units → major units. */
export function fromMinor(cents: number): number {
  return Math.round(cents) / 100;
}
