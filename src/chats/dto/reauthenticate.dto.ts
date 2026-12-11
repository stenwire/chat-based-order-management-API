import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class ReauthenticateDto {
  @ApiProperty({
    description: 'A fresh access token for the same user',
  })
  @IsString()
  @IsNotEmpty({ message: 'token cannot be empty' })
  token: string;
}
