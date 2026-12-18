/**
 * Event feed: one encoded frame, many independently bounded subscribers.
 *
 * A publisher hands every subscriber the same immutable encoded value, and
 * each subscriber has its own finite lag budget. A subscriber that falls
 * behind is terminated on its own, while publication and healthy subscribers
 * continue in order. Encoding runs once per event, not once per subscriber,
 * and not at all when nobody is listening.
 *
 * The delivery law: a connection has an independent finite lag budget.
 * Exceeding it terminates only that connection. Previously accepted frames
 * drain before the failure surfaces, and the overflow-causing frame is never
 * accepted.
 */

export class SubscriberOverflowError extends Error {
  constructor(capacity: number) {
    super(`event subscriber exceeded its ${capacity}-event lag budget`)
    this.name = 'SubscriberOverflowError'
  }
}

export class FeedEncodingError extends Error {
  constructor(cause: unknown) {
    super('event could not be encoded', { cause })
    this.name = 'FeedEncodingError'
  }
}

export type EventFeedOptions<T> = {
  /** Encodes one event. Called once per published event while subscribers exist. */
  encode: (event: unknown) => T
  /** Public-event selection, applied before encoding and capacity. */
  filter?: (event: unknown) => boolean
  /** Per-subscriber lag budget in events. */
  capacity?: number
}

type Subscriber<T> = {
  queue: T[]
  capacity: number
  failure?: Error
  closed: boolean
  wake?: () => void
}

export const DEFAULT_FEED_CAPACITY = 4096

export class EventFeed<T> {
  private readonly subscribers = new Set<Subscriber<T>>()
  private readonly encode: (event: unknown) => T
  private readonly filter: ((event: unknown) => boolean) | undefined
  private readonly capacity: number

  constructor(options: EventFeedOptions<T>) {
    this.encode = options.encode
    this.filter = options.filter
    this.capacity = options.capacity ?? DEFAULT_FEED_CAPACITY
  }

  get subscriberCount(): number {
    return this.subscribers.size
  }

  /**
   * Register one subscriber. The returned iterator yields accepted frames in
   * publication order, then throws the terminal error (overflow or encoding).
   */
  subscribe(): AsyncIterableIterator<T> {
    const subscriber: Subscriber<T> = {
      queue: [],
      capacity: this.capacity,
      closed: false,
    }
    this.subscribers.add(subscriber)
    return this.iteratorFor(subscriber)
  }

  /**
   * Offer one event. Synchronous and non-blocking: it never waits on a
   * subscriber. Returns the number of subscribers that accepted the frame,
   * or 0 when it was filtered, unencodable, or nobody was listening.
   */
  publish(event: unknown): number {
    if (this.subscribers.size === 0) return 0
    if (this.filter && !this.filter(event)) return 0

    let frame: T
    try {
      frame = this.encode(event)
    } catch (cause) {
      // Keeping current clients connected would leave a silent gap;
      // terminating the feed would poison future connections. Fail the
      // current connections, skip this event, stay available.
      for (const subscriber of [...this.subscribers]) {
        this.fail(subscriber, new FeedEncodingError(cause))
      }
      return 0
    }

    let accepted = 0
    for (const subscriber of [...this.subscribers]) {
      if (subscriber.queue.length >= subscriber.capacity) {
        this.fail(subscriber, new SubscriberOverflowError(subscriber.capacity))
        continue
      }
      subscriber.queue.push(frame)
      accepted++
      subscriber.wake?.()
    }
    return accepted
  }

  private fail(subscriber: Subscriber<T>, error: Error): void {
    this.subscribers.delete(subscriber)
    subscriber.failure ??= error
    subscriber.wake?.()
  }

  private remove(subscriber: Subscriber<T>): void {
    this.subscribers.delete(subscriber)
    subscriber.closed = true
    subscriber.wake?.()
  }

  private iteratorFor(subscriber: Subscriber<T>): AsyncIterableIterator<T> {
    const feed = this
    const iterator: AsyncIterableIterator<T> = {
      [Symbol.asyncIterator]() {
        return iterator
      },
      async next() {
        for (;;) {
          // Accepted frames always drain before a terminal error surfaces.
          const value = subscriber.queue.shift()
          if (value !== undefined) return { value, done: false }
          if (subscriber.failure) {
            subscriber.closed = true
            throw subscriber.failure
          }
          if (subscriber.closed) {
            return { value: undefined as never, done: true }
          }
          await new Promise<void>(resolve => {
            subscriber.wake = () => {
              subscriber.wake = undefined
              resolve()
            }
          })
        }
      },
      async return() {
        feed.remove(subscriber)
        return { value: undefined as never, done: true }
      },
    }
    return iterator
  }
}
