import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import { DomainEvent } from '../../shared/domain/domain-event.base';
import { AggregateRoot } from '../../shared/domain/aggregate-root.base';
import { enqueueEvent, outboxId } from './event-outbox';

@Injectable()
export class EventBusService {
  private readonly logger = new Logger(EventBusService.name);
  /** Ids this process already delivered in-process; the outbox relay skips them. Insertion-ordered, capped. */
  private readonly recent = new Set<string>();

  publishedHere(id: string): boolean {
    return this.recent.has(id);
  }

  constructor(
    private readonly eventEmitter: EventEmitter2,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
  ) {}

  async publishFromAggregate(aggregate: AggregateRoot): Promise<void> {
    const events = aggregate.getDomainEvents();

    if (events.length === 0) return;

    for (const event of events) {
      await this.publish(event);
    }

    aggregate.clearDomainEvents();
  }

  async publish(event: DomainEvent): Promise<void> {
    const occurredAt = event.occurredAt.toISOString();
    const id = outboxId({ type: event.eventName, aggregateId: event.aggregateId, occurredAt });
    if (this.dataSource) {
      try {
        await enqueueEvent(
          {
            query: async (text, params) => {
              const result = await this.dataSource!.query(text, params);
              return Array.isArray(result) ? (result as unknown[]) : [];
            },
          },
          {
            id,
            tenantId: event.tenantId,
            type: event.eventName,
            aggregateId: event.aggregateId,
            payload: event.payload ?? {},
            occurredAt,
          },
        );
      } catch (error) {
        this.logger.warn(`outbox insert skipped: ${(error as Error).message}`);
      }
    }
    this.recent.add(id);
    if (this.recent.size > 5000) this.recent.delete(this.recent.values().next().value as string);
    this.logger.debug(
      `Publishing domain event: ${event.eventName} [aggregate: ${event.aggregateId}]`,
    );
    await this.eventEmitter.emitAsync(event.eventName, { ...event, id });
  }

  async publishAll(events: DomainEvent[]): Promise<void> {
    for (const event of events) {
      await this.publish(event);
    }
  }
}
