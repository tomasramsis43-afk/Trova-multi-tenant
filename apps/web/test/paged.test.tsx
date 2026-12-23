import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoreRows, useMore } from '../components/paged';

type Row = { id: string };
const rows = (from: number, n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({ id: `r${from + i}` }));

function List({ first, fetch }: { first: Row[]; fetch: (offset: number) => Promise<Row[]> }) {
  const list = useMore(first, fetch, 2);
  return (
    <>
      <ul>
        {list.rows?.map((r) => (
          <li key={r.id}>{r.id}</li>
        ))}
      </ul>
      <MoreRows list={list} />
    </>
  );
}

const shown = () => screen.queryAllByRole('listitem').map((li) => li.textContent);
const more = () => screen.queryByRole('button', { name: 'عرض الأقدم' });

afterEach(cleanup);

describe('useMore', () => {
  it('has no button when the first page is not full', () => {
    render(<List first={rows(0, 1)} fetch={vi.fn()} />);
    expect(more()).toBeNull();
  });

  it('adds older pages, skips repeats and stops at the end', async () => {
    const fetch = vi
      .fn<(offset: number) => Promise<Row[]>>()
      // r1 came back again because a newer record pushed it down.
      .mockResolvedValueOnce([{ id: 'r1' }, { id: 'r2' }])
      .mockResolvedValueOnce(rows(3, 1));
    render(<List first={rows(0, 2)} fetch={fetch} />);
    fireEvent.click(more()!);
    await waitFor(() => expect(shown()).toEqual(['r0', 'r1', 'r2']));
    fireEvent.click(more()!);
    await waitFor(() => expect(shown()).toEqual(['r0', 'r1', 'r2', 'r3']));
    expect(fetch.mock.calls).toEqual([[2], [4]]);
    expect(more()).toBeNull();
  });

  it('keeps the old filter until the new first page arrives', async () => {
    const first = rows(0, 2);
    const before = vi.fn().mockResolvedValue(rows(2, 1));
    const after = vi.fn().mockResolvedValue(rows(50, 1));
    const view = render(<List first={first} fetch={before} />);
    view.rerender(<List first={first} fetch={after} />);
    fireEvent.click(more()!);
    await waitFor(() => expect(shown()).toEqual(['r0', 'r1', 'r2']));
    expect(after).not.toHaveBeenCalled();
  });

  it('drops the older pages when the first page is loaded again', async () => {
    const fetch = vi.fn().mockResolvedValue(rows(2, 2));
    const view = render(<List first={rows(0, 2)} fetch={fetch} />);
    fireEvent.click(more()!);
    await waitFor(() => expect(shown()).toHaveLength(4));
    view.rerender(<List first={rows(10, 2)} fetch={fetch} />);
    expect(shown()).toEqual(['r10', 'r11']);
  });
});
