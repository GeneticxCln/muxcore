import { describe, expect, it } from 'vitest';
import { resolveApiBase } from './api';

describe('resolveApiBase', () => {
  it('prefers an explicit custom server base', () => {
    expect(resolveApiBase({ protocol: 'http:', hostname: '127.0.0.1' }, false, 'http://10.0.0.2:7100/')).toBe(
      'http://10.0.0.2:7100'
    );
  });

  it('pins the default backend port on the Tauri boot page', () => {
    expect(resolveApiBase({ protocol: 'tauri:', hostname: 'localhost' }, true, null)).toBe('http://127.0.0.1:7000');
    expect(resolveApiBase({ protocol: 'http:', hostname: 'tauri.localhost' }, true, null)).toBe('http://127.0.0.1:7000');
  });

  it('uses the real origin on the backend page even when Tauri globals are present', () => {
    expect(resolveApiBase({ protocol: 'http:', hostname: '127.0.0.1' }, true, null)).toBe('');
    expect(resolveApiBase({ protocol: 'https:', hostname: 'example.test' }, true, null)).toBe('');
  });
});
