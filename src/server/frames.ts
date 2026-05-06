import type { DownstreamEvent, UpstreamFrame } from '../types';

export function serialize(event: DownstreamEvent): string {
  const ts = (event as { timestamp?: number }).timestamp ?? Date.now();
  return JSON.stringify({ ...event, timestamp: ts });
}

export function parse(raw: string): UpstreamFrame {
  const obj = JSON.parse(raw);
  if (!obj || typeof obj !== 'object' || typeof obj.type !== 'string') {
    throw new Error('frame missing string `type` field');
  }
  return obj as UpstreamFrame;
}
