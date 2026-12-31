import { ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  getMetadataStorage,
  IsInt,
  IsNotEmpty,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ruValidation } from './ru-validation';

const SRC = join(__dirname, '../..');

function dtoFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return dtoFiles(path);
    if (!path.endsWith('.ts') || path.endsWith('spec.ts')) return [];
    return readFileSync(path, 'utf8').includes("from 'class-validator'") ? [path] : [];
  });
}

/** The text class-validator would answer with when this rule of a DTO is broken. */
function textOf(rule: any): string {
  const args = { property: rule.propertyName, constraints: rule.constraints, value: 'x' };
  const [custom] = getMetadataStorage().getTargetValidatorConstraints(rule.constraintCls);
  const own = rule.message ?? custom?.instance?.defaultMessage;
  const text: string = typeof own === 'function' ? own.call(custom?.instance, args) : own;
  return text
    .replace(/\$constraint(\d)/g, (_, n) => String(rule.constraints[n - 1]))
    .replace(/\$property/g, rule.propertyName);
}

describe('ruValidation', () => {
  it('has a Russian text for every rule of every DTO', () => {
    dtoFiles(join(SRC, 'modules')).forEach((path) => require(path));
    const rules = [...(getMetadataStorage() as any).validationMetadatas.values()]
      .flat()
      .filter((rule: any) => rule.type === 'customValidation');
    expect(rules.length).toBeGreaterThan(200);
    const texts: string[] = [...new Set(rules.map(textOf))];
    expect(texts.filter((text) => !/[а-яё]/i.test(ruValidation(text)))).toEqual([]);
  });

  it('names the field and the line of a real refusal', async () => {
    class Line {
      @IsInt() @Min(1) quantity: number;
      @IsString() @IsNotEmpty() sku: string;
    }
    class Body {
      @ValidateNested({ each: true }) @Type(() => Line) items: Line[];
    }
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true });
    const refusal = await pipe
      .transform({ items: [{ quantity: 0, sku: '', x: 1 }] }, { type: 'body', metatype: Body })
      .catch((error) => error.getResponse().message);
    expect(refusal.map(ruValidation).sort()).toEqual([
      'Лишнее поле: items.0.x',
      'Строка 1, Артикул: заполните поле',
      'Строка 1, Количество: не меньше 1',
    ]);
  });

  it('keeps the name of a field without a label and an unknown text', () => {
    expect(ruValidation('planId must be a UUID')).toBe('planId: выберите значение из списка');
    expect(ruValidation('each value in modules must be a string')).toBe('Модули: нужен текст');
    expect(ruValidation('something else')).toBe('something else');
  });
});
