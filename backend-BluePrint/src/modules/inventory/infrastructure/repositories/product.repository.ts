import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, Repository } from 'typeorm';
import { barcodeForms } from '../../application/services/barcode';
import { ListQuery } from '../../application/services/movement-page';
import { Product } from '../../domain/entities/product.entity';
import { limitToListPage } from './list-page.sql';

@Injectable()
export class ProductRepository {
  constructor(
    @InjectRepository(Product)
    private readonly repo: Repository<Product>,
  ) {}

  async findActivePage(tenantId: string, query: ListQuery): Promise<Product[]> {
    const qb = this.repo
      .createQueryBuilder('p')
      .where('p.tenant_id = :tenantId AND p.is_active', { tenantId });
    return limitToListPage(qb, query, ['p.sku', 'p.name', 'p.barcode']).getMany();
  }

  /** The active product with exactly this barcode (in any of its forms) or SKU. */
  async findExact(code: string, tenantId: string): Promise<Product | null> {
    const found =
      (await this.findByBarcode(code, tenantId)) ?? (await this.findBySku(code, tenantId));
    return found?.isActive ? found : null;
  }

  async findById(id: string, tenantId: string): Promise<Product | null> {
    return this.repo.findOne({ where: { id, tenantId } });
  }

  async findBySku(sku: string, tenantId: string): Promise<Product | null> {
    const code = sku.toUpperCase();
    // Old versions saved articles with spaces around them: the label and the scanner give them without. An exact
    // match wins; two different products under one trimmed article are no match.
    const found = await this.repo
      .createQueryBuilder('p')
      .where('p.tenant_id = :tenantId AND p.sku_trimmed = :code', { tenantId, code: code.trim() })
      .getMany();
    return found.find((p) => p.sku === code) ?? (found.length === 1 ? found[0] : null);
  }

  async findByBarcode(barcode: string, tenantId: string): Promise<Product | null> {
    for (const form of barcodeForms(barcode)) {
      const product = await this.repo.findOne({
        where: { barcode: form, tenantId, isActive: true },
      });
      if (product) return product;
    }
    return null;
  }

  async search(tenantId: string, term: string): Promise<Product[]> {
    return this.repo.find({
      where: [
        { tenantId, name: ILike(`%${term}%`), isActive: true },
        { tenantId, sku: ILike(`%${term}%`), isActive: true },
      ],
      order: { name: 'ASC' },
      take: 50,
    });
  }

  async save(product: Product): Promise<Product> {
    return this.repo.save(product);
  }

  async existsBySku(sku: string, tenantId: string, excludeId?: string): Promise<boolean> {
    // sku_trimmed: products saved before the spaces were cut from the article.
    // A column of the database, not of the entity: an index on TRIM() is not used with row-level security (migration 250).
    const qb = this.repo
      .createQueryBuilder('p')
      .where('p.sku_trimmed = :sku AND p.tenant_id = :tenantId', {
        sku: sku.toUpperCase(),
        tenantId,
      });
    if (excludeId) qb.andWhere('p.id != :excludeId', { excludeId });
    return (await qb.getCount()) > 0;
  }
}
