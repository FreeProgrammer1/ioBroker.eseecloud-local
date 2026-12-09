'use strict';

/**
 * Timer functions for all modules of the adapter.
 *
 * While the adapter runs, every timer is created with the adapter timer functions
 * (adapter.setTimeout, adapter.setInterval, ...). js-controller tracks these timers and
 * clears them automatically when the adapter is stopped.
 * Without a registered adapter (unit tests) the Node.js timers are used.
 */

let adapter = null;

/**
 * Registers the adapter instance whose timer functions are used from now on.
 *
 * @param {object|null} instance adapter instance, or null to fall back to the Node.js timers
 */
function useAdapter(instance) {
    adapter = instance && typeof instance.setTimeout === 'function' ? instance : null;
}

const timers = {
    setTimeout: (callback, ms) => {
        if (adapter) {
            return adapter.setTimeout(callback, ms);
        }
        return globalThis.setTimeout(callback, ms);
    },
    clearTimeout: timer => {
        if (timer === undefined || timer === null) {
            return;
        }
        if (adapter) {
            adapter.clearTimeout(timer);
        } else {
            globalThis.clearTimeout(timer);
        }
    },
    setInterval: (callback, ms) => {
        if (adapter) {
            return adapter.setInterval(callback, ms);
        }
        return globalThis.setInterval(callback, ms);
    },
    clearInterval: timer => {
        if (timer === undefined || timer === null) {
            return;
        }
        if (adapter) {
            adapter.clearInterval(timer);
        } else {
            globalThis.clearInterval(timer);
        }
    },
};

module.exports = { timers, useAdapter };
