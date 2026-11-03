/**
 * Actor ids: the stable per-replica identity that ends every HLC stamp.
 */
import { newId } from '@dvizh/schema';

const PREFIX = 'actor:';

/**
 * A fresh actor id: a 26-character ULID, unique with overwhelming probability (80 random bits).
 * Generate it once when a board file is created, keep it in the file's `meta`, and pass the same
 * id to every `DocStore` that opens the file. Reusing an id on two replicas, or minting a new one
 * on every open, breaks the "stamps never collide" guarantee.
 */
export function createActorId(): string {
  return newId('actor').slice(PREFIX.length);
}
