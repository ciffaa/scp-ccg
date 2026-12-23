// engine/core/eventQueue.js
// Последовательная очередь событий (без обращения к DOM).

export function createEventQueue() {
  const queue = [];

  return {
    push(event) {
      queue.push(event);
    },
    pushMany(events) {
      for (const ev of events) queue.push(ev);
    },
    async drain(handler) {
      const processed = [];
      while (queue.length > 0) {
        const current = queue.shift();
        processed.push(current);
        if (handler) {
          await handler(current, queue);
        }
      }
      return processed;
    },
    clear() {
      queue.length = 0;
    }
  };
}
