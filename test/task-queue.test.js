'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SerialTaskQueue } = require('../src/main/muse/task-queue');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('serial queue runs tasks in order without overlap', async () => {
  const queue = new SerialTaskQueue();
  const order = [];
  let active = 0, maximum = 0;
  const run = (id) => queue.run(async () => {
    active += 1; maximum = Math.max(maximum, active);
    order.push('start-' + id); await delay(10);
    order.push('end-' + id); active -= 1; return id;
  });
  assert.deepEqual(await Promise.all([run(1), run(2), run(3)]), [1, 2, 3]);
  assert.deepEqual(order, ['start-1','end-1','start-2','end-2','start-3','end-3']);
  assert.equal(maximum, 1);
  assert.equal(queue.busy, false);
});

test('a failed task does not block the next queued task', async () => {
  const queue = new SerialTaskQueue();
  const first = queue.run(async () => { throw new Error('expected failure'); });
  const second = queue.run(async () => 'recovered');
  await assert.rejects(first, /expected failure/);
  assert.equal(await second, 'recovered');
});

test('closing the queue rejects work that has not started', async () => {
  const queue = new SerialTaskQueue();
  let release, started;
  const startedGate = new Promise((resolve) => { started = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const first = queue.run(async () => { started(); return gate; });
  const second = queue.run(async () => 'must not run');
  await startedGate; queue.close(); release('finished');
  assert.equal(await first, 'finished');
  await assert.rejects(second, /closed/);
  await assert.rejects(queue.run(async () => true), /closed/);
});

test('queue rejects non-function jobs', async () => {
  const queue = new SerialTaskQueue();
  await assert.rejects(queue.run('not a function'), /must be a function/);
});
