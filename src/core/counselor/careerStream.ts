/**
 * The careers reply, one card at a time (plan 43, "Careers v2"): a thin
 * `JsonArrayStream` on the `careers` array, so a cut-off stream still yields
 * the cards that fully arrived.
 */
import { JsonArrayStream } from '../ai/jsonStream';

export class CareerStream {
  private readonly stream = new JsonArrayStream('careers');

  /** Feeds new text; returns every object completed by this chunk. */
  push(chunk: string): unknown[] {
    return this.stream.push(chunk);
  }

  /** Whatever completed since the last push (same as push('')). */
  finish(): unknown[] {
    return this.stream.finish();
  }
}
