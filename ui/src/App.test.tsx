import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { App } from './App';
import { confirmAction } from './components/ConfirmModal';
import { HlsPreviewModal, type PreviewTarget } from './components/HlsPreviewModal';
import { SettingsView } from './views/SettingsView';
import { GuideView } from './views/GuideView';
import { VodView } from './views/VodView';
import { LiveTvView } from './views/LiveTvView';
import { apiFetch } from './lib/api';

const apiState = vi.hoisted(() => ({
  unauthorized: false,
  sseListeners: new Set<() => void>(),
  tickCounter: 0,
  updaterOverride: null as Record<string, unknown> | null
}));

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
        return {
          items: [
            {
              id: 'ch_us_espn',
              name: 'US | ESPN 4K',
              group: 'US | SPORTS',
              category: 'Sports',
              country: 'US',
              countryName: 'United States',
              countryFlag: '🇺🇸',
              language: 'English',
              bestSourceId: 101,
              bestResolution: '3840x2160',
              streamCount: 2,
              streams: []
            }
          ],
          total: 1,
          genres: ['US | SPORTS'],
          groups: [],
          facets: {
            countries: [{ code: 'US', name: 'United States', flag: '🇺🇸', count: 1 }],
            languages: [{ name: 'English', count: 1 }],
            categories: [{ name: 'Sports', count: 1 }],
            qualities: { '4k': 1, '1080p': 1, '720p': 1 }
          }
        };
      }
      if (path.startsWith('/api/vod/browse')) {
        return {
          items: [
            {
              id: 'docvod_1',
              kind: 'movie',
              name: 'Neon Runner 4K',
              group: '|EN| SCI-FI',
              poster: null,
              year: 2025,
              rating: 8.6,
              isAdult: false,
              country: 'US',
              countryName: 'United States',
              countryFlag: '🇺🇸',
              language: 'English',
              genres: ['Sci-Fi', 'Action'],
              primaryGenre: 'Sci-Fi',
              quality: '4K',
              addedAt: Math.floor(Date.now() / 1000) - 3600
            }
          ],
          total: 1,
          genres: ['|EN| SCI-FI'],
          facets: {
            countries: [{ code: 'US', name: 'United States', flag: '🇺🇸', count: 1 }],
            languages: [{ name: 'English', count: 1 }],
            categories: [{ name: 'Sci-Fi', count: 1 }],
            qualities: [{ name: '4K', count: 1 }],
            decades: [{ id: 'new', label: '2025–2026', minYear: 2025, maxYear: 2028, count: 1 }],
            groups: []
          }
        };
      }
      if (path.startsWith('/api/epg/search')) {
        return { items: [] };
      }
      if (path === '/api/settings') {
        return {
          values: { minLiveHeight: 720, autoUpdateIntervalHours: 6 },
          savedOverrides: {},
          schema: {
            minLiveHeight: { type: 'int', min: 0, max: 2160, envKey: 'MIN_LIVE_HEIGHT', label: 'Min Live TV Height (px)', scope: 'live' },
            autoUpdateIntervalHours: { type: 'int', min: 1, max: 168, envKey: 'AUTO_UPDATE_INTERVAL_HOURS', label: 'Update Check Interval (hours)', scope: 'live' }
          }
        };
      }
      if (path.startsWith('/api/updater/status')) {
        return (
          apiState.updaterOverride || {
            currentVersion: '2.4.4',
            serverVersion: '2.4.4',
            latestVersion: '2.4.4',
            updateAvailable: false,
            logs: []
          }
        );
      }
      if (path.startsWith('/api/epg/guide')) {
        const now = Date.now();
        return {
          nowMs: now,
          fromMs: now - 1800000,
          toMs: now + 6 * 3600000,
          totalChannels: 1,
          totalPrograms: 1,
          genres: ['Sports'],
          sources: [],
          channels: [
            {
              id: 'ch_espn',
              name: 'ESPN HD',
              group: 'Sports',
              logo: null,
              bestSourceId: 77,
              resolution: '1080p',
              programs: [
                {
                  title: 'Future Match',
                  description: 'Starts in 2 hours',
                  category: 'Sports',
                  startMs: now + 2 * 3600000,
                  endMs: now + 4 * 3600000
                }
              ]
            }
          ]
        };
      }
      return null;
    }),
    useLiveEvents: () => {
      const [n, setN] = useState(0);
      apiState.sseListeners.add(() => setN((v) => v + 1));
      return { tick: n > 0 ? { counts: { active_channels: 1, active_sources: 1, total_sources: 1, present_sources: 1, playable_sources: 1, valid_media_sources: 0, valid_playlist_sources: 0, reachable_sources: 0, dead_sources: 0, iptv_playlists: 0 }, progress: { running: false, phase: 'idle' } } : null, connected: true };
    },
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
  apiState.updaterOverride = null;
  apiState.sseListeners.clear();
  vi.mocked(apiFetch).mockClear();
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

  it('CommandPalette does not re-fire search requests when App re-renders on SSE ticks', async () => {
    await renderApp();
    fireEvent.keyDown(window, { key: '/' });
    const searchInput = screen.getByPlaceholderText(/Search channels, live TV shows/i);
    fireEvent.change(searchInput, { target: { value: 'espn' } });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 240));
    });
    const mockedFetch = vi.mocked(apiFetch);
    const searchCallsBefore = mockedFetch.mock.calls.filter(([p]) =>
      String(p).includes('espn')
    ).length;
    expect(searchCallsBefore).toBe(4);

    // Trigger SSE tick re-render in App while palette remains open
    await act(async () => {
      for (const fn of apiState.sseListeners) fn();
      await new Promise((r) => setTimeout(r, 240));
    });
    const searchCallsAfter = mockedFetch.mock.calls.filter(([p]) =>
      String(p).includes('espn')
    ).length;
    expect(searchCallsAfter).toBe(searchCallsBefore);
  });

  it('SettingsView does not mark numeric settings dirty when edited back to their saved value', async () => {
    await act(async () => {
      render(<SettingsView sseTick={null} onToast={vi.fn()} onRefreshGlobal={vi.fn()} />);
    });
    const heightInput = screen.getByDisplayValue('720') as HTMLInputElement;
    const saveBtn = screen.getByRole('button', { name: /Save & Apply/i }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    fireEvent.change(heightInput, { target: { value: '1080' } });
    expect(saveBtn.disabled).toBe(false);

    fireEvent.change(heightInput, { target: { value: '720' } });
    expect(saveBtn.disabled).toBe(true);
  });

  it('GuideView Program Detail Modal does not label upcoming programs as epgNow', async () => {
    const onPreview = vi.fn();
    await act(async () => {
      render(<GuideView onPreview={onPreview} onToast={vi.fn()} />);
    });
    fireEvent.click(screen.getByText('Future Match'));
    fireEvent.click(screen.getByRole('button', { name: /Watch Channel/i }));

    expect(onPreview).toHaveBeenCalledTimes(1);
    const previewArg = onPreview.mock.calls[0][0] as PreviewTarget;
    expect(previewArg.channelId).toBe('ch_espn');
    expect(previewArg.epgNow).toBeNull();
  });

  it('SettingsView shows Desktop Update banner and manual install command when desktop binary is behind server', async () => {
    apiState.updaterOverride = {
      currentVersion: '2.4.4',
      serverVersion: '2.4.4',
      desktopVersion: '2.4.2',
      latestVersion: '2.4.4',
      serverUpdateAvailable: false,
      desktopUpdateAvailable: true,
      updateAvailable: true,
      lastCheckedAt: new Date().toISOString(),
      manualInstallCommand: "sudo pacman -U '/tmp/doc-iptv-control-center-2.4.4-1-x86_64.pkg.tar.zst'",
      logs: []
    };

    await act(async () => {
      render(<SettingsView sseTick={null} onToast={vi.fn()} onRefreshGlobal={vi.fn()} />);
    });

    expect(screen.getByText('Server: v2.4.4')).toBeTruthy();
    expect(screen.getByText('Desktop: v2.4.2')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Update Desktop to v2\.4\.4/i })).toBeTruthy();
    expect(screen.queryByText('Up to Date')).toBeNull();
    expect(screen.getByText(/sudo pacman -U/i)).toBeTruthy();
  });

  it('VodView sends server-side sort & facet params and renders quality/country/NEW badges', async () => {
    await act(async () => {
      render(<VodView onPreview={vi.fn()} onToast={vi.fn()} />);
    });

    expect(screen.getAllByText('Neon Runner 4K').length).toBeGreaterThan(0);
    expect(screen.getByText('4K')).toBeTruthy();
    expect(screen.getByText('NEW')).toBeTruthy();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Filter VOD by Country'), { target: { value: 'US' } });
      fireEvent.change(screen.getByLabelText('Filter VOD by Genre'), { target: { value: 'Sci-Fi' } });
      fireEvent.change(screen.getByLabelText('Sort VOD items'), { target: { value: 'newest' } });
    });

    const mockedFetch = vi.mocked(apiFetch);
    const lastVodUrl = [...mockedFetch.mock.calls]
      .map(([p]) => String(p))
      .reverse()
      .find((p) => p.startsWith('/api/vod/browse'));
    expect(lastVodUrl).toContain('country=US');
    expect(lastVodUrl).toContain('category=Sci-Fi');
    expect(lastVodUrl).toContain('sort=newest');
  });

  it('LiveTvView sends country, language, category & sort params and shows country badge', async () => {
    await act(async () => {
      render(<LiveTvView onPreview={vi.fn()} onToast={vi.fn()} />);
    });

    expect(screen.getByText(/🇺🇸\s*US/)).toBeTruthy();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Filter Live TV by Country'), { target: { value: 'US' } });
      fireEvent.change(screen.getByLabelText('Filter Live TV by Category'), { target: { value: 'Sports' } });
      fireEvent.change(screen.getByLabelText('Sort Live TV channels'), { target: { value: 'popular' } });
    });

    const mockedFetch = vi.mocked(apiFetch);
    const lastChUrl = [...mockedFetch.mock.calls]
      .map(([p]) => String(p))
      .reverse()
      .find((p) => p.startsWith('/api/channels'));
    expect(lastChUrl).toContain('country=US');
    expect(lastChUrl).toContain('category=Sports');
    expect(lastChUrl).toContain('sort=popular');
  });
});
