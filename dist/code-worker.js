"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/** Worker entry only. The submitted program runs inside QuickJS WASM, never in Node. */
const worker_threads_1 = require("worker_threads");
const loadEngine = require('./vendor/quickjs.cjs');
const { code, input, names, buffer, deadline } = worker_threads_1.workerData;
const port = worker_threads_1.parentPort;
const length = new Int32Array(buffer, 0, 1);
const bytes = Buffer.from(buffer, 4);
// Only the worker waits. The editor can keep servicing asynchronous tool requests.
async function run() {
    const vm = (await loadEngine()).newContext();
    vm.runtime.setMemoryLimit(16 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    vm.runtime.setInterruptHandler(() => Date.now() >= deadline);
    try {
        const request = vm.newFunction('call', (name, args) => {
            if (!name || !args || vm.typeof(name) !== 'string' || vm.typeof(args) !== 'string')
                throw new Error('Expected JSON arguments.');
            const text = vm.getString(args);
            const tool = vm.getString(name);
            if (tool.length > 80 || Buffer.byteLength(text) > 65536)
                throw new Error('Tool arguments exceed 64 KiB.');
            Atomics.store(length, 0, 0);
            port.postMessage({ tool, text });
            const wait = Atomics.wait(length, 0, 0, Math.max(0, deadline - Date.now()));
            if (wait === 'timed-out')
                throw new Error('Code Mode timeout.');
            return vm.newString(bytes.toString('utf8', 0, Atomics.load(length, 0)));
        });
        vm.setProp(vm.global, '__request', request);
        request.dispose();
        // Parse data separately from source. Guest functions only see guest objects.
        const program = `(() => {
      "use strict"
      const invoke = globalThis.__request
      delete globalThis.__request
      const tools = Object.create(null)
      for (const name of ${JSON.stringify(names)}) {
        tools[name] = (args = {}) => {
          const reply = JSON.parse(invoke(name, JSON.stringify(args)))
          if (reply.error !== undefined) throw new Error(reply.error)
          return reply.value
        }
      }
      Object.freeze(tools)
      const result = (function(tools, input) {
        ${code}
      })(tools, JSON.parse(${JSON.stringify(input)}))
      if (typeof result?.then === 'function') throw new Error("Use synchronous JavaScript, without promises.")
      return JSON.stringify(result ?? null)
    })()`;
        const result = vm.evalCode(program, 'workflow.js', { type: 'global' });
        if (result.error) {
            const message = result.error.consume(handle => vm.getString(handle));
            throw new Error(message || 'QuickJS execution failed.');
        }
        return result.value.consume(handle => vm.getString(handle));
    }
    finally {
        vm.dispose();
    }
}
run().then(value => port.postMessage({ value }), error => port.postMessage({ error: String(error?.message ?? error).slice(0, 1024) }));
//# sourceMappingURL=code-worker.js.map