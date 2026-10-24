import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { protectConsoleStreams } from '../../electron/processStreams';

const stdout = new EventEmitter();
const stderr = new EventEmitter();
protectConsoleStreams(stdout, stderr);

assert.doesNotThrow(() => stdout.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' })));
assert.doesNotThrow(() => stderr.emit('error', Object.assign(new Error('stream closed'), { code: 'ERR_STREAM_DESTROYED' })));

console.log('PROCESS_STREAMS_PASS closed stdout/stderr cannot crash the GUI process');
