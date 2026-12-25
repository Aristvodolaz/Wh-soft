import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { PickLineDto } from './order-command.dto';
import { ShipOrderDto } from './ship-order.dto';

// Same configuration as the global pipe in bootstrap.ts. Command bodies are checked by this pipe.
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
  transformOptions: { enableImplicitConversion: true },
});

const check = (metatype: new () => object, body: unknown) =>
  pipe.transform(body, { type: 'body', metatype, data: '' });

describe('order command bodies (global ValidationPipe)', () => {
  it('ship: quantity must be an integer of at least 1, and zero is a 400', async () => {
    await expect(check(ShipOrderDto, { commandId: 'c1', quantity: 0 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(check(ShipOrderDto, { commandId: 'c1', quantity: -3 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(check(ShipOrderDto, { commandId: 'c1', quantity: 1.5 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(check(ShipOrderDto, { commandId: 'c1', quantity: 'abc' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(check(ShipOrderDto, { commandId: 'c1', quantity: 40 })).resolves.toMatchObject({
      quantity: 40,
    });
    await expect(check(ShipOrderDto, { commandId: 'c1' })).resolves.toMatchObject({
      commandId: 'c1',
    });
  });

  it('ship: commandId must be a string', async () => {
    await expect(check(ShipOrderDto, { commandId: 123 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(check(ShipOrderDto, { commandId: { id: 'x' } })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(check(ShipOrderDto, { commandId: 'abc-1' })).resolves.toMatchObject({
      commandId: 'abc-1',
    });
  });

  it('ship: unknown fields are a 400', async () => {
    await expect(check(ShipOrderDto, { commandId: 'c1', deducted: 999 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('pick: quantity must be a positive integer and commandId a non-empty string', async () => {
    const base = { commandId: 'p1', barcode: 'SKU-1' };
    await expect(check(PickLineDto, { ...base, quantity: 0 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(check(PickLineDto, { ...base, quantity: 2.5 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(check(PickLineDto, { ...base, commandId: 7, quantity: 1 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      check(PickLineDto, { ...base, commandId: '', quantity: 1 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(check(PickLineDto, { ...base, quantity: 1 })).resolves.toMatchObject({
      quantity: 1,
    });
  });
});
