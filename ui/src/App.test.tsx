import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { confirmAction } from './components/ConfirmModal';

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
});
