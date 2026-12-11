import {
  Controller,
  Post,
  Body,
  UseGuards,
  Get,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import {
  CurrentUserDto,
  RefreshTokenDto,
  SignInDto,
  SignUpDto,
  TokenDto,
} from './dto/auth.dto';
import {
  GetCurrentUser,
  GetRefreshToken,
} from './decorators/get-current-user.decorator';
import { Public } from './decorators/public.decorator';
import { SuccessResponse } from '../common/http/response-envelope';
import { ApiTags, ApiBody, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { ApiAccessToken, ApiLegacyError } from '../docs/api-responses';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { JwtRefreshAuthGuard } from './guards/jwt-refresh.guard';

@ApiTags('auth')
@Controller(`auth`)
export class AuthController {
  constructor(private authService: AuthService) {}

  @Public()
  @Post('signup')
  @ApiOperation({
    summary: 'Sign up as a customer',
    description:
      'Creates a `USER` account and signs it in. Admin accounts cannot be created here; asking for `role: ADMIN` returns 400.\n\n' +
      'Like sign-in and refresh, sign-up keeps its original response format for existing clients: the tokens are returned directly, not wrapped in `{ status, message, data }`, and errors use `{ statusCode, message, error }`.',
  })
  @ApiResponse({
    status: HttpStatus.CREATED,
    type: TokenDto,
    description: 'Account created; tokens for it, not wrapped',
  })
  @ApiLegacyError(
    HttpStatus.BAD_REQUEST,
    'Invalid fields, or `role` is not `USER`',
  )
  @ApiLegacyError(HttpStatus.CONFLICT, 'Email already exists')
  async signUp(@Body() dto: SignUpDto) {
    return this.authService.signUp(dto);
  }

  @Public()
  @Post('signin')
  @ApiOperation({
    summary: 'Sign in',
    description:
      'Returns a new token pair. Any refresh token issued earlier to this user stops working.\n\n' +
      'Like sign-up and refresh, sign-in keeps its original response format for existing clients: the tokens are returned directly, not wrapped in `{ status, message, data }`, and errors use `{ statusCode, message, error }`.',
  })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'Signed in; the tokens, not wrapped',
    type: TokenDto,
  })
  @ApiLegacyError(HttpStatus.BAD_REQUEST, 'Invalid fields')
  @ApiLegacyError(HttpStatus.UNAUTHORIZED, 'Wrong email or password')
  async signIn(@Body() dto: SignInDto) {
    return this.authService.signIn(dto);
  }

  @Post('refresh')
  @ApiOperation({
    summary: 'Exchange a refresh token for new tokens',
    description:
      'Needs only the refresh token in the body, so it works after the access token has expired. The refresh token sent is replaced and stops working.\n\n' +
      'Like sign-up and sign-in, refresh keeps its original response format for existing clients: the tokens are returned directly, not wrapped in `{ status, message, data }`, and errors use `{ statusCode, message, error }`.',
  })
  @UseGuards(JwtRefreshAuthGuard)
  @ApiBody({ type: RefreshTokenDto })
  @ApiResponse({
    status: HttpStatus.CREATED,
    type: TokenDto,
    description: 'A new token pair, not wrapped',
  })
  @ApiLegacyError(
    HttpStatus.UNAUTHORIZED,
    'Refresh token missing, invalid, expired, replaced or revoked by logout',
  )
  async refreshTokens(
    @GetCurrentUser('id') userId: string,
    @GetRefreshToken() refreshToken: string,
  ) {
    return this.authService.refreshTokens(userId, refreshToken);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Log out',
    description:
      "Revokes the user's refresh token. The access token keeps working until it expires, and so does an open chat socket.",
  })
  @UseGuards(JwtAuthGuard)
  @ApiAccessToken()
  @SuccessResponse('Logged out', { description: 'Logged out; `data` is null' })
  async logout(@GetCurrentUser('id') userId: string) {
    return this.authService.logout(userId);
  }

  @Get('me')
  @ApiOperation({
    summary: 'Get the signed-in user',
    description:
      "The account the access token belongs to. Useful to check a token and read the user's role.",
  })
  @UseGuards(JwtAuthGuard)
  @ApiAccessToken()
  @SuccessResponse('Current user retrieved', {
    type: CurrentUserDto,
    description: 'The user the access token belongs to',
  })
  async getCurrentUser(@GetCurrentUser('id') userId: string) {
    return this.authService.getCurrentUser(userId);
  }
}
