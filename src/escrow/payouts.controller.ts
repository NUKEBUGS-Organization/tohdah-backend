import { Body, Controller, Get, Patch, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { RequestUser } from '../auth/strategies/jwt-access.strategy';
import { UpdatePayoutSettingsDto } from './dto/payout.dto';
import { PayoutsService } from './payouts.service';

/** Traveler payout setup and history. */
@Controller('payouts')
@UseGuards(JwtAuthGuard)
export class PayoutsController {
  constructor(private readonly payouts: PayoutsService) {}

  @Get('settings')
  getSettings(@CurrentUser() user: RequestUser) {
    return this.payouts.getSettings(user.userId);
  }

  @Patch('settings')
  updateSettings(
    @CurrentUser() user: RequestUser,
    @Body() dto: UpdatePayoutSettingsDto,
  ) {
    return this.payouts.updateSettings(user.userId, dto);
  }

  @Post('stripe/onboard')
  onboard(@CurrentUser() user: RequestUser) {
    return this.payouts.createStripeOnboardingLink(user.userId);
  }

  @Post('stripe/dashboard')
  dashboard(@CurrentUser() user: RequestUser) {
    return this.payouts.createStripeDashboardLink(user.userId);
  }

  @Get('my')
  mine(@CurrentUser() user: RequestUser) {
    return this.payouts.listMine(user.userId);
  }
}
