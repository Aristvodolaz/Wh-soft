import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

export class TwoFactorSetupDto {
  @ApiProperty({ description: 'Current password of the caller' })
  @IsString()
  @Length(6, 1024)
  password: string;
}

export class TwoFactorCodeDto {
  @ApiProperty({ example: '123456', description: 'Six digits, or a recovery code to turn it off' })
  @IsString()
  @Length(6, 32)
  code: string;
}
