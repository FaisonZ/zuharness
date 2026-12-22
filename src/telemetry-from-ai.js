import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const logDir = path.join(os.homedir(), '.local', 'state', 'zuharness');
fs.mkdirSync(logDir, { recursive: true });
let traceFile = path.join(logDir, 'traces.jsonl');

export function setTraceFilename(fileName) {
    traceFile = path.join(logDir, fileName);
}

export const storage = new AsyncLocalStorage();

function writeSpan(spanRecord) {
  fs.appendFileSync(traceFile, JSON.stringify(spanRecord) + '\n');
}

// 1. Root Span Wrapper (Prompts & Slash Commands)
export async function runTrace(name, initialAttributes = {}, fn) {
  const traceId = `tr_${randomUUID().slice(0, 8)}`;
  const rootSpanId = `sp_${randomUUID().slice(0, 8)}`;
  const startTime = new Date().toISOString();
  const start = performance.now();

  const rootSpan = {
    name,
    trace_id: traceId,
    span_id: rootSpanId,
    parent_span_id: null,
    attributes: {
      ...initialAttributes,
      'ollama.llm_call_count': 0,
      'ollama.total_load_duration_ms': 0,
      'gen_ai.usage.input_tokens': 0,
      'gen_ai.usage.cache_read.input_tokens': 0,
      'gen_ai.usage.output_tokens': 0,
    },
  };

  const context = {
    traceId,
    currentSpanId: rootSpanId, // Child spans automatically point to this root span
    rootSpan,
  };

  return storage.run(context, async () => {
    try {
      const result = await fn(rootSpan);
      writeSpan({
        ...rootSpan,
        start_time: startTime,
        end_time: new Date().toISOString(),
        duration_ms: Math.round(performance.now() - start),
        status: 'OK',
      });
      return result;
    } catch (err) {
      writeSpan({
        ...rootSpan,
        start_time: startTime,
        end_time: new Date().toISOString(),
        duration_ms: Math.round(performance.now() - start),
        status: 'ERROR',
        error: err.message,
      });
      throw err;
    }
  });
}

// 2. Child Span Wrapper (LLM Calls & Tools)
export async function withSpan(name, initialAttributes = {}, fn) {
  const parentCtx = storage.getStore();
  if (!parentCtx) return fn({ attributes: {} }); // Safe fallback if called outside a trace

  const mySpanId = `sp_${randomUUID().slice(0, 8)}`;
  const startTime = new Date().toISOString();
  const start = performance.now();

  const span = {
    name,
    trace_id: parentCtx.traceId,
    span_id: mySpanId,
    parent_span_id: parentCtx.currentSpanId,
    attributes: { ...initialAttributes },
  };

  const childCtx = {
    ...parentCtx,
    currentSpanId: mySpanId,
  };

  return storage.run(childCtx, async () => {
    try {
      const result = await fn(span);
      writeSpan({
        ...span,
        start_time: startTime,
        end_time: new Date().toISOString(),
        duration_ms: Math.round(performance.now() - start),
        status: 'OK',
      });
      return result;
    } catch (err) {
      writeSpan({
        ...span,
        start_time: startTime,
        end_time: new Date().toISOString(),
        duration_ms: Math.round(performance.now() - start),
        status: 'ERROR',
        error: err.message,
      });
      throw err;
    }
  });
}
