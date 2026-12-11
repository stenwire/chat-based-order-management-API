import { UserRole } from '@prisma/client';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsString,
  IsEmail,
  IsIn,
  IsOptional,
  MinLength,
} from 'class-validator';

export const MIN_PASSWORD_LENGTH = 8;

const EXAMPLE_JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIzZjJiMWM5ZSJ9.c2lnbmF0dXJl';

export class SignUpDto {
  @ApiProperty({ example: 'ada@example.com' })
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiProperty({ minLength: MIN_PASSWORD_LENGTH, example: 'password123' })
  @IsString()
  @MinLength(MIN_PASSWORD_LENGTH)
  @IsNotEmpty()
  password: string;

  @ApiProperty({ example: 'Ada Lovelace' })
  @IsString()
  @IsNotEmpty()
  name: string;

  // Accepted for older clients; admins are created with `make create-admin`.
  @ApiPropertyOptional({
    enum: [UserRole.USER],
    default: UserRole.USER,
    description:
      'Optional and may only be `USER`. Admins are created on the server with `make create-admin`.',
  })
  @IsOptional()
  @IsIn([UserRole.USER], {
    message:
      'Only USER accounts can sign up; admins are created on the server with make create-admin',
  })
  role?: UserRole;
}

export class SignInDto {
  @ApiProperty({ example: 'ada@example.com' })
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiProperty({ example: 'password123' })
  @IsString()
  @IsNotEmpty()
  password: string;
}

export class RefreshTokenDto {
  @ApiProperty({
    description: 'The latest refresh token from sign-up, sign-in or refresh',
    example: EXAMPLE_JWT,
  })
  refreshToken: string;
}

export class TokenDto {
  @ApiProperty({
    description:
      'Send as `Authorization: Bearer <token>`, and as `auth.token` on the chat socket. Expires after 15 minutes.',
    example: EXAMPLE_JWT,
  })
  accessToken: string;

  @ApiProperty({
    description:
      'Exchange at `POST /auth/refresh`. Expires after 7 days; each refresh replaces it.',
    example: EXAMPLE_JWT,
  })
  refreshToken: string;
}

export class UserSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Ada Lovelace' })
  name: string;

  @ApiProperty({ example: 'ada@example.com' })
  email: string;
}

export class CurrentUserDto extends UserSummaryDto {
  @ApiProperty({ enum: UserRole })
  role: UserRole;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}
