'use strict';

class SerialTaskQueue {
  constructor() {
    this.tail = Promise.resolve();
    this.pending = 0;
    this.closed = false;
  }

  get busy() { return this.pending > 0; }

  run(task) {
    if (typeof task !== 'function')
      return Promise.reject(new TypeError('Queue task must be a function.'));
    if (this.closed) return Promise.reject(new Error('Task queue is closed.'));
    this.pending += 1;
    const execute = async () => {
      try {
        if (this.closed) throw new Error('Task queue is closed.');
        return await task();
      } finally {
        this.pending = Math.max(0, this.pending - 1);
      }
    };
    const result = this.tail.then(execute, execute);
    this.tail = result.catch(() => {});
    return result;
  }

  close() { this.closed = true; }
}

module.exports = { SerialTaskQueue };
