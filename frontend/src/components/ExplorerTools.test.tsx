import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { CommunityDirectory } from './ExplorerTools';

const key = 'clustr.saved-communities';
const nodes = [
  { id: 'a', type: 'community', name: 'Alpha', val: 12 },
  { id: 'b', type: 'community', name: 'Beta', display_name: 'Books', primary_color: '#abc' },
  { id: 'c', type: 'user', name: 'Reader', val: 99 },
];
const props = { nodes, degrees: new Map([['b', 3]]), select: vi.fn(), preview: vi.fn() };
const button = (name: string) => screen.getByRole('button', { name });

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(key);
});

it('ranks communities by size or routes and selects the original node', async () => {
  const user = userEvent.setup();
  render(<CommunityDirectory {...props} compact={false} />);
  const rows = () => screen.getAllByRole('button', { name: /^Explore / });
  expect(rows()).toEqual([button('Explore Alpha'), button('Explore Books')]);
  await user.click(button('Routes'));
  expect(rows()[0]).toHaveTextContent('Books3');
  await user.hover(rows()[0]);
  expect(props.preview).toHaveBeenCalledWith('b');
  await user.click(rows()[0]);
  expect(props.select).toHaveBeenCalledWith(nodes[1]);
  await user.keyboard('{Escape}');
  expect(button('Communities')).toBeVisible();
});

it('restores saved communities on compact screens and persists removal', async () => {
  localStorage.setItem(key, JSON.stringify(['a', 1]));
  const user = userEvent.setup();
  render(<CommunityDirectory {...props} compact />);
  await user.click(button('Communities'));
  await user.click(button('Saved'));
  expect(button('Save Alpha')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('Books')).toBeNull();
  await user.click(button('Save Alpha'));
  expect(screen.getByText(/Bookmark a community/)).toBeVisible();
  expect(localStorage.getItem(key)).toBe('[]');
  await user.click(button('Collapse communities'));
  expect(button('Communities')).toBeVisible();
});

it('keeps bookmarks in session when storage is unavailable', async () => {
  localStorage.setItem(key, 'invalid');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
  const user = userEvent.setup();
  render(<CommunityDirectory {...props} compact={false} />);
  await user.click(button('Save Books'));
  await user.click(button('Saved'));
  expect(button('Save Books')).toHaveAttribute('aria-pressed', 'true');
});
