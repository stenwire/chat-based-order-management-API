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
import { ApiTags, ApiResponse, ApiBody, ApiOperation } from '@nestjs/swagger';
import {
  ApiAccessToken,
  ApiError,
  ApiValidationError,
} from '../docs/api-responses';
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
      'Creates a `USER` account and signs it in. Admin accounts cannot be created here; asking for `role: ADMIN` returns 400.',
  })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'Account created; tokens for it',
    type: TokenDto,
  })
  @ApiValidationError('Invalid fields, or `role` is not `USER`')
  @ApiError(HttpStatus.CONFLICT, 'Email already exists')
  async signUp(@Body() dto: SignUpDto) {
    return this.authService.signUp(dto);
  }

  @Public()
  @Post('signin')
  @ApiOperation({
    summary: 'Sign in',
    description:
      'Returns a new token pair. Any refresh token issued earlier to this user stops working.',
  })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'Signed in',
    type: TokenDto,
  })
  @ApiValidationError()
  @ApiError(HttpStatus.UNAUTHORIZED, 'Wrong email or password')
  async signIn(@Body() dto: SignInDto) {
    return this.authService.signIn(dto);
  }

  @Post('refresh')
  @ApiOperation({
    summary: 'Exchange a refresh token for new tokens',
    description:
      'Needs only the refresh token in the body, so it works after the access token has expired. The refresh token sent is replaced and stops working.',
  })
  @UseGuards(JwtRefreshAuthGuard)
  @ApiBody({ type: RefreshTokenDto })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'A new token pair',
    type: TokenDto,
  })
  @ApiError(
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
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Logged out; the response has no body',
  })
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
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The user the access token belongs to',
    type: CurrentUserDto,
  })
  async getCurrentUser(@GetCurrentUser('id') userId: string) {
    return this.authService.getCurrentUser(userId);
  }
}
