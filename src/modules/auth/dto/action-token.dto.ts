import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  Matches,
} from 'class-validator';

export class VerifyEmailDto {
  @ApiProperty({
    description: 'Single-use token from the verification email',
    minLength: 64,
    maxLength: 64,
  })
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  token!: string;
}
