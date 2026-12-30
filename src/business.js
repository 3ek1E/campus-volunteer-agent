import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createBusinessFromDatabase } from './business-core.js';

export { BusinessError } from './business-core.js';

export function createBusiness(filename, clock = () => new Date()) {
  return createBusinessFromDatabase(new DatabaseSync(filename), randomUUID, clock);
}
