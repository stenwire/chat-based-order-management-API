import { IsNotEmpty, IsString } from 'class-validator';

export class ReauthenticateDto {
  @IsString()
  @IsNotEmpty({ message: 'token cannot be empty' })
  token: string;
}
