import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import { AdminService } from './admin.service';
import type { ResolveDisputeDto } from './dto/resolve-dispute.dto';

describe('AdminService', () => {
  const adminOid = new Types.ObjectId().toString();

  let service: AdminService;
  let userModel: {
    countDocuments: jest.Mock;
    aggregate: jest.Mock;
    find: jest.Mock;
  };
  let bookingModel: {
    countDocuments: jest.Mock;
    aggregate: jest.Mock;
    find: jest.Mock;
    findById: jest.Mock;
  };
  let tripModel: { countDocuments: jest.Mock };
  let requestModel: {
    countDocuments: jest.Mock;
    aggregate: jest.Mock;
    findById: jest.Mock;
  };
  let usersService: {
    findById: jest.Mock;
    getStats: jest.Mock;
    updateRefreshTokenHash: jest.Mock;
  };
  let redisService: { deleteAllRefreshTokens: jest.Mock };
  let notificationsService: {
    createNotification: jest.Mock;
  };
  let escrowService: { refund: jest.Mock; release: jest.Mock };
  let gateway: { getConnectedUserCount: jest.Mock; emitBookingUpdate: jest.Mock };

  beforeEach(() => {
    userModel = {
      countDocuments: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      }),
      aggregate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      }),
      find: jest.fn(),
    };
    bookingModel = {
      countDocuments: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      }),
      aggregate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      }),
      find: jest.fn(),
      findById: jest.fn(),
    };
    tripModel = {
      countDocuments: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      }),
    };
    requestModel = {
      collection: { name: 'requests' },
      countDocuments: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      }),
      aggregate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      }),
      findById: jest.fn(),
    };
    usersService = {
      findById: jest.fn(),
      getStats: jest.fn(),
      updateRefreshTokenHash: jest.fn(),
    };
    notificationsService = {
      createNotification: jest.fn().mockResolvedValue({}),
    };
    escrowService = {
      refund: jest.fn().mockResolvedValue({ refundedCents: 4000, payout: null }),
      release: jest.fn().mockResolvedValue(null),
    };
    requestModel['findByIdAndUpdate'] = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(null),
    });
    redisService = {
      deleteAllRefreshTokens: jest.fn().mockResolvedValue(undefined),
    };
    gateway = {
      getConnectedUserCount: jest.fn().mockReturnValue(0),
      emitBookingUpdate: jest.fn(),
    };

    service = new AdminService(
      userModel as never,
      bookingModel as never,
      tripModel as never,
      requestModel as never,
      usersService as never,
      notificationsService as never,
      redisService as never,
      escrowService as never,
      {} as never,
      gateway as never,
    );
  });

  it('getPlatformStats returns correct shape with all keys', async () => {
    const stats = await service.getPlatformStats();

    expect(stats).toEqual({
      users: {
        total: 0,
        newToday: 0,
        newThisWeek: 0,
        travelers: 0,
        requesters: 0,
        verified: 0,
      },
      trips: {
        total: 0,
        active: 0,
        completed: 0,
        cancelled: 0,
      },
      requests: {
        total: 0,
        pending: 0,
        standard: 0,
        support: 0,
        completed: 0,
      },
      bookings: {
        total: 0,
        active: 0,
        completed: 0,
        disputed: 0,
        cancelled: 0,
      },
      revenue: {
        totalCommission: 0,
        thisMonth: 0,
        thisWeek: 0,
      },
      impact: {
        supportRequestsTotal: 0,
        supportRequestsFulfilled: 0,
        volunteerDeliveries: 0,
        elderlyAssisted: 0,
        communityChampions: 0,
      },
      realtime: {
        connectedUsers: 0,
      },
    });
  });

  it('suspendUser sets accountStatus suspended', async () => {
    const save = jest.fn().mockResolvedValue(undefined);
    const oid = new Types.ObjectId();
    const target = {
      _id: oid,
      role: 'user',
      accountStatus: 'active',
      save,
    };
    usersService.findById.mockResolvedValue(target);

    await service.suspendUser(adminOid, oid.toString(), 'spam');

    expect(save).toHaveBeenCalled();
    expect(target.accountStatus).toBe('suspended');
    expect(target.suspensionReason).toBe('spam');
    expect(target.suspendedAt).toBeInstanceOf(Date);
  });

  it('suspendUser throws when target is admin', async () => {
    usersService.findById.mockResolvedValue({
      role: 'admin',
      accountStatus: 'active',
    });

    await expect(
      service.suspendUser('a', new Types.ObjectId().toString(), 'x'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('banUser revokes all Redis refresh sessions', async () => {
    const save = jest.fn().mockResolvedValue(undefined);
    const uid = new Types.ObjectId().toString();
    usersService.findById.mockResolvedValue({
      _id: uid,
      role: 'user',
      accountStatus: 'active',
      save,
    });

    await service.banUser(adminOid, uid, 'fraud');

    expect(redisService.deleteAllRefreshTokens).toHaveBeenCalledWith(uid);
  });

  function disputedBooking(extra: Record<string, unknown> = {}) {
    const doc: Record<string, unknown> = {
      _id: new Types.ObjectId(),
      status: 'disputed',
      escrowStatus: 'frozen',
      agreedFee: 40,
      paymentIntentId: 'pi_test_1',
      requesterId: new Types.ObjectId(),
      travelerId: new Types.ObjectId(),
      requestId: new Types.ObjectId(),
      ...extra,
    };
    doc.save = jest.fn().mockResolvedValue(undefined);
    doc.toObject = () => ({ ...doc });
    bookingModel.findById.mockReturnValue({ exec: jest.fn().mockResolvedValue(doc) });
    return doc;
  }

  it('resolveDispute refund_requester refunds through escrow, cancels and notifies both parties', async () => {
    const booking = disputedBooking();
    const dto: ResolveDisputeDto = { resolution: 'refund_requester', notes: 'Full refund' };
    // escrow marks it refunded
    escrowService.refund.mockImplementation(async () => {
      booking.escrowStatus = 'refunded';
      return { refundedCents: 4000, payout: null };
    });

    await service.resolveDispute(adminOid, String(booking._id), dto);

    expect(escrowService.refund).toHaveBeenCalledWith(booking._id, expect.objectContaining({ amountCents: undefined }));
    expect(booking.status).toBe('cancelled');
    expect(booking.disputeResolution).toBe('Full refund');
    expect(booking.save).toHaveBeenCalled();
    expect(notificationsService.createNotification).toHaveBeenCalledTimes(2);
  });

  it('resolveDispute partial_refund sends cents and completes the booking', async () => {
    const booking = disputedBooking();
    escrowService.refund.mockImplementation(async () => {
      booking.escrowStatus = 'partially_refunded';
      return { refundedCents: 1050, payout: null };
    });
    await service.resolveDispute(adminOid, String(booking._id), {
      resolution: 'partial_refund',
      refundAmount: 10.5,
      notes: 'half',
    });
    expect(escrowService.refund).toHaveBeenCalledWith(booking._id, expect.objectContaining({ amountCents: 1050 }));
    expect(booking.status).toBe('completed');
  });

  it('resolveDispute release_traveler releases escrow and completes', async () => {
    const booking = disputedBooking();
    await service.resolveDispute(adminOid, String(booking._id), {
      resolution: 'release_traveler',
      notes: 'ok',
    });
    expect(escrowService.release).toHaveBeenCalled();
    expect(booking.status).toBe('completed');
  });

  it('resolveDispute keeps the dispute open when the refund fails', async () => {
    const booking = disputedBooking();
    escrowService.refund.mockRejectedValue(new Error('card_declined'));
    await expect(
      service.resolveDispute(adminOid, String(booking._id), { resolution: 'refund_requester', notes: 'x' }),
    ).rejects.toThrow('Escrow refund failed');
    expect(booking.status).toBe('disputed');
    expect(booking.save).not.toHaveBeenCalled();
  });

  it('approveSupport sets adminApprovalStatus and notifies', async () => {
    const rid = new Types.ObjectId();
    const save = jest.fn().mockResolvedValue(undefined);
    const doc = {
      type: 'support',
      requesterId: rid,
      save,
    };
    requestModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue(doc),
    });

    await service.approveSupportRequest(adminOid, 'req-id', 'OK');

    expect(doc.adminApprovalStatus).toBe('approved');
    expect(notificationsService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'support_request_approved',
        metadata: { requestId: 'req-id' },
      }),
    );
  });

  it('rejectSupport sets status cancelled', async () => {
    const save = jest.fn().mockResolvedValue(undefined);
    const doc = {
      type: 'support',
      status: 'pending',
      save,
    };
    requestModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue(doc),
    });

    await service.rejectSupportRequest(adminOid, 'req-id', 'bad');

    expect(doc.adminApprovalStatus).toBe('rejected');
    expect(doc.status).toBe('cancelled');
  });
});
