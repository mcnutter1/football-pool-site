import { openDb } from '../server/db.js';

const db = openDb();
console.log('[migrate] schema up to date');
db.close();
