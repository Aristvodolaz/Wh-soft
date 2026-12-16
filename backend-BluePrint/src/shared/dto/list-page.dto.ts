import { ApiProperty } from '@nestjs/swagger';

/** Shared list envelope. Item fields are the resource DTO for that route. */
export class ListPageDto {
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  items: unknown[];

  @ApiProperty({ nullable: true, type: String })
  nextCursor: string | null;
}
