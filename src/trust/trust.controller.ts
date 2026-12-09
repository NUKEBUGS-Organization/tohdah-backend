import { Controller, Get, Param, Patch, Body, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminGuard } from '../auth/guards/admin.guard';
import { SkipAllThrottlers } from '../common/decorators/throttle.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/strategies/jwt-access.strategy';
import { TrustService } from './trust.service';
import { VerifyFieldDto } from './dto/verify-field.dto';

@Controller('trust')
@UseGuards(JwtAuthGuard)
export class TrustController {
  constructor(private readonly trustService: TrustService) {}

  @SkipAllThrottlers()
  @Get('me')
  getMine(@CurrentUser() user: RequestUser) {
    return this.trustService.getTrustResult(user.userId);
  }

  @SkipAllThrottlers()
  @Get('user/:userId')
  getUser(@Param('userId') userId: string) {
    return this.trustService.getTrustResult(userId);
  }

  @SkipAllThrottlers()
  @Get('badges/:userId')
  badges(@Param('userId') userId: string) {
    return this.trustService.getBadges(userId);
  }

  /**
   * Admin-only manual verification (after reviewing the user's documents).
   * Users can no longer mark themselves verified; replace with KYC / OTP webhooks later.
   */
  @Patch('verify/:userId')
  @UseGuards(AdminGuard)
  verifyByAdmin(@Param('userId') userId: string, @Body() dto: VerifyFieldDto) {
    return this.trustService.verifyFieldStub(userId, dto.field);
  }
}
