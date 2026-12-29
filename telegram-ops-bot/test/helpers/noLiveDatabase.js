'use strict';

/**
 * Loaded before every test file and the smoke run (package.json): a test never
 * sees the database address of the machine it runs on. The bot's records in
 * Postgres are written "best effort", so a test that drives the real services
 * on a machine with DATABASE_URL set (a cloud session, a developer's .env)
 * would try the live database without a word. Set to nothing rather than
 * removed: dotenv leaves a name alone that is already there.
 */

process.env.DATABASE_URL = '';
