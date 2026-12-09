import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { confirmAction } from './components/ConfirmModal';
import { HlsPreviewModal, type PreviewTarget } from './components/HlsPreviewModal';
import { apiFetch } from './lib/api';

const apiState = vi.hoisted(() => ({ unauthorized: false }));

vi.mock('./lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/api')>();
  return {
    ...actual,
    // Keep formatting/storage helpers real; only cut the network + SSE layer
    apiFetch: vi.fn(async (path: string) => {
      if (apiState.unauthorized && path === '/api/status') {
        throw Object.assign(new Error('Unauthorized'), { status: 401 });
      }
      if (path.startsWith('/api/channels')) {
        return { items: [], total: 0, genres: [], groups: [] };
      }
      return null;
    }),
    useLiveEvents: () => ({ tick: null, connected: false }),
    copyToClipboard: vi.fn(async () => {})
  };
});

vi.mock('./components/EChart', () => ({
  EChart: () => <div data-testid="echart-stub" />
}));

const paletteDialog = () => screen.queryByRole('dialog', { name: 'Command Palette' });
const shortcutsDialog = () => screen.queryByRole('dialog', { name: 'Keyboard Shortcuts' });
const tokenDialog = () =>
  screen.queryByRole('dialog', { name: 'Connection and Admin Token Settings' });
const mobileDrawer = () => document.querySelector('[data-modal-id="mobile-nav"]');
const topLayers = () => document.querySelectorAll('[data-modal-layer="top"]');

async function renderApp(extra?: ReactNode) {
  await act(async () => {
    render(
      <>
        <App />
        {extra}
      </>
    );
  });
}

beforeEach(() => {
  apiState.unauthorized = false;
  localStorage.clear();
  window.location.hash = '';
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});

describe('global keyboard shortcuts', () => {
  it('toggles the command palette with Ctrl/Cmd+K', async () => {
    await renderApp();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(paletteDialog()).not.toBeNull();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(paletteDialog()).toBeNull();
  });

  it('opens the palette with / and closes it with Escape', async () => {
    await renderApp();

    fireEvent.keyDown(window, { key: '/' });
    expect(paletteDialog()).not.toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(paletteDialog()).toBeNull();
  });

  it('toggles the shortcuts overlay with ?', async () => {
    await renderApp();

    fireEvent.keyDown(window, { key: '?' });
    expect(shortcutsDialog()).not.toBeNull();

    fireEvent.keyDown(window, { key: '?' });
    expect(shortcutsDialog()).toBeNull();
  });

  it('ignores / while typing in an input but still allows Ctrl+K', async () => {
    await renderApp(<input aria-label="probe" />);
    const input = screen.getByLabelText('probe');

    expect(fireEvent.keyDown(input, { key: '/' })).toBe(true);
    expect(paletteDialog()).toBeNull();

    fireEvent.keyDown(input, { key: 'k', ctrlKey: true });
    expect(paletteDialog()).not.toBeNull();
  });
});

describe('dialog layering', () => {
  it('does not stack dialogs over the palette', async () => {
    await renderApp();

    fireEvent.keyDown(window, { key: '/' });
    fireEvent.keyDown(window, { key: '?' });

    expect(paletteDialog()).not.toBeNull();
    expect(shortcutsDialog()).toBeNull();
    expect(topLayers()).toHaveLength(1);
  });

  it('keeps the shortcuts overlay on top until it is closed', async () => {
    await renderApp();

    fireEvent.keyDown(window, { key: '?' });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    expect(shortcutsDialog()).not.toBeNull();
    expect(paletteDialog()).toBeNull();

    // `?` is allowed to close the overlay it opened
    fireEvent.keyDown(window, { key: '?' });
    expect(shortcutsDialog()).toBeNull();
  });

  it('opens the token dialog on 401, blocks other shortcuts, and closes on Escape', async () => {
    apiState.unauthorized = true;
    await renderApp();

    expect(tokenDialog()).not.toBeNull();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(window, { key: '?' });
    expect(paletteDialog()).toBeNull();
    expect(shortcutsDialog()).toBeNull();
    expect(topLayers()).toHaveLength(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(tokenDialog()).toBeNull();
  });

  it('blocks shortcuts behind the mobile navigation drawer and closes it on Escape', async () => {
    await renderApp();

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(mobileDrawer()).not.toBeNull();

    fireEvent.keyDown(window, { key: '?' });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(shortcutsDialog()).toBeNull();
    expect(paletteDialog()).toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(mobileDrawer()).toBeNull();
  });

  it('layers the confirm dialog above shortcuts and resolves from Escape and Confirm', async () => {
    await renderApp();

    let declined!: Promise<boolean>;
    await act(async () => {
      declined = confirmAction({
        title: 'Prune Orphaned Dead Sources?',
        message: 'Removes inactive URLs that are no longer present in doc/.',
        confirmLabel: 'Prune Now',
        tone: 'danger'
      });
    });

    expect(screen.getByRole('dialog', { name: 'Prune Orphaned Dead Sources?' })).toBeTruthy();

    fireEvent.keyDown(window, { key: '?' });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(shortcutsDialog()).toBeNull();
    expect(paletteDialog()).toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    await expect(declined).resolves.toBe(false);
    expect(screen.queryByRole('dialog', { name: 'Prune Orphaned Dead Sources?' })).toBeNull();

    let accepted!: Promise<boolean>;
    await act(async () => {
      accepted = confirmAction({ title: 'Prune Again?', message: 'Second pass.' });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await expect(accepted).resolves.toBe(true);
  });

  it('remounts the active tab when ADMIN_TOKEN is saved so data re-fetches immediately', async () => {
    window.location.hash = '#livetv';
    await renderApp();

    const mockedFetch = vi.mocked(apiFetch);
    const channelsCallsBefore = mockedFetch.mock.calls.filter(([p]) => String(p).startsWith('/api/channels')).length;

    fireEvent.click(screen.getByRole('button', { name: 'Configure Admin Token' }));
    expect(tokenDialog()).not.toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/Enter ADMIN_TOKEN/i), { target: { value: 'fresh-secret' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });

    const channelsCallsAfter = mockedFetch.mock.calls.filter(([p]) => String(p).startsWith('/api/channels')).length;
    expect(channelsCallsAfter).toBeGreaterThan(channelsCallsBefore);
  });

  it('blocks HlsPreviewModal hotkeys and Escape when a top-layer dialog is open above it', () => {
    const onClose = vi.fn();
    const target: PreviewTarget = {
      kind: 'movie',
      id: 'docvod_m_1',
      title: 'Test Movie',
      subtitle: 'Action'
    };

    render(
      <>
        <HlsPreviewModal target={target} onClose={onClose} onToast={vi.fn()} />
        <div data-modal-layer="top" data-modal-id="palette">
          <input aria-label="palette-input" />
        </div>
      </>
    );

    const input = screen.getByLabelText('palette-input');
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.keyDown(window, { key: 'i' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Preview Test Movie' })).toBeTruthy();
  });

  it('resets active mirror ID and remuxMode synchronously when switching preview targets across kinds', () => {
    const onClose = vi.fn();
    const liveTarget: PreviewTarget = {
      kind: 'live',
      id: '101',
      channelId: 'ch_1',
      title: 'Live One',
      mirrors: [
        { id: 101, rawName: 'Mirror 1', resolution: '1080p' },
        { id: 202, rawName: 'Mirror 2', resolution: '720p' }
      ]
    };
    const movieTarget: PreviewTarget = {
      kind: 'movie',
      id: 'docvod_m_9',
      title: 'Big Movie'
    };

    const { rerender, container } = render(
      <HlsPreviewModal target={liveTarget} onClose={onClose} onToast={vi.fn()} />
    );

    fireEvent.click(screen.getByRole('button', { name: /Web Remux/i }));
    rerender(<HlsPreviewModal target={movieTarget} onClose={onClose} onToast={vi.fn()} />);

    const video = container.querySelector('video') as HTMLVideoElement | null;
    expect(video).not.toBeNull();
    expect(video?.getAttribute('src') || '').toContain('/movie/local/local/docvod_m_9.mp4');
    expect(video?.getAttribute('src') || '').not.toContain('101');
  });
});
