import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VodView } from './VodView';

const state = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    apiFetch: vi.fn(async (path: string) => {
      state.calls.push(path);
      // Fresh facets object on every response, matching the real backend behavior.
      return {
        items: [],
        total: 0,
        genres: [],
        facets: {
          countries: [],
          languages: [],
          categories: [],
          qualities: [],
          decades: [{ id: '2020s', label: '2020s', minYear: 2020, maxYear: 2029, count: 2 }],
          groups: []
        }
      };
    })
  };
});

describe('VodView decade filter', () => {
  it('does not re-fetch in a loop when a decade is selected', async () => {
    render(<VodView onPreview={() => {}} onToast={() => {}} />);
    const select = await screen.findByLabelText('Filter VOD by Year or Decade');
    fireEvent.change(select, { target: { value: '2020s' } });

    await waitFor(() => expect(state.calls.some((c) => c.includes('minYear=2020'))).toBe(true));
    const callsAfterSelection = state.calls.length;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(state.calls.length).toBe(callsAfterSelection);
  });
});
