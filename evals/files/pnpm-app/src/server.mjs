import { createServer } from 'node:http';

createServer((_, res) => res.end('<!doctype html><title>Ledger</title><h1>Ledger</h1>')).listen(4320);
