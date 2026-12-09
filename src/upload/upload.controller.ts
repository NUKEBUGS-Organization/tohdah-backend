import '../env-loader';
import {
  BadRequestException,
  Controller,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Param,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage, memoryStorage } from 'multer';
import * as path from 'path';
import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import type { Request } from 'express';
import { UploadThrottle } from '../common/decorators/throttle.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/strategies/jwt-access.strategy';
import {
  UploadService,
  resolveMaxUploadBytesFromEnv,
  resolveUploadRootFromEnv,
  resolveUseCloudStorageFromEnv,
  type UploadSubdir,
} from './upload.service';
import { UsersService } from '../users/users.service';
import { BookingsService } from '../bookings/bookings.service';

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

/** Route param used in a filename: must be a Mongo ObjectId (blocks `../` path traversal). */
function safeBookingId(req: Request): string {
  const bid = (req.params as { bookingId?: string }).bookingId ?? '';
  if (!OBJECT_ID_RE.test(bid)) {
    throw new BadRequestException('Invalid booking id');
  }
  return bid;
}

/** Remove a rejected upload from local disk (no-op for memory/cloud storage). */
async function discard(file?: Express.Multer.File): Promise<void> {
  if (file?.path) await fs.unlink(file.path).catch(() => {});
}

function imageDiskStorage(
  subdir: UploadSubdir,
  filename: (req: Request, file: Express.Multer.File) => string,
) {
  return diskStorage({
    destination: (_req, _file, cb) => {
      const dir = path.join(resolveUploadRootFromEnv(), subdir);
      try {
        fsSync.mkdirSync(dir, { recursive: true });
        cb(null, dir);
      } catch (err) {
        cb(err as Error, dir);
      }
    },
    filename: (req, file, cb) => {
      try {
        cb(null, filename(req, file));
      } catch (err) {
        cb(err as Error, '');
      }
    },
  });
}

function multerImageOptions(
  subdir: UploadSubdir,
  filename: (req: Request, file: Express.Multer.File) => string,
) {
  const useCloud = resolveUseCloudStorageFromEnv();
  return {
    limits: { fileSize: resolveMaxUploadBytesFromEnv() },
    storage: useCloud ? memoryStorage() : imageDiskStorage(subdir, filename),
  };
}

@Controller('upload')
@UseGuards(JwtAuthGuard)
export class UploadController {
  constructor(
    private readonly uploadService: UploadService,
    private readonly usersService: UsersService,
    private readonly bookingsService: BookingsService,
  ) {}

  @Post('avatar')
  @UploadThrottle()
  @UseInterceptors(
    FileInterceptor(
      'file',
      multerImageOptions('avatars', (req, file) => {
        const u = (req as Request & { user?: RequestUser }).user;
        const ext =
          file.mimetype === 'image/png'
            ? 'png'
            : file.mimetype === 'image/webp'
              ? 'webp'
              : 'jpg';
        return `${u?.userId}-${Date.now()}.${ext}`;
      }),
    ),
  )
  async uploadAvatar(
    @CurrentUser() user: RequestUser,
    @UploadedFile() file: Express.Multer.File,
  ) {
    try {
      this.uploadService.validateFile(file);
    } catch (err) {
      if (file?.path) await fs.unlink(file.path).catch(() => {});
      throw err;
    }
    const url = await this.uploadService.uploadToCloud(file, 'avatars', user.userId);

    const existing = await this.usersService.findById(user.userId);
    const prev = existing?.profilePhoto;
    // Only delete the previous photo when it is an avatar this same user uploaded
    // (file names start with their userId). profilePhoto can be any URL, so without
    // this check a user could point it at someone else's file and get it deleted.
    const ownAvatar = `/avatars/${user.userId}-`;
    if (
      prev &&
      prev.includes(ownAvatar) &&
      (prev.startsWith(this.uploadService.getBaseUrl()) ||
        prev.includes('cloudinary.com'))
    ) {
      await this.uploadService.deleteFile(prev);
    }

    await this.usersService.updateProfile(user.userId, { profilePhoto: url });
    return { url };
  }

  @Post('delivery/:bookingId')
  @UploadThrottle()
  @UseInterceptors(
    FileInterceptor(
      'file',
      multerImageOptions('delivery', (req, file) => {
        const bid = safeBookingId(req);
        const ext =
          file.mimetype === 'image/png'
            ? 'png'
            : file.mimetype === 'image/webp'
              ? 'webp'
              : 'jpg';
        return `${bid}-${Date.now()}.${ext}`;
      }),
    ),
  )
  async uploadDelivery(
    @CurrentUser() user: RequestUser,
    @Param('bookingId') bookingId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    try {
      await this.bookingsService.findOneForParty(bookingId, user.userId);
      this.uploadService.validateFile(file);
    } catch (err) {
      await discard(file);
      throw err;
    }
    const url = await this.uploadService.uploadToCloud(file, 'delivery');
    return { url };
  }

  @Post('item')
  @UploadThrottle()
  @UseInterceptors(
    FileInterceptor(
      'file',
      multerImageOptions('items', (req, file) => {
        const u = (req as Request & { user?: RequestUser }).user;
        const ext =
          file.mimetype === 'image/png'
            ? 'png'
            : file.mimetype === 'image/webp'
              ? 'webp'
              : 'jpg';
        return `${u?.userId}-item-${Date.now()}.${ext}`;
      }),
    ),
  )
  async uploadItem(
    @CurrentUser() _user: RequestUser,
    @UploadedFile() file: Express.Multer.File,
  ) {
    try {
      this.uploadService.validateFile(file);
    } catch (err) {
      if (file?.path) await fs.unlink(file.path).catch(() => {});
      throw err;
    }
    const url = await this.uploadService.uploadToCloud(file, 'items');
    return { url };
  }

  @Post('chat/:bookingId')
  @UploadThrottle()
  @UseInterceptors(
    FileInterceptor(
      'file',
      multerImageOptions('chat', (req, file) => {
        const bid = safeBookingId(req);
        const ext =
          file.mimetype === 'image/png'
            ? 'png'
            : file.mimetype === 'image/webp'
              ? 'webp'
              : 'jpg';
        return `${bid}-chat-${Date.now()}.${ext}`;
      }),
    ),
  )
  async uploadChat(
    @CurrentUser() user: RequestUser,
    @Param('bookingId') bookingId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    try {
      await this.bookingsService.findOneForParty(bookingId, user.userId);
      this.uploadService.validateFile(file);
    } catch (err) {
      await discard(file);
      throw err;
    }
    const url = await this.uploadService.uploadToCloud(file, 'chat');
    return { url };
  }
}
