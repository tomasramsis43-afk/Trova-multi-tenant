import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import NotFound from '../app/not-found';

afterEach(cleanup);

it('says the page was not found and links home', () => {
  render(<NotFound />);
  expect(screen.getByRole('heading', { name: 'الصفحة غير موجودة' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'العودة إلى الرئيسية' }).getAttribute('href')).toBe('/');
});
