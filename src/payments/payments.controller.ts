import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Headers,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common/interfaces/http/raw-body-request.interface';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { StripeVerifiedEvent } from './payments.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/strategies/jwt-access.strategy';
import { BookingsService } from '../bookings/bookings.service';
import { SkipAllThrottlers } from '../common/decorators/throttle.decorator';
import { isSameId } from '../common/utils/mongo-id.utils';
import { ConfirmPaymentDto } from './dto/confirm-payment.dto';
import { PaymentsService } from './payments.service';
import { PayoutsService } from '../escrow/payouts.service';

@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly bookingsService: BookingsService,
    private readonly config: ConfigService,
    private readonly payoutsService: PayoutsService,
  ) {}

  @SkipAllThrottlers()
  @Post('intent/:bookingId')
  @UseGuards(JwtAuthGuard)
  async createIntent(
    @Param('bookingId') bookingId: string,
    @CurrentUser() user: RequestUser,
  ) {
    const booking = await this.bookingsService.findOneForParty(
      bookingId,
      user.userId,
    );
    if (booking.status !== 'confirmed') {
      throw new BadRequestException('Booking must be confirmed before payment');
    }
    if (!isSameId(booking.requesterId, user.userId)) {
      throw new ForbiddenException('Only the requester can initiate payment');
    }
    const fee = booking.agreedFee ?? booking.counterFee ?? booking.offeredFee;
    const currency =
      booking.currency ??
      this.config.get<string>('STRIPE_CURRENCY', 'usd') ??
      'usd';
    return this.paymentsService.createPaymentIntent({
      amount: fee,
      currency,
      bookingId: booking._id.toString(),
      bookingRef: booking.bookingRef,
      requesterId: user.userId,
    });
  }

  /**
   * Client-side confirmation after Stripe.js succeeds (dev fallback when
   * webhooks are not forwarded, e.g. missing `stripe listen`).
   */
  @SkipAllThrottlers()
  @Post('confirm')
  @UseGuards(JwtAuthGuard)
  async confirmPayment(
    @CurrentUser() user: RequestUser,
    @Body() dto: ConfirmPaymentDto,
  ) {
    const { bookingId, capture } =
      await this.paymentsService.getSucceededCapture(dto.paymentIntentId);
    const booking = await this.bookingsService.findOneForParty(
      bookingId,
      user.userId,
    );
    if (!isSameId(booking.requesterId, user.userId)) {
      throw new ForbiddenException('Only the requester can confirm payment');
    }
    await this.bookingsService.markAsPaidFromWebhook(bookingId, capture);
    return this.bookingsService.findOneForParty(bookingId, user.userId);
  }

  @SkipAllThrottlers()
  @Post('webhook')
  async handleWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
  ) {
    if (!signature) {
      throw new BadRequestException('Missing stripe-signature header');
    }
    const raw = req.rawBody;
    if (!raw) {
      throw new BadRequestException('Missing raw body');
    }
    let event: StripeVerifiedEvent;
    try {
      event = this.paymentsService.constructWebhookEvent(raw, signature);
    } catch {
      throw new BadRequestException('Invalid webhook signature');
    }

    const obj = event.data.object;
    switch (event.type) {
      case 'payment_intent.succeeded': {
        const { bookingId, capture } =
          await this.paymentsService.getSucceededCapture(obj.id);
        await this.bookingsService.markAsPaidFromWebhook(bookingId, capture);
        break;
      }
      case 'payment_intent.payment_failed': {
        const err = obj.last_payment_error as
          | { message?: string }
          | null
          | undefined;
        if (obj.metadata?.bookingId) {
          await this.bookingsService.notifyPaymentFailed(
            obj.metadata.bookingId,
            err?.message,
          );
        }
        break;
      }
      case 'account.updated': {
        // Connected (traveler) account finished onboarding or changed status.
        await this.payoutsService.handleStripeAccountUpdated(obj.id);
        break;
      }
      case 'charge.dispute.created': {
        const pi = obj.payment_intent;
        if (typeof pi === 'string')
          await this.bookingsService.handleChargeback(pi);
        break;
      }
      default:
        break;
    }
    return { received: true };
  }
}
