/**
 * The server as its own bundle (app.cjs). entry.ts loads it again from scratch whenever another
 * copy of the preview has saved newer demo data, so nothing in the server itself has to change.
 */
export { buildApp } from '../../server';
export { saveStoreSync } from '../../server/storage';
