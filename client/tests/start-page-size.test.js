/******************************************************************/
/*  A named pager's first size : the one picked, else the one it  */
/*  fitted the last time, else the guess (lib/tableFit.js).       */
/******************************************************************/
import { describe, it, expect, beforeEach } from 'vitest';
import { startPageSize, rememberFittedSize, PAGE_SIZES } from '@/lib/tableFit';

describe("a pager's first size", () => {
  beforeEach(() => {
    document.cookie = 'pagination_audit_perPage=; max-age=0';
    sessionStorage.clear();
  });

  it('is the guess the first time, the fitted one after', () => {
    expect(startPageSize('audit', 20, PAGE_SIZES)).toBe(20);
    rememberFittedSize('audit', 50);
    expect(startPageSize('audit', 20, PAGE_SIZES)).toBe(50);
  });

  it('is the one the user picked, whatever was fitted', () => {
    rememberFittedSize('audit', 50);
    document.cookie = 'pagination_audit_perPage=25';
    expect(startPageSize('audit', 20, PAGE_SIZES)).toBe(20);
  });
});
