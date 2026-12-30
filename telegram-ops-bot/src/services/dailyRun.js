'use strict';

/**
 * dailyRun — "did today's pass already happen?", answered across restarts.
 *
 * The morning digest, the attendance reminder, the evening expense report and
 * Data Health write to people once a day, the cold-customer alert once every
 * Monday. Each kept the day in memory only, so a restart after the hour sent it
 * again: on 29-Dec-2026 a deploy at 18:22 gave five employees the morning's
 * attendance reminder a second time. A finished pass is now also recorded in
 * Postgres (`job_runs`), as the backup and the photo-work card do it. A pass
 * Telegram refused, or one with nothing to send yet, is not recorded: a restart
 * tries it. A morning with nobody missing and a night with nothing wrong are
 * finished passes.
 *
 * Neither function throws or waits long. Without a database, or with one that
 * does not answer, the jobs go by memory alone, as before: a message sent
 * twice is better than one never sent.
 */

const jobRuns = require('../repositories/jobRunsRepository');
const logger = require('../utils/logger');

let waitMs = 10 * 1000;

/** The answer, or an error once the wait is over (a silent database never holds a job). */
function inTime(promise) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${waitMs / 1000} s`)), waitMs);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Has this job finished its pass for the day?
 * @param {string} job  @param {string} day the job's own calendar day (ISO)
 */
async function isDone(job, day) {
  try {
    return (await inTime(jobRuns.hasOk(job, day))) === true;
  } catch (e) {
    logger.warn(`dailyRun: ${job} ${day} not readable, going by memory: ${e.message}`);
    return false;
  }
}

/** Record that the pass for the day is finished. */
async function markDone(job, day, detail = {}) {
  try {
    await inTime(jobRuns.record(job, day, 'ok', detail));
  } catch (e) {
    logger.warn(`dailyRun: ${job} ${day} not recorded, a restart today may repeat it: ${e.message}`);
  }
}

module.exports = { isDone, markDone, _internals: { setWaitMs: (ms) => { waitMs = ms; } } };
