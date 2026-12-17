import { screen } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-angular';
import { HomePage } from './home.page';

describe('HomePage in a browser', () => {
  it('applies the external component stylesheet', async () => {
    render(HomePage);
    const counter = screen.getByRole('region', { name: '0 local edits' });

    await expect.poll(() => getComputedStyle(counter).display).toBe('flex');
  });

  it('updates the counter after a real button interaction', async () => {
    render(HomePage);
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Increment' }));

    expect(screen.getByRole('heading', { name: '1 local edits' })).toBeTruthy();
    expect(screen.getByText('Doubled value: 2')).toBeTruthy();
  });

  it('keeps keyboard focus on the increment button after activation', async () => {
    render(HomePage);
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: 'Increment' });

    await user.tab();
    expect(document.activeElement).toBe(button);

    await user.keyboard('{Enter}');

    expect(document.activeElement).toBe(button);
    expect(screen.getByRole('heading', { name: '1 local edits' })).toBeTruthy();
  });
});